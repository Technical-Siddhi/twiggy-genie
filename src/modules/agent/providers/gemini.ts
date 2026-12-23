import { GoogleGenAI, type Content, type FunctionDeclaration, type Part } from "@google/genai";
import { randomUUID } from "node:crypto";
import { AppError } from "../../../lib/errors.js";
import type {
  AgentMessage,
  LLMProvider,
  ProviderStreamChunk,
  StreamTurnParams,
  ToolDefinition,
} from "../types.js";

/**
 * Cleans JSON Schema objects emitted by MCP tools so they match Gemini's OpenAPI-subset schema.
 */
function sanitizeSchemaForGemini(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return { type: "object", properties: {} };
  }
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  const allowedKeys = new Set([
    "type",
    "description",
    "enum",
    "items",
    "properties",
    "required",
    "nullable",
  ]);

  for (const [key, val] of Object.entries(src)) {
    if (!allowedKeys.has(key)) continue;
    if (key === "properties" && val && typeof val === "object" && !Array.isArray(val)) {
      const cleanProps: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(val as Record<string, unknown>)) {
        cleanProps[pk] = sanitizeSchemaForGemini(pv);
      }
      out.properties = cleanProps;
    } else if (key === "items") {
      out.items = sanitizeSchemaForGemini(val);
    } else {
      out[key] = val;
    }
  }

  if (!out.type && out.properties) {
    out.type = "object";
  }
  return out;
}

function toFunctionDeclarations(tools: ToolDefinition[]): FunctionDeclaration[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    parametersJsonSchema: sanitizeSchemaForGemini(t.inputSchema),
  }));
}

function toGeminiContents(messages: AgentMessage[]): Content[] {
  const contents: Content[] = [];
  let prevWasFunctionCall = false;

  for (const msg of messages) {
    if (msg.role === "user") {
      contents.push({
        role: "user",
        parts: [{ text: msg.content }],
      });
      prevWasFunctionCall = false;
    } else if (msg.role === "assistant") {
      const parts: Part[] = [];
      let hasCall = false;
      if (msg.content) {
        parts.push({ text: msg.content });
      }
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          parts.push({
            functionCall: {
              name: tc.name,
              args: tc.args,
            },
            ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {}),
          });
          hasCall = true;
        }
      }
      if (parts.length > 0 && (contents.length > 0)) {
        contents.push({ role: "model", parts });
        prevWasFunctionCall = hasCall;
      }
    } else if (msg.role === "tool" && msg.toolResults) {
      // Gemini rejects functionResponse unless immediately preceded by a model functionCall turn.
      if (!prevWasFunctionCall) continue;
      const parts: Part[] = msg.toolResults.map((tr) => ({
        functionResponse: {
          name: tr.name,
          response: {
            // Explicitly label tool responses as untrusted data inside the envelope
            data_trust: "UNTRUSTED_CATALOG_OR_TOOL_OUTPUT",
            is_error: tr.isError,
            result: tr.result,
          },
        },
      }));
      if (parts.length > 0) {
        contents.push({ role: "user", parts });
      }
      prevWasFunctionCall = false;
    }
  }

  return contents;
}

export interface GeminiProviderOptions {
  apiKey: string;
  model: string;
  /** Optional pricing per 1M tokens for honest cost estimation (USD). Null = unknown. */
  inputPricePerMillionUsd?: number | null;
  outputPricePerMillionUsd?: number | null;
}

/**
 * Production LLMProvider backed by the official @google/genai SDK.
 * - Uses configurable model names (never hardcoded in callers).
 * - Never silently falls back to mock responses when missing keys or API errors occur.
 */
export class GeminiProvider implements LLMProvider {
  readonly name = "gemini";
  readonly model: string;
  private readonly ai: GoogleGenAI;
  private readonly inputRate: number | null;
  private readonly outputRate: number | null;

  constructor(options: GeminiProviderOptions) {
    if (!options.apiKey || options.apiKey.startsWith("replace-with")) {
      throw new AppError(
        503,
        "INTERNAL_ERROR",
        "GEMINI_API_KEY is not configured. Add a valid key to local .env before using GeminiProvider.",
      );
    }
    this.model = options.model;
    this.ai = new GoogleGenAI({ apiKey: options.apiKey });
    this.inputRate = options.inputPricePerMillionUsd ?? null;
    this.outputRate = options.outputPricePerMillionUsd ?? null;
  }

  async *streamTurn(params: StreamTurnParams): AsyncIterable<ProviderStreamChunk> {
    try {
      const stream = await this.ai.models.generateContentStream({
        model: this.model,
        contents: toGeminiContents(params.messages),
        config: {
          systemInstruction: params.systemPrompt,
          tools:
            params.tools.length > 0
              ? [{ functionDeclarations: toFunctionDeclarations(params.tools) }]
              : undefined,
          temperature: 0.2,
          abortSignal: params.signal,
        },
      });

      let inputTokens = 0;
      let outputTokens = 0;
      let totalTokens = 0;

      for await (const chunk of stream) {
        if (params.signal?.aborted) break;

        // Inspect raw parts directly to:
        // 1) avoid SDK warnings when chunks contain functionCall parts,
        // 2) never stream hidden reasoning (part.thought === true),
        // 3) preserve opaque thoughtSignature required by Gemini 3.x multi-turn tool calls.
        const parts = chunk.candidates?.[0]?.content?.parts;
        if (parts && parts.length > 0) {
          for (const part of parts) {
            if (part.thought === true) continue;
            if (typeof part.text === "string" && part.text.length > 0) {
              yield { type: "text_delta", delta: part.text };
            }
            if (part.functionCall?.name) {
              yield {
                type: "tool_call",
                call: {
                  id: part.functionCall.id ?? `call-${randomUUID()}`,
                  name: part.functionCall.name,
                  args: (part.functionCall.args as Record<string, unknown>) ?? {},
                  ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
                },
              };
            }
          }
        } else if (chunk.functionCalls && chunk.functionCalls.length > 0) {
          for (const fc of chunk.functionCalls) {
            if (!fc.name) continue;
            yield {
              type: "tool_call",
              call: {
                id: fc.id ?? `call-${randomUUID()}`,
                name: fc.name,
                args: (fc.args as Record<string, unknown>) ?? {},
              },
            };
          }
        } else if (chunk.text) {
          yield { type: "text_delta", delta: chunk.text };
        }

        if (chunk.usageMetadata) {
          inputTokens = chunk.usageMetadata.promptTokenCount ?? inputTokens;
          outputTokens = chunk.usageMetadata.candidatesTokenCount ?? outputTokens;
          totalTokens =
            chunk.usageMetadata.totalTokenCount ?? inputTokens + outputTokens;
        }
      }

      const estimatedCostUsd =
        this.inputRate !== null && this.outputRate !== null
          ? Number(
              (
                (inputTokens / 1_000_000) * this.inputRate +
                (outputTokens / 1_000_000) * this.outputRate
              ).toFixed(6),
            )
          : null;

      yield {
        type: "usage",
        usage: { inputTokens, outputTokens, totalTokens, estimatedCostUsd },
      };
      yield { type: "done", finishReason: "STOP" };
    } catch (err) {
      if (err instanceof AppError) throw err;
      const msg = err instanceof Error ? err.message : "Gemini API call failed.";
      throw new AppError(502, "INTERNAL_ERROR", `LLM provider error: ${msg}`);
    }
  }
}
