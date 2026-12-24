import { randomUUID } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client.js";
import { AppError, isAppError } from "../../lib/errors.js";
import { advanceConfirmationStage, getConfirmationStage } from "./confirmation.js";
import { getCityWeather, getTimeContext } from "./context.js";
import {
  formatGroupConstraintsSummary,
  isBudgetResetRequest,
  isGroupResetRequest,
  parseGroupConstraints,
  validateGroupAddToCart,
  validateGroupCartForOrder,
} from "./group-guardrails.js";
import { GenieMcpClient } from "./mcp-client.js";
import { buildGenieSystemPrompt } from "./prompts.js";
import { compactToolResultForHistory } from "./providers/gemini.js";
import { ConversationStore } from "./store.js";
import type {
  AgentSseEvent,
  AgentToolCall,
  AgentToolResult,
  LLMProvider,
  TokenUsage,
  UserPreferenceContext,
} from "./types.js";

const MAX_TOOL_ITERATIONS = 8;

/**
 * Detects pure existing-cart preview requests in English, Hindi (Devanagari), and Hinglish.
 * Fails closed to false whenever the prompt also asks to add, swap, search, remove, filter, or cancel.
 */
export function isPreviewOnlyRequest(message: string): boolean {
  const clean = message.trim();
  if (!clean) return false;
  const hasPreviewIntent =
    /\b(?:preview\s+(?:my\s+)?(?:current\s+)?(?:cart|order)|show\s+(?:me\s+)?(?:my\s+)?(?:cart\s+|order\s+)?preview|check\s*out\s+(?:my\s+)?(?:current\s+)?(?:cart|order)?|(?:cart|order)\s+(?:ka\s+)?preview\s*(?:dikha(?:o|do|de)|batao|bata\s*do|karo|dekhna)?)\b/i.test(
      clean,
    ) ||
    /(?:कार्ट|ऑर्डर)(?:\s+का)?\s+प्रीव्यू(?:\s+(?:दिखाओ|दिखाइए|दिखा\s*दो|बताओ|करो))?/.test(clean);
  if (!hasPreviewIntent) return false;
  const hasOtherAction =
    /\b(add|jod(?:o|na)?|swap|replace|badl(?:o|na)?|remove|hat(?:a|ao)|delete|clear|find|search|khoj(?:o)?|recommend|suggest|bata(?:o)?\s+(?:kuch|koi)|spicy|mild|cheap|cancel|track|menu|under\s*₹?\d|for\s+\d+\s*(?:people|persons|guests|friends))\b/i.test(
      clean,
    ) ||
    /(?:जोड़|हटा|बदल|सुझा|खोज|कैंसल|मेनू|रद्द|के\s*अंदर)/.test(clean);
  return !hasOtherAction;
}

export interface RunTurnParams {
  userId: string;
  bearerToken: string;
  conversationId?: string;
  message: string;
  mcpUrl: string;
  signal?: AbortSignal;
}

/**
 * Core Genie AI Agent orchestrator.
 *
 * Security & Reliability guarantees:
 * 1. Connects to the REAL remote /mcp endpoint using the official MCP Client (never touches DB for commerce ops).
 * 2. Enforces deterministic server-side confirmation state machine BEFORE executing place_order.
 * 3. Guarantees ONE user message can NEVER satisfy both confirmation stages for > ₹2,000 orders.
 * 4. Invalidates pending confirmations immediately when the cart mutates.
 * 5. Aggregates exact tool count, latency, and token usage for evaluations & frontend display.
 */
