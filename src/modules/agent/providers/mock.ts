import { randomUUID } from "node:crypto";
import type {
  AgentToolCall,
  LLMProvider,
  ProviderStreamChunk,
  StreamTurnParams,
} from "../types.js";

export type MockTurnResponder = (
  params: StreamTurnParams,
) => Promise<ProviderStreamChunk[]> | ProviderStreamChunk[];

/**
 * Deterministic MockProvider for unit, integration, and CI testing ONLY.
 * NEVER silently substituted for GeminiProvider in production.
 */
export class MockProvider implements LLMProvider {
  readonly name = "mock";
  readonly model = "mock-deterministic-v1";
  private readonly queue: ProviderStreamChunk[][] = [];
  private responder: MockTurnResponder | null = null;

  constructor(options?: { responder?: MockTurnResponder }) {
    this.responder = options?.responder ?? null;
  }

  enqueueText(text: string, chunks?: number): this {
    const size = chunks ?? Math.max(1, Math.ceil(text.length / 2));
    const list: ProviderStreamChunk[] = [];
    for (let i = 0; i < text.length; i += size) {
      list.push({ type: "text_delta", delta: text.slice(i, i + size) });
    }
    list.push({
      type: "usage",
      usage: { inputTokens: 120, outputTokens: Math.max(1, Math.ceil(text.length / 4)), totalTokens: 120 + Math.max(1, Math.ceil(text.length / 4)), estimatedCostUsd: 0 },
    });
    list.push({ type: "done", finishReason: "STOP" });
    this.queue.push(list);
    return this;
  }

  enqueueToolCall(name: string, args: Record<string, unknown>, id = `mock-${randomUUID()}`): this {
    const call: AgentToolCall = { id, name, args };
    this.queue.push([
      { type: "tool_call", call },
      {
        type: "usage",
        usage: { inputTokens: 150, outputTokens: 25, totalTokens: 175, estimatedCostUsd: 0 },
      },
      { type: "done", finishReason: "TOOL_CALL" },
    ]);
    return this;
  }

  setResponder(fn: MockTurnResponder): this {
    this.responder = fn;
    return this;
  }

  async *streamTurn(params: StreamTurnParams): AsyncIterable<ProviderStreamChunk> {
    if (params.signal?.aborted) {
      return;
    }

    let chunks: ProviderStreamChunk[];
    if (this.queue.length > 0) {
      chunks = this.queue.shift()!;
    } else if (this.responder) {
      chunks = await this.responder(params);
    } else {
      chunks = [
        { type: "text_delta", delta: "I'm ready to help you discover and order food safely." },
        {
          type: "usage",
          usage: { inputTokens: 50, outputTokens: 12, totalTokens: 62, estimatedCostUsd: 0 },
        },
        { type: "done", finishReason: "STOP" },
      ];
    }

    for (const c of chunks) {
      if (params.signal?.aborted) return;
      yield c;
    }
  }
}
