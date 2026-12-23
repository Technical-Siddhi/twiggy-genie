import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AppError } from "../../lib/errors.js";
import type { ToolDefinition } from "./types.js";

export interface McpToolExecutionResult {
  payload: Record<string, unknown>;
  isError: boolean;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new AppError(504, "INTERNAL_ERROR", `${label} timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function parseMcpResult(raw: Record<string, unknown>): McpToolExecutionResult {
  const isError = Boolean(raw.isError);
  if (raw.structuredContent && typeof raw.structuredContent === "object") {
    return {
      payload: raw.structuredContent as Record<string, unknown>,
      isError,
    };
  }
  const contentArr = Array.isArray(raw.content)
    ? (raw.content as Array<{ type?: string; text?: string }>)
    : [];
  const text = contentArr.find((c) => c.type === "text")?.text ?? "{}";
  try {
    return {
      payload: JSON.parse(text) as Record<string, unknown>,
      isError,
    };
  } catch {
    return {
      payload: { text },
      isError,
    };
  }
}

/**
 * Internal MCP Client used exclusively by the Genie AI Agent.
 * Connects to the REAL remote Streamable HTTP /mcp endpoint forwarding the user's Bearer JWT.
 * Never bypasses MCP to touch the database directly.
 */
export class GenieMcpClient {
  private readonly client: Client;
  private readonly transport: StreamableHTTPClientTransport;

  constructor(
    mcpUrl: string,
    bearerToken: string,
    private readonly timeoutMs = 15_000,
  ) {
    this.client = new Client({ name: "twiggy-genie-agent", version: "1.0.0" });
    this.transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${bearerToken}`,
        },
      },
    });
  }

  async connect(): Promise<void> {
    await withTimeout(this.client.connect(this.transport), this.timeoutMs, "MCP connect");
  }

  async listTools(): Promise<ToolDefinition[]> {
    const list = await withTimeout(this.client.listTools(), this.timeoutMs, "MCP tools/list");
    return list.tools.map((t) => ({
      name: t.name,
      description: t.description ?? "",
      inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: "object", properties: {} },
    }));
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolExecutionResult> {
    const res = await withTimeout(
      this.client.callTool({ name, arguments: args }),
      this.timeoutMs,
      `MCP tool ${name}`,
    );
    return parseMcpResult(res as Record<string, unknown>);
  }

  async close(): Promise<void> {
    try {
      await this.client.close();
    } catch {
      // Ignore close errors on already-closed transport
    }
  }
}