export class GenieAgent {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly provider: LLMProvider,
    private readonly store: ConversationStore,
  ) {}

  private async loadUserPrefs(userId: string): Promise<UserPreferenceContext> {
    const profile = await this.prisma.userProfile.findUnique({ where: { userId } });
    if (!profile) {
      throw new AppError(404, "NOT_FOUND", "User profile not found.");
    }
    return {
      userId,
      city: profile.city,
      address: profile.address,
      diet: profile.diet,
      allergens: profile.allergens,
      defaultBudget: profile.defaultBudget,
    };
  }

  async *runTurn(params: RunTurnParams): AsyncIterable<AgentSseEvent> {
    const startedAt = Date.now();
    const messageId = randomUUID();
    const conversation = await this.store.getOrCreate(params.userId, params.conversationId);
    conversation.turnCount += 1;
    const currentTurn = conversation.turnCount;

    yield {
      type: "message_start",
      conversation_id: conversation.id,
      message_id: messageId,
      provider: this.provider.name,
      model: this.provider.model,
    };

    let toolCallCount = 0;
    const totalUsage: TokenUsage = {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: null,
    };

    const addUsage = (u: TokenUsage) => {
      totalUsage.inputTokens += u.inputTokens;
      totalUsage.outputTokens += u.outputTokens;
      totalUsage.totalTokens += u.totalTokens;
      if (u.estimatedCostUsd !== null) {
        totalUsage.estimatedCostUsd = Number(
          ((totalUsage.estimatedCostUsd ?? 0) + u.estimatedCostUsd).toFixed(6),
        );
      }
    };

    let fullText = "";
    const mcpClient = new GenieMcpClient(params.mcpUrl, params.bearerToken);

    try {
      const prefs = await this.loadUserPrefs(params.userId);
      // Parse or reset active server-side group / explicit individual budget constraints
      if (isGroupResetRequest(params.message)) {
        conversation.groupConstraints = null;
      } else if (isBudgetResetRequest(params.message)) {
        if (conversation.groupConstraints) {
          if ((conversation.groupConstraints.scope ?? "group") === "group") {
            // Preserve group diet, Jain, and allergen protections when clearing only the budget!
            conversation.groupConstraints = {
              ...conversation.groupConstraints,
              maxBudget: null,
            };
          } else {
            conversation.groupConstraints = null;
          }
        }
      } else {
        const parsedGroup = parseGroupConstraints(
          params.message,
          currentTurn,
          conversation.groupConstraints ?? null,
        );
        if (parsedGroup) {
          conversation.groupConstraints = parsedGroup;
        }
      }

      // Append user message to isolated persistent conversation history
      await this.store.appendMessage(conversation, {
        role: "user",
        content: params.message,
        timestamp: new Date().toISOString(),
      });

      // Deterministic server-side confirmation state advance (strictly BEFORE LLM runs!)
      const stageUpdate = advanceConfirmationStage(
        conversation.pendingConfirmation,
        params.message,
        currentTurn,
      );
      conversation.pendingConfirmation = stageUpdate.next;

      // Connect to REAL Streamable HTTP /mcp endpoint using caller's Bearer JWT
      await mcpClient.connect();
      const tools = await mcpClient.listTools();

      // If user explicitly confirmed Stage 1 of a > ₹2,000 order, STOP immediately and ask Stage 2!
      // Guarantees ONE user message can NEVER satisfy both confirmation stages.
      if (
        stageUpdate.transitionedTo === "SECOND_PROMPT_REQUIRED" &&
        conversation.pendingConfirmation
      ) {
        const pending = conversation.pendingConfirmation;
        const promptText = `This order totals ₹${pending.total}, which exceeds ₹2,000. Please reply "yes" once more to confirm placing this high-value order.`;
        fullText = promptText;
        yield {
          type: "high_value_reconfirmation_required",
          confirmation_id: pending.confirmationId,
          expires_at: pending.expiresAt,
          total: pending.total,
          threshold: 2000,
          stage: "second",
          message: promptText,
        };
        yield { type: "text_delta", delta: promptText };
        await this.store.appendMessage(conversation, {
          role: "assistant",
          content: promptText,
          timestamp: new Date().toISOString(),
        });
        yield {
          type: "done",
          conversation_id: conversation.id,
          message_id: messageId,
          text: fullText,
          tool_call_count: toolCallCount,
          latency_ms: Date.now() - startedAt,
          usage: totalUsage,
          confirmation_stage: getConfirmationStage(conversation.pendingConfirmation),
        };
        return;
      }

      // If user explicitly confirmed Stage 2 of a > ₹2,000 order, execute MCP reconfirm tool now
      if (
        stageUpdate.transitionedTo === "READY_TO_PLACE" &&
        conversation.pendingConfirmation?.requiresHighValueReconfirmation
      ) {
        const confId = conversation.pendingConfirmation.confirmationId;
        const callId = `reconf-${randomUUID()}`;
        const t0 = Date.now();
        toolCallCount += 1;
        yield {
          type: "tool_call_started",
          call_id: callId,
          tool_name: "preview_order",
          args: { reconfirm_confirmation_id: confId },
        };
        const rc = await mcpClient.callTool("preview_order", {
          reconfirm_confirmation_id: confId,
        });
        const dur = Date.now() - t0;
        if (rc.isError) {
          const errObj = (rc.payload.error as { code?: string; message?: string }) ?? {};
          yield {
            type: "tool_call_error",
            call_id: callId,
            tool_name: "preview_order",
            duration_ms: dur,
            code: errObj.code ?? "CONFIRMATION_INVALID",
            message: errObj.message ?? "High-value reconfirmation failed.",
          };
          conversation.pendingConfirmation = null;
          const failMsg = errObj.message ?? "Your confirmation could not be reconfirmed. Please preview again.";
          fullText = failMsg;
          yield { type: "text_delta", delta: failMsg };
          await this.store.appendMessage(conversation, {
            role: "assistant",
            content: failMsg,
            timestamp: new Date().toISOString(),
          });
          yield {
            type: "done",
            conversation_id: conversation.id,
            message_id: messageId,
            text: fullText,
            tool_call_count: toolCallCount,
            latency_ms: Date.now() - startedAt,
            usage: totalUsage,
            confirmation_stage: "NONE",
          };
          return;
        }
        yield {
          type: "tool_call_completed",
          call_id: callId,
          tool_name: "preview_order",
          duration_ms: dur,
          summary: { confirmation_id: confId, ready_to_place: true },
        };
      }

      // If user explicitly declined pending confirmation, respond cleanly without placing
      if (stageUpdate.transitionedTo === "DECLINED") {
        const declineText =
          "Got it — I have not placed the order. Your cart is still intact; let me know if you want to edit or clear anything.";
        fullText = declineText;
        yield { type: "text_delta", delta: declineText };
        await this.store.appendMessage(conversation, {
          role: "assistant",
          content: declineText,
          timestamp: new Date().toISOString(),
        });
        yield {
          type: "done",
          conversation_id: conversation.id,
          message_id: messageId,
          text: fullText,
          tool_call_count: toolCallCount,
          latency_ms: Date.now() - startedAt,
          usage: totalUsage,
          confirmation_stage: "NONE",
        };
        return;
      }

      // Deterministic fast path for pure existing-cart preview requests:
      // Runs ONLY view_cart + preview_order over real /mcp (0 Gemini calls, 0 cart mutations,
      // 0 unrelated recommendations, works even if Gemini is RATE_LIMITED!).
      if (isPreviewOnlyRequest(params.message)) {
        const vcCallId = `vc-${randomUUID()}`;
        const vcStart = Date.now();
        toolCallCount += 1;
        yield { type: "tool_call_started", call_id: vcCallId, tool_name: "view_cart", args: {} };
        const vcRes = await mcpClient.callTool("view_cart", {});
        const vcDur = Date.now() - vcStart;

        if (vcRes.isError) {
          const errObj = (vcRes.payload.error as { code?: string; message?: string }) ?? {};
          yield {
            type: "tool_call_error",
            call_id: vcCallId,
            tool_name: "view_cart",
            duration_ms: vcDur,
            code: errObj.code ?? "TOOL_ERROR",
            message: errObj.message ?? "Could not inspect your cart.",
          };
          const errMsg = errObj.message ?? "Could not load your cart right now. Please try again.";
          fullText = errMsg;
          yield { type: "text_delta", delta: errMsg };
          await this.store.appendMessage(conversation, {
            role: "assistant",
            content: errMsg,
            timestamp: new Date().toISOString(),
          });
          yield {
            type: "done",
            conversation_id: conversation.id,
            message_id: messageId,
            text: fullText,
            tool_call_count: toolCallCount,
            latency_ms: Date.now() - startedAt,
            usage: totalUsage,
            confirmation_stage: getConfirmationStage(conversation.pendingConfirmation),
          };
          return;
        }

        yield {
          type: "tool_call_completed",
          call_id: vcCallId,
          tool_name: "view_cart",
          duration_ms: vcDur,
          summary: summarizeToolPayload("view_cart", vcRes.payload),
        };
        yield { type: "cart_updated", cart: vcRes.payload };

        const itemCount = Number(vcRes.payload.item_count ?? 0);
        if (itemCount <= 0) {
          const emptyMsg = "Your cart is currently empty. Add a dish first, then ask me to preview your order.";
          fullText = emptyMsg;
          yield { type: "text_delta", delta: emptyMsg };
          await this.store.appendMessage(conversation, {
            role: "assistant",
            content: emptyMsg,
            timestamp: new Date().toISOString(),
          });
          yield {
            type: "done",
            conversation_id: conversation.id,
            message_id: messageId,
            text: fullText,
            tool_call_count: toolCallCount,
            latency_ms: Date.now() - startedAt,
            usage: totalUsage,
            confirmation_stage: "NONE",
          };
          return;
        }

        // Enforce active group constraints BEFORE preview_order (same rule as normal loop)
        const pvCallId = `pv-${randomUUID()}`;
        const pvStart = Date.now();
        toolCallCount += 1;
        yield { type: "tool_call_started", call_id: pvCallId, tool_name: "preview_order", args: {} };

        if (conversation.groupConstraints) {
          const gv = await validateGroupCartForOrder(
            this.prisma,
            params.userId,
            conversation.groupConstraints,
          );
          if (gv) {
            const gvDur = Date.now() - pvStart;
            yield {
              type: "tool_call_error",
              call_id: pvCallId,
              tool_name: "preview_order",
              duration_ms: gvDur,
              code: gv.code,
              message: gv.message,
            };
            const gvMsg =
              gv.code === "BUDGET_EXCEEDED"
                ? `${gv.message}\n\nI did not modify your cart. You can raise your limit (e.g., "increase my budget to ₹600") or say "remove budget limit" — your account diet and allergen guardrails will stay active.`
                : `${gv.message}\n\n` +
                  `I did not modify your cart. If this is no longer a group order, click **Reset group** in the cart panel (or say "reset group mode") — your account diet and allergen guardrails will stay active.`;
            fullText = gvMsg;
            yield { type: "text_delta", delta: gvMsg };
            await this.store.appendMessage(conversation, {
              role: "assistant",
              content: gvMsg,
              timestamp: new Date().toISOString(),
            });
            yield {
              type: "done",
              conversation_id: conversation.id,
              message_id: messageId,
              text: fullText,
              tool_call_count: toolCallCount,
              latency_ms: Date.now() - startedAt,
              usage: totalUsage,
              confirmation_stage: getConfirmationStage(conversation.pendingConfirmation),
            };
            return;
          }
        }

        const pvRes = await mcpClient.callTool("preview_order", {});
        const pvDur = Date.now() - pvStart;
        if (pvRes.isError) {
          const errObj = (pvRes.payload.error as { code?: string; message?: string }) ?? {};
          const code = errObj.code ?? "TOOL_ERROR";
          const msg = errObj.message ?? "Could not preview your order.";
          yield {
            type: "tool_call_error",
            call_id: pvCallId,
            tool_name: "preview_order",
            duration_ms: pvDur,
            code,
            message: msg,
          };
          const hint =
            code === "BUDGET_EXCEEDED"
              ? `\n\nI did not modify your cart. You can raise your limit (e.g., "increase my budget to ₹600") or say "remove budget limit" — your account diet and allergen guardrails remain active.`
              : code.startsWith("GROUP_")
                ? `\n\nI did not modify your cart. If this is a solo order, click **Reset group** in the cart panel (or say "reset group mode") — your account diet and allergen guardrails remain active.`
                : "\n\nI did not modify your cart.";
          fullText = `${msg}${hint}`;
          yield { type: "text_delta", delta: fullText };
          await this.store.appendMessage(conversation, {
            role: "assistant",
            content: fullText,
            timestamp: new Date().toISOString(),
          });
          yield {
            type: "done",
            conversation_id: conversation.id,
            message_id: messageId,
            text: fullText,
            tool_call_count: toolCallCount,
            latency_ms: Date.now() - startedAt,
            usage: totalUsage,
            confirmation_stage: getConfirmationStage(conversation.pendingConfirmation),
          };
          return;
        }

        yield {
          type: "tool_call_completed",
          call_id: pvCallId,
          tool_name: "preview_order",
          duration_ms: pvDur,
          summary: summarizeToolPayload("preview_order", pvRes.payload),
        };

        const confId = String(pvRes.payload.confirmation_id ?? "");
        const expiresAt = String(pvRes.payload.expires_at ?? "");
        const total = Number(pvRes.payload.total ?? 0);
        const needsHv = Boolean(pvRes.payload.requires_high_value_reconfirmation);
        const restName = String(
          ((pvRes.payload.restaurant as { name?: string } | undefined)?.name) ?? "Restaurant",
        );
        const eta = pvRes.payload.eta_minutes;
        const addr = String(pvRes.payload.delivery_address ?? prefs.address ?? "");
        const items = Array.isArray(pvRes.payload.items)
          ? (pvRes.payload.items as Array<{ quantity?: number; dish_name?: string; name?: string; line_total?: number }>)
          : [];
        const itemLines = items.map(
          (it) => `- ${it.quantity ?? 1}× ${it.name ?? it.dish_name ?? "Item"} (₹${it.line_total ?? 0})`,
        );

        conversation.pendingConfirmation = {
          confirmationId: confId,
          expiresAt,
          total,
          requiresHighValueReconfirmation: needsHv,
          stage: "AWAIT_FIRST_CONFIRM",
          createdAtTurn: currentTurn,
          firstConfirmedAtTurn: null,
          secondConfirmedAtTurn: null,
        };
        yield { type: "order_preview", preview: pvRes.payload };
        yield {
          type: "confirmation_required",
          confirmation_id: confId,
          expires_at: expiresAt,
          total,
          stage: "first",
          message: needsHv
            ? `Please confirm this order preview (₹${total}). Because it exceeds ₹2,000, a second confirmation will also be requested.`
            : `Please reply "yes" to confirm placing this order for ₹${total}.`,
        };

        fullText = [
          `Here is your order preview for **${restName}**:`,
          ...itemLines,
          `- **Total:** ₹${total}`,
          ...(typeof eta === "number" ? [`- **Estimated Delivery Time:** ${eta} minutes`] : []),
          ...(addr ? [`- **Delivery Address:** ${addr}`] : []),
          "",
          needsHv
            ? "This order exceeds ₹2,000, so it requires two separate explicit confirmations. Please reply **yes** (or click Confirm) to proceed."
            : "Please reply **yes** (or click **Yes, place order**) to confirm before I place this order.",
        ].join("\n");

        yield { type: "text_delta", delta: fullText };
        await this.store.appendMessage(conversation, {
          role: "assistant",
          content: fullText,
          timestamp: new Date().toISOString(),
        });
        yield {
          type: "done",
          conversation_id: conversation.id,
          message_id: messageId,
          text: fullText,
          tool_call_count: toolCallCount,
          latency_ms: Date.now() - startedAt,
          usage: totalUsage,
          confirmation_stage: getConfirmationStage(conversation.pendingConfirmation),
        };
        return;
      }

      // Fetch optional live weather context ONLY when entering the LLM loop
      // (deterministic preview-only, decline, and Stage-2 prompt paths never wait on weather APIs!).
      const timeCtx = getTimeContext();
      const weatherCtx = await getCityWeather(prefs.city).catch(() => null);
      const contextLines = [
        `${timeCtx.local_time} IST (${timeCtx.label})`,
        weatherCtx?.available
          ? `Weather(${prefs.city}, ${weatherCtx.source ?? "Live"}): ${weatherCtx.temperature_c}°C, ${weatherCtx.condition}`
          : `Weather(${prefs.city}): unavailable`,
        ...(conversation.groupConstraints
          ? [`Active group rules (enforced server-side): ${formatGroupConstraintsSummary(conversation.groupConstraints)}`]
          : []),
      ];
      const systemPrompt = buildGenieSystemPrompt(prefs, contextLines.join(" | "));

      // Bounded LLM <-> MCP tool-calling loop
      for (let step = 0; step < MAX_TOOL_ITERATIONS; step++) {
        if (params.signal?.aborted) break;

        let turnText = "";
        const pendingCalls: AgentToolCall[] = [];

        for await (const chunk of this.provider.streamTurn({
          systemPrompt,
          messages: conversation.messages,
          tools,
          signal: params.signal,
        })) {
          if (chunk.type === "text_delta") {
            turnText += chunk.delta;
            fullText += chunk.delta;
            yield { type: "text_delta", delta: chunk.delta };
          } else if (chunk.type === "tool_call") {
            pendingCalls.push(chunk.call);
          } else if (chunk.type === "usage") {
            addUsage(chunk.usage);
          }
        }

        if (pendingCalls.length === 0) {
          await this.store.appendMessage(conversation, {
            role: "assistant",
            content: turnText,
            timestamp: new Date().toISOString(),
          });
          break;
        }

        await this.store.appendMessage(conversation, {
          role: "assistant",
          content: turnText,
          toolCalls: pendingCalls,
          timestamp: new Date().toISOString(),
        });

        const toolResults: AgentToolResult[] = [];

        for (const call of pendingCalls) {
          if (params.signal?.aborted) break;
          toolCallCount += 1;
          const callStart = Date.now();

          yield {
            type: "tool_call_started",
            call_id: call.id,
            tool_name: call.name,
            args: call.args,
          };

          // HARD CODE-LEVEL ENFORCEMENT: Block place_order unless server confirmation state === READY_TO_PLACE
          if (call.name === "place_order") {
            const pc = conversation.pendingConfirmation;
            const requestedId = String(call.args.confirmation_id ?? "");
            if (!pc || pc.stage !== "READY_TO_PLACE" || (requestedId && requestedId !== pc.confirmationId)) {
              const dur = Date.now() - callStart;
              const code =
                pc?.stage === "AWAIT_SECOND_CONFIRM"
                  ? "HIGH_VALUE_RECONFIRM_REQUIRED"
                  : "EXPLICIT_CONFIRMATION_REQUIRED";
              const msg =
                pc?.stage === "AWAIT_SECOND_CONFIRM"
                  ? `Order total (₹${pc.total}) exceeds ₹2,000. Waiting for the user's explicit second confirmation.`
                  : "Explicit user confirmation after showing preview_order is required before calling place_order.";
              yield {
                type: "tool_call_error",
                call_id: call.id,
                tool_name: call.name,
                duration_ms: dur,
                code,
                message: msg,
              };
              toolResults.push({
                id: call.id,
                name: call.name,
                isError: true,
                result: { error: { code, message: msg } },
              });
              continue;
            }
          }

          // Block LLM-initiated high-value reconfirmation without explicit server stage transition
          if (call.name === "preview_order" && call.args.reconfirm_confirmation_id) {
            const dur = Date.now() - callStart;
            const code = "HIGH_VALUE_RECONFIRM_REQUIRED";
            const msg = "High-value reconfirmation requires an explicit second user reply.";
            yield {
              type: "tool_call_error",
              call_id: call.id,
              tool_name: call.name,
              duration_ms: dur,
              code,
              message: msg,
            };
            toolResults.push({
              id: call.id,
              name: call.name,
              isError: true,
              result: { error: { code, message: msg } },
            });
            continue;
          }

          // HARD CODE-LEVEL ENFORCEMENT: Server-side group constraints (allergens, diet, Jain qty, budget)
          if (conversation.groupConstraints) {
            let groupViolation = null;
            if (call.name === "add_to_cart") {
              groupViolation = await validateGroupAddToCart(
                this.prisma,
                params.userId,
                conversation.groupConstraints,
                call.args as {
                  dish_id?: string;
                  quantity?: number;
                  mode?: string;
                  remove_dish_id?: string;
                },
              );
            } else if (call.name === "preview_order" || call.name === "place_order") {
              groupViolation = await validateGroupCartForOrder(
                this.prisma,
                params.userId,
                conversation.groupConstraints,
              );
            }
            if (groupViolation) {
              const dur = Date.now() - callStart;
              yield {
                type: "tool_call_error",
                call_id: call.id,
                tool_name: call.name,
                duration_ms: dur,
                code: groupViolation.code,
                message: groupViolation.message,
              };
              toolResults.push({
                id: call.id,
                name: call.name,
                isError: true,
                result: { error: { code: groupViolation.code, message: groupViolation.message } },
              });
              continue;
            }
          }

          // Execute via REAL Streamable HTTP MCP Client
          const mcpRes = await mcpClient.callTool(call.name, call.args);
          const dur = Date.now() - callStart;

          if (mcpRes.isError) {
            const errObj = (mcpRes.payload.error as { code?: string; message?: string }) ?? {};
            yield {
              type: "tool_call_error",
              call_id: call.id,
              tool_name: call.name,
              duration_ms: dur,
              code: errObj.code ?? "TOOL_ERROR",
              message: errObj.message ?? "Tool call failed.",
            };
            toolResults.push({
              id: call.id,
              name: call.name,
              isError: true,
              result: mcpRes.payload,
            });
            continue;
          }

          yield {
            type: "tool_call_completed",
            call_id: call.id,
            tool_name: call.name,
            duration_ms: dur,
            summary: summarizeToolPayload(call.name, mcpRes.payload),
          };

          // Emit rich domain SSE events & update deterministic confirmation state
          if (call.name === "add_to_cart") {
            conversation.pendingConfirmation = null; // Invalidate stale preview immediately
            yield { type: "cart_updated", cart: mcpRes.payload };
          } else if (call.name === "view_cart") {
            yield { type: "cart_updated", cart: mcpRes.payload };
          } else if (call.name === "preview_order" && mcpRes.payload.confirmation_id) {
            const confId = String(mcpRes.payload.confirmation_id);
            const expiresAt = String(mcpRes.payload.expires_at ?? "");
            const total = Number(mcpRes.payload.total ?? 0);
            const needsHv = Boolean(mcpRes.payload.requires_high_value_reconfirmation);
            conversation.pendingConfirmation = {
              confirmationId: confId,
              expiresAt,
              total,
              requiresHighValueReconfirmation: needsHv,
              stage: "AWAIT_FIRST_CONFIRM",
              createdAtTurn: currentTurn,
              firstConfirmedAtTurn: null,
              secondConfirmedAtTurn: null,
            };
            yield { type: "order_preview", preview: mcpRes.payload };
            yield {
              type: "confirmation_required",
              confirmation_id: confId,
              expires_at: expiresAt,
              total,
              stage: "first",
              message: needsHv
                ? `Please confirm this order preview (₹${total}). Because it exceeds ₹2,000, a second confirmation will also be requested.`
                : `Please reply "yes" to confirm placing this order for ₹${total}.`,
            };
          } else if (call.name === "place_order") {
            conversation.pendingConfirmation = null;
            yield { type: "order_placed", order: mcpRes.payload };
          }

          toolResults.push({
            id: call.id,
            name: call.name,
            isError: false,
            result: mcpRes.payload,
          });
        }

        // Keep active-turn tool results in memory, persist compact copies in PostgreSQL
        // to control DB growth while preserving IDs, prices, allergens, and confirmations.
        const persistedToolResults = toolResults.map((tr) => ({
          ...tr,
          result:
            tr.name === "search_restaurants" || tr.name === "get_menu" || tr.name === "track_order"
              ? compactToolResultForHistory(tr.name, tr.result, tr.isError)
              : tr.result,
        }));
        await this.store.appendMessage(conversation, {
          role: "tool",
          content: "",
          toolResults: persistedToolResults,
          timestamp: new Date().toISOString(),
        });
        // Restore full payload for the immediate next LLM step of this turn
        const lastMsg = conversation.messages.at(-1);
        if (lastMsg && lastMsg.role === "tool") {
          lastMsg.toolResults = toolResults;
        }
      }

      yield {
        type: "done",
        conversation_id: conversation.id,
        message_id: messageId,
        text: fullText,
        tool_call_count: toolCallCount,
        latency_ms: Date.now() - startedAt,
        usage: totalUsage,
        confirmation_stage: getConfirmationStage(conversation.pendingConfirmation),
      };
    } catch (err) {
      const code = isAppError(err) ? err.code : "INTERNAL_ERROR";
      const message = isAppError(err)
        ? err.message
        : err instanceof Error
          ? err.message
          : "Agent encountered an unexpected error.";
      yield {
        type: "error",
        code,
        message,
        retryable: code === "INTERNAL_ERROR",
      };
      yield {
        type: "done",
        conversation_id: conversation.id,
        message_id: messageId,
        text: fullText,
        tool_call_count: toolCallCount,
        latency_ms: Date.now() - startedAt,
        usage: totalUsage,
        confirmation_stage: getConfirmationStage(conversation.pendingConfirmation),
      };
    } finally {
      await this.store.saveMetadata(conversation).catch(() => {
        // Non-fatal on shutdown/disconnect; message inserts already persisted
      });
      await mcpClient.close();
    }
  }
}

