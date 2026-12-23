import type { DietType } from "../../generated/prisma/enums.js";
import type { GroupConstraints } from "./group-guardrails.js";

/**
 * Replaceable LLM provider contract so Gemini can be swapped or mocked cleanly in tests.
 */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type AgentMessageRole = "user" | "assistant" | "tool";

export interface AgentToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Opaque provider signature (e.g. Gemini 3.x thoughtSignature). Internal only — never emitted via SSE. */
  thoughtSignature?: string;
}

export interface AgentToolResult {
  id: string;
  name: string;
  result: Record<string, unknown>;
  isError: boolean;
}

export interface AgentMessage {
  role: AgentMessageRole;
  content: string;
  toolCalls?: AgentToolCall[];
  toolResults?: AgentToolResult[];
  timestamp: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number | null;
}

export type ProviderStreamChunk =
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; call: AgentToolCall }
  | { type: "usage"; usage: TokenUsage }
  | { type: "done"; finishReason: string };

export interface StreamTurnParams {
  systemPrompt: string;
  messages: AgentMessage[];
  tools: ToolDefinition[];
  signal?: AbortSignal;
}

export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  streamTurn(params: StreamTurnParams): AsyncIterable<ProviderStreamChunk>;
}

export interface UserPreferenceContext {
  userId: string;
  city: string;
  address: string | null;
  diet: DietType;
  allergens: string[];
  defaultBudget: number | null;
}

/**
 * Stable, typed SSE event contract consumed by the upcoming Genie React frontend.
 * Never exposes hidden reasoning, credentials, Authorization headers, or internal prompts.
 */
export type AgentSseEvent =
  | {
      type: "message_start";
      conversation_id: string;
      message_id: string;
      provider: string;
      model: string;
    }
  | { type: "text_delta"; delta: string }
  | {
      type: "tool_call_started";
      call_id: string;
      tool_name: string;
      args: Record<string, unknown>;
    }
  | {
      type: "tool_call_completed";
      call_id: string;
      tool_name: string;
      duration_ms: number;
      summary: Record<string, unknown>;
    }
  | {
      type: "tool_call_error";
      call_id: string;
      tool_name: string;
      duration_ms: number;
      code: string;
      message: string;
    }
  | { type: "cart_updated"; cart: Record<string, unknown> }
  | { type: "order_preview"; preview: Record<string, unknown> }
  | {
      type: "confirmation_required";
      confirmation_id: string;
      expires_at: string;
      total: number;
      stage: "first";
      message: string;
    }
  | {
      type: "high_value_reconfirmation_required";
      confirmation_id: string;
      expires_at: string;
      total: number;
      threshold: number;
      stage: "second";
      message: string;
    }
  | { type: "order_placed"; order: Record<string, unknown> }
  | {
      type: "error";
      code: string;
      message: string;
      retryable: boolean;
    }
  | {
      type: "done";
      conversation_id: string;
      message_id: string;
      text: string;
      tool_call_count: number;
      latency_ms: number;
      usage: TokenUsage;
      confirmation_stage: ConfirmationStage;
    };

export type ConfirmationStage =
  | "NONE"
  | "AWAIT_FIRST_CONFIRM"
  | "AWAIT_SECOND_CONFIRM"
  | "READY_TO_PLACE";

export interface PendingConfirmationState {
  confirmationId: string;
  expiresAt: string;
  total: number;
  requiresHighValueReconfirmation: boolean;
  stage: ConfirmationStage;
  createdAtTurn: number;
  firstConfirmedAtTurn: number | null;
  secondConfirmedAtTurn: number | null;
}

export interface ConversationState {
  id: string;
  userId: string;
  title: string;
  turnCount: number;
  messages: AgentMessage[];
  pendingConfirmation: PendingConfirmationState | null;
  groupConstraints?: GroupConstraints | null;
  createdAt: string;
  updatedAt: string;
}
