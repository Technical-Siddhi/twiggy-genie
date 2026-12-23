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
    if (key === "description" && typeof val === "string") {
      // Trim verbose JSON-schema prose sent on every Gemini call without losing meaning.
      out.description = val.length > 90 ? `${val.slice(0, 87)}...` : val;
    } else if (key === "properties" && val && typeof val === "object" && !Array.isArray(val)) {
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
    description: t.description.length > 140 ? `${t.description.slice(0, 137)}...` : t.description,
    parametersJsonSchema: sanitizeSchemaForGemini(t.inputSchema),
  }));
}

function isRetryableGeminiError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: number }).status;
  if (status === 429 || status === 503 || status === 502 || status === 504) return true;
  const msg = String((err as { message?: unknown }).message ?? err);
  return (
    /"code"\s*:\s*(429|503|502|504)\b/.test(msg) ||
    /\b(UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED)\b/i.test(msg) ||
    /high demand/i.test(msg)
  );
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new Error("Aborted"));
    };
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function pickFields(
  obj: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (obj[k] !== undefined) out[k] = obj[k];
  }
  return out;
}

/**
 * Compacts older (historical) tool results to slash input token usage across multi-turn
 * chats while preserving IDs, names, prices, diet/allergens, cart, confirmation, and order state.
 * Never mutates stored messages; applied solely when constructing provider request contents.
 */
export function compactToolResultForHistory(
  toolName: string,
  result: Record<string, unknown>,
  isError: boolean,
): Record<string, unknown> {
  if (isError) {
    const err = result.error as Record<string, unknown> | undefined;
    return err
      ? { error: pickFields(err, ["code", "message"]) }
      : { error: { message: String(result.message ?? "Tool error") } };
  }

  if (toolName === "search_restaurants" && Array.isArray(result.restaurants)) {
    const list = result.restaurants as Record<string, unknown>[];
    const kept = list.slice(0, 8).map((r) =>
      pickFields(r, [
        "id",
        "restaurant_id",
        "name",
        "cuisine",
        "city",
        "rating",
        "is_open",
        "price_band",
        "eta_minutes",
        "min_price",
        "avg_price",
      ]),
    );
    return {
      total: result.total ?? list.length,
      restaurants: kept,
      ...(list.length > kept.length ? { _omitted_count: list.length - kept.length } : {}),
      _compacted: true,
    };
  }

  if (toolName === "get_menu" && Array.isArray(result.dishes)) {
    const list = result.dishes as Record<string, unknown>[];
    const kept = list.slice(0, 10).map((d) =>
      pickFields(d, [
        "id",
        "dish_id",
        "name",
        "price",
        "veg_type",
        "jain_friendly",
        "spice_level",
        "allergens",
        "prep_minutes",
        "rating",
      ]),
    );
    const restaurant =
      result.restaurant && typeof result.restaurant === "object"
        ? pickFields(result.restaurant as Record<string, unknown>, [
            "id",
            "name",
            "cuisine",
            "city",
            "is_open",
            "rating",
            "eta_minutes",
          ])
        : undefined;
    return {
      ...(restaurant ? { restaurant } : {}),
      total: result.total ?? list.length,
      dishes: kept,
      ...(list.length > kept.length ? { _omitted_count: list.length - kept.length } : {}),
      _compacted: true,
    };
  }

  if (toolName === "track_order" && Array.isArray(result.timeline)) {
    const tl = result.timeline as Record<string, unknown>[];
    return {
      ...pickFields(result, [
        "order_id",
        "order_number",
        "status",
        "total",
        "subtotal",
        "delivery_address",
        "eta_minutes",
        "restaurant_name",
      ]),
      timeline: tl.slice(-3).map((e) => pickFields(e, ["to_status", "source", "created_at"])),
      _compacted: true,
    };
  }

  // Keep cart, preview_order, and place_order compact context intact (IDs, prices, confirmation_id, totals).
  if (typeof result.description === "string") {
    const clone = { ...result };
    delete clone.description;
    return clone;
  }
  return result;
}

function compactCurrentTurnToolResult(
  toolName: string,
  result: Record<string, unknown>,
  isError: boolean,
): Record<string, unknown> {
  if (isError) return result;
  if (toolName === "search_restaurants" && Array.isArray(result.restaurants)) {
    const list = result.restaurants as Record<string, unknown>[];
    return {
      total: result.total ?? list.length,
      restaurants: list.slice(0, 8).map((r) =>
        pickFields(r, [
          "id",
          "name",
          "cuisine",
          "rating",
          "is_open",
          "eta_minutes",
          "min_price",
          "avg_price",
        ]),
      ),
    };
  }
  if (toolName === "get_menu" && Array.isArray(result.dishes)) {
    const list = result.dishes as Record<string, unknown>[];
    const rest =
      result.restaurant && typeof result.restaurant === "object"
        ? pickFields(result.restaurant as Record<string, unknown>, [
            "id",
            "name",
            "cuisine",
            "is_open",
            "rating",
            "eta_minutes",
          ])
        : undefined;
    return {
      ...(rest ? { restaurant: rest } : {}),
      total: result.total_dishes ?? list.length,
      dishes: list.slice(0, 16).map((d) =>
        pickFields(d, [
          "id",
          "name",
          "price",
          "veg_type",
          "jain_friendly",
          "spice_level",
          "allergens",
        ]),
      ),
      ...(list.length > 16 ? { _omitted_count: list.length - 16 } : {}),
    };
  }
  return result;
}