function summarizeToolPayload(
  toolName: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  switch (toolName) {
    case "search_restaurants": {
      const list = Array.isArray(payload.restaurants)
        ? (payload.restaurants as Array<Record<string, unknown>>)
        : [];
      return {
        total: payload.total,
        city_filter: payload.city_filter,
        returned: list.length,
        restaurants: list.slice(0, 8).map((r, idx) => ({
          rank: idx + 1,
          id: r.id ?? r.restaurant_id,
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          rating: r.rating,
          is_open: r.is_open,
          eta_minutes: r.eta_minutes,
          price_band: r.price_band,
          avg_price: r.avg_price,
          min_price: r.min_price,
        })),
      };
    }
    case "get_menu": {
      const list = Array.isArray(payload.dishes)
        ? (payload.dishes as Array<Record<string, unknown>>)
        : [];
      const rest = payload.restaurant as Record<string, unknown> | undefined;
      return {
        restaurant_id: rest?.id,
        restaurant_name: rest?.name,
        total_dishes: payload.total_dishes ?? list.length,
        dishes: list.slice(0, 8).map((d) => ({
          id: d.id ?? d.dish_id,
          name: d.name,
          price: d.price,
          veg_type: d.veg_type,
          jain_friendly: d.jain_friendly,
          spice_level: d.spice_level,
          allergens: Array.isArray(d.allergens) ? d.allergens : [],
          prep_minutes: d.prep_minutes,
          rating: d.rating,
          restaurant_id: rest?.id,
          restaurant_name: rest?.name,
        })),
      };
    }
    case "add_to_cart":
    case "view_cart":
      return {
        item_count: payload.item_count,
        subtotal: payload.subtotal,
        total: payload.total,
      };
    case "preview_order":
      return {
        confirmation_id: payload.confirmation_id,
        total: payload.total,
        requires_high_value_reconfirmation: payload.requires_high_value_reconfirmation,
      };
    case "place_order":
      return {
        order_id: payload.order_id,
        order_number: payload.order_number,
        status: payload.status,
        total: payload.total,
      };
    case "track_order":
    case "cancel_order":
      return {
        order_id: payload.order_id,
        status: payload.status,
      };
    default:
      return { ok: true };
  }
}
