import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { AppError } from "../../lib/errors.js";
import { extractBearerToken } from "../../plugins/auth.js";
import type { OrderService } from "../orders/service.js";
import type { OrderStatusSimulator, OrderTransitionPayload } from "../orders/simulator.js";
import type { GenieAgent } from "./agent.js";
import {
  ChatRequestSchema,
  ConversationIdParamsSchema,
  OrderStreamParamsSchema,
} from "./schemas.js";
import type { ConversationStore } from "./store.js";
import type { AgentSseEvent } from "./types.js";

function writeSseEvent(raw: NodeJS.WritableStream, event: AgentSseEvent | Record<string, unknown>, eventName?: string) {
  const name = eventName ?? (event as { type?: string }).type ?? "message";
  raw.write(`event: ${name}\ndata: ${JSON.stringify(event)}\n\n`);
}

export function registerAgentRoutes(
  app: FastifyInstance,
  options: {
    getAgent: () => GenieAgent;
    store: ConversationStore;
    orders: OrderService;
    simulator: OrderStatusSimulator;
    requireAuth: preHandlerHookHandler;
    resolveMcpUrl: () => string;
  },
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  // POST /api/chat — Authenticated SSE streaming endpoint for Genie AI Agent
  typed.post(
    "/api/chat",
    {
      preHandler: [options.requireAuth],
      schema: { body: ChatRequestSchema },
      config: { rateLimit: { max: 40, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = request.authUser!.id;
      const bearerToken = extractBearerToken(request.headers.authorization);

      // Fail loudly & honestly if LLM provider (Gemini) is missing API key — never silent mock!
      const agent = options.getAgent();

      const abortController = new AbortController();
      request.raw.on("close", () => {
        abortController.abort();
      });

      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });

      try {
        for await (const event of agent.runTurn({
          userId,
          bearerToken,
          conversationId: request.body.conversation_id,
          message: request.body.message,
          mcpUrl: options.resolveMcpUrl(),
          signal: abortController.signal,
        })) {
          if (abortController.signal.aborted || reply.raw.writableEnded) break;
          writeSseEvent(reply.raw, event);
        }
      } catch (err) {
        if (!reply.raw.writableEnded) {
          writeSseEvent(reply.raw, {
            type: "error",
            code: "INTERNAL_ERROR",
            message: err instanceof Error ? err.message : "Streaming chat failed.",
            retryable: false,
          });
        }
      } finally {
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
      }
    },
  );

  // GET /api/conversations — List authenticated user's isolated conversations
  typed.get("/api/conversations", { preHandler: [options.requireAuth] }, async (request) => {
    const items = options.store.listOwned(request.authUser!.id);
    return { total: items.length, conversations: items };
  });

  // GET /api/conversations/:id — Read one owned conversation (strict cross-user isolation)
  typed.get(
    "/api/conversations/:id",
    {
      preHandler: [options.requireAuth],
      schema: { params: ConversationIdParamsSchema },
    },
    async (request) => {
      const conv = options.store.getOwned(request.authUser!.id, request.params.id);
      if (!conv) {
        throw new AppError(404, "NOT_FOUND", "Conversation not found.");
      }
      return {
        id: conv.id,
        turn_count: conv.turnCount,
        confirmation_stage: conv.pendingConfirmation?.stage ?? "NONE",
        pending_confirmation: conv.pendingConfirmation
          ? {
              confirmation_id: conv.pendingConfirmation.confirmationId,
              expires_at: conv.pendingConfirmation.expiresAt,
              total: conv.pendingConfirmation.total,
              requires_high_value_reconfirmation:
                conv.pendingConfirmation.requiresHighValueReconfirmation,
              stage: conv.pendingConfirmation.stage,
            }
          : null,
        messages: conv.messages.filter((m) => m.role !== "tool").map((m) => ({
          role: m.role,
          content: m.content,
          timestamp: m.timestamp,
        })),
        updated_at: conv.updatedAt,
      };
    },
  );

  // DELETE /api/conversations/:id — Delete one owned conversation
  typed.delete(
    "/api/conversations/:id",
    {
      preHandler: [options.requireAuth],
      schema: { params: ConversationIdParamsSchema },
    },
    async (request) => {
      const deleted = options.store.deleteOwned(request.authUser!.id, request.params.id);
      if (!deleted) {
        throw new AppError(404, "NOT_FOUND", "Conversation not found.");
      }
      return { deleted: true, id: request.params.id };
    },
  );

  // GET /api/orders/:id/events — Authenticated SSE live order tracking stream
  typed.get(
    "/api/orders/:id/events",
    {
      preHandler: [options.requireAuth],
      schema: { params: OrderStreamParamsSchema },
    },
    async (request, reply) => {
      const userId = request.authUser!.id;
      const orderId = request.params.id;
      // Verify ownership before opening stream
      const current = await options.orders.trackOrder(userId, orderId);

      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });

      writeSseEvent(reply.raw, { type: "snapshot", order: current }, "snapshot");

      const listener = (ev: OrderTransitionPayload) => {
        if (ev.order_id !== orderId || ev.user_id !== userId) return;
        if (!reply.raw.writableEnded) {
          writeSseEvent(reply.raw, { type: "status_update", event: ev }, "status_update");
        }
      };

      const keepAlive = setInterval(() => {
        if (!reply.raw.writableEnded) {
          reply.raw.write(": keepalive\n\n");
        }
      }, 15_000);
      keepAlive.unref?.();

      options.simulator.on("order_event", listener);
      request.raw.on("close", () => {
        clearInterval(keepAlive);
        options.simulator.off("order_event", listener);
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
      });
    },
  );
}