export function toGeminiContentsForProvider(messages: AgentMessage[]): Content[] {
  // Identify the latest tool message index so only OLDER tool results get compacted.
  let lastToolIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "tool") {
      lastToolIdx = i;
      break;
    }
  }

  const contents: Content[] = [];
  let prevWasFunctionCall = false;

  for (let idx = 0; idx < messages.length; idx++) {
    const msg = messages[idx];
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
      if (parts.length > 0 && contents.length > 0) {
        contents.push({ role: "model", parts });
        prevWasFunctionCall = hasCall;
      }
    } else if (msg.role === "tool" && msg.toolResults) {
      // Gemini rejects functionResponse unless immediately preceded by a model functionCall turn.
      if (!prevWasFunctionCall) continue;
      const shouldCompact = idx < lastToolIdx;
      const parts: Part[] = msg.toolResults.map((tr) => ({
        functionResponse: {
          name: tr.name,
          response: {
            // Explicitly label tool responses as untrusted data inside the envelope
            data_trust: "UNTRUSTED_CATALOG_OR_TOOL_OUTPUT",
            is_error: tr.isError,
            result: shouldCompact
              ? compactToolResultForHistory(tr.name, tr.result, tr.isError)
              : compactCurrentTurnToolResult(tr.name, tr.result, tr.isError),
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
  /** Max retries for transient 503/429 failures BEFORE any chunk is emitted. */
  maxRetries?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  /** Injectable hooks for deterministic unit tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  client?: Pick<GoogleGenAI, "models">;
}

/**
 * Production LLMProvider backed by the official @google/genai SDK.
 * - Uses configurable model names (never hardcoded in callers).
 * - Bounded exponential backoff with jitter ONLY before emitting any chunk (prevents duplicates).
 * - Compacts historical tool payloads while keeping the latest tool result intact.
 * - Never silently falls back to mock responses when missing keys or API errors occur.
 */
export class GeminiProvider implements LLMProvider {
  readonly name = "gemini";
  readonly model: string;
  private readonly ai: Pick<GoogleGenAI, "models">;
  private readonly inputRate: number | null;
  private readonly outputRate: number | null;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(options: GeminiProviderOptions) {
    if (!options.apiKey || options.apiKey.startsWith("replace-with")) {
      throw new AppError(
        503,
        "INTERNAL_ERROR",
        "GEMINI_API_KEY is not configured. Add a valid key to local .env before using GeminiProvider.",
      );
    }
    this.model = options.model;
    this.ai = options.client ?? new GoogleGenAI({ apiKey: options.apiKey });
    this.inputRate = options.inputPricePerMillionUsd ?? null;
    this.outputRate = options.outputPricePerMillionUsd ?? null;
    this.maxRetries = options.maxRetries ?? 2;
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 400;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 3000;
    this.sleepFn = options.sleep ?? defaultSleep;
  }

  async *streamTurn(params: StreamTurnParams): AsyncIterable<ProviderStreamChunk> {
    const contents = toGeminiContentsForProvider(params.messages);
    const tools =
      params.tools.length > 0
        ? [{ functionDeclarations: toFunctionDeclarations(params.tools) }]
        : undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let emittedAnyChunk = false;
      try {
        const stream = await this.ai.models.generateContentStream({
          model: this.model,
          contents,
          config: {
            systemInstruction: params.systemPrompt,
            tools,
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
                emittedAnyChunk = true;
                yield { type: "text_delta", delta: part.text };
              }
              if (part.functionCall?.name) {
                emittedAnyChunk = true;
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
              emittedAnyChunk = true;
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
            emittedAnyChunk = true;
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
        return;
      } catch (err) {
        if (err instanceof AppError) throw err;
        const canRetry =
          !emittedAnyChunk &&
          !params.signal?.aborted &&
          attempt < this.maxRetries &&
          isRetryableGeminiError(err);

        if (canRetry) {
          const exp = Math.min(this.maxRetryDelayMs, this.baseRetryDelayMs * 2 ** attempt);
          const jitter = Math.floor(Math.random() * Math.max(50, Math.floor(exp * 0.3)));
          await this.sleepFn(exp + jitter, params.signal);
          continue;
        }

        const rawMsg = err instanceof Error ? err.message : "Gemini API call failed.";
        const isQuota =
          /\b429\b|RESOURCE_EXHAUSTED|quota/i.test(rawMsg) ||
          (err as { status?: number })?.status === 429;
        throw new AppError(
          isQuota ? 429 : 502,
          isQuota ? "RATE_LIMITED" : "INTERNAL_ERROR",
          isQuota
            ? "AI rate limit or quota reached. Please wait a moment and try again."
            : `LLM provider error: ${rawMsg}`,
        );
      }
    }
  }
}
