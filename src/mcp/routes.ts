import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { isAppError } from "../lib/errors.js";
import { extractBearerToken, verifyAccessToken } from "../plugins/auth.js";
import { createTwiggyMcpServer, type McpDomainServices } from "./server.js";

/**
 * Mounts the remote Streamable HTTP MCP endpoint at EXACTLY /mcp.
 *
 * Design:
 * - Stateless Streamable HTTP (sessionIdGenerator: undefined): zero shared mutable sessions,
 *   safe for horizontal scaling & Render restarts, and zero cross-user session leakage.
 * - Verifies per-user Bearer JWT (accepts tokens from /api/auth/login AND POST /api/eval/token)
 *   on EVERY request BEFORE touching the MCP transport.
 * - Creates a fresh McpServer scoped strictly to that request's authenticated user.
 */
export function registerMcpRoutes(
  app: FastifyInstance,
  services: McpDomainServices,
  jwtSecret: string,
) {
  function authenticateMcpRequest(authorization: string | undefined) {
    const token = extractBearerToken(authorization);
    return verifyAccessToken(token, jwtSecret);
  }

  // POST /mcp — primary Streamable HTTP JSON-RPC endpoint
  app.post(
    "/mcp",
    {
      config: { rateLimit: { max: 180, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      let user;
      try {
        user = authenticateMcpRequest(request.headers.authorization);
      } catch (err) {
        const status = isAppError(err) ? err.statusCode : 401;
        const message = isAppError(err) ? err.message : "Unauthorized";
        return reply.status(status).send({
          jsonrpc: "2.0",
          error: { code: -32001, message },
          id: null,
        });
      }

      const server = createTwiggyMcpServer(user, services);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      reply.hijack();
      reply.raw.on("close", () => {
        void transport.close();
        void server.close();
      });

      try {
        await server.connect(transport);
        await transport.handleRequest(request.raw, reply.raw, request.body);
      } catch (err) {
        request.log.error(err, "MCP transport error");
        if (!reply.raw.headersSent) {
          reply.raw.statusCode = 500;
          reply.raw.setHeader("Content-Type", "application/json");
          reply.raw.end(
            JSON.stringify({
              jsonrpc: "2.0",
              error: { code: -32603, message: "Internal MCP server error." },
              id: null,
            }),
          );
        }
      }
    },
  );

  // GET /mcp and DELETE /mcp — authenticate first, then return 405 in stateless mode
  app.get("/mcp", async (request, reply) => {
    try {
      authenticateMcpRequest(request.headers.authorization);
    } catch (err) {
      const status = isAppError(err) ? err.statusCode : 401;
      const message = isAppError(err) ? err.message : "Unauthorized";
      return reply.status(status).send({
        jsonrpc: "2.0",
        error: { code: -32001, message },
        id: null,
      });
    }
    return reply.status(405).header("Allow", "POST").send({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed: stateless MCP server accepts POST /mcp." },
      id: null,
    });
  });

  app.delete("/mcp", async (request, reply) => {
    try {
      authenticateMcpRequest(request.headers.authorization);
    } catch (err) {
      const status = isAppError(err) ? err.statusCode : 401;
      const message = isAppError(err) ? err.message : "Unauthorized";
      return reply.status(status).send({
        jsonrpc: "2.0",
        error: { code: -32001, message },
        id: null,
      });
    }
    return reply.status(405).header("Allow", "POST").send({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed: stateless MCP server has no sessions to delete." },
      id: null,
    });
  });
}
