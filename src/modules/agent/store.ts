import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import type { GroupConstraints } from "./group-guardrails.js";
import type {
  AgentMessage,
  AgentToolCall,
  AgentToolResult,
  ConfirmationStage,
  ConversationState,
  PendingConfirmationState,
} from "./types.js";

const DEFAULT_MAX_MESSAGES = 24;

/**
 * Pure helper keeping the most recent bounded history window aligned to a user-turn
 * boundary so assistant toolCalls and tool results are never orphaned.
 */
export function trimMessagesToWindow(
  messages: AgentMessage[],
  maxMessages = DEFAULT_MAX_MESSAGES,
): AgentMessage[] {
  if (messages.length <= maxMessages) return messages;
  const sliced = messages.slice(-maxMessages);
  const firstUserIdx = sliced.findIndex((m) => m.role === "user");
  return firstUserIdx >= 0 ? sliced.slice(firstUserIdx) : sliced;
}

export function deriveConversationTitle(firstUserMessage: string): string {
  const cleaned = firstUserMessage.replace(/\s+/g, " ").trim();
  if (!cleaned) return "New conversation";
  return cleaned.length > 60 ? `${cleaned.slice(0, 57)}…` : cleaned;
}

export interface ConversationListItem {
  id: string;
  title: string;
  message_count: number;
  turn_count: number;
  confirmation_stage: ConfirmationStage;
  updated_at: string;
}

/**
 * PostgreSQL-backed persistent conversation store.
 *
 * Security & correctness guarantees:
 * 1. Strict per-user ownership on every read, write, and delete (cross-user returns null/false).
 * 2. Restores multi-turn context across backend restarts, keeping LLM context bounded & turn-aligned.
 * 3. Preserves opaque provider thoughtSignature internally in tool_calls_json without exposing it via REST APIs.
 * 4. NEVER restores an expired, used, invalidated, or declined order confirmation as valid.
 */
export class ConversationStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly maxMessages = DEFAULT_MAX_MESSAGES,
  ) {}

  private hydratePendingConfirmation(conv: {
    id: string;
    userId: string;
    confirmationStage: string;
    confirmationCreatedAtTurn: number | null;
    firstConfirmedAtTurn: number | null;
    secondConfirmedAtTurn: number | null;
    pendingConfirmation: {
      id: string;
      userId: string;
      status: string;
      expiresAt: Date;
      quotedTotal: number;
      needsReconfirmHighValue: boolean;
    } | null;
  }): { state: PendingConfirmationState | null; needsDbClear: boolean } {
    const pc = conv.pendingConfirmation;
    if (!pc || conv.confirmationStage === "NONE") {
      return { state: null, needsDbClear: Boolean(pc || conv.confirmationStage !== "NONE") };
    }
    // Fail-closed: never restore confirmations that belong to another user, are non-PENDING, or expired!
    const valid =
      pc.userId === conv.userId &&
      pc.status === "PENDING" &&
      pc.expiresAt.getTime() > Date.now();
    if (!valid) {
      return { state: null, needsDbClear: true };
    }

    const stage = (
      ["AWAIT_FIRST_CONFIRM", "AWAIT_SECOND_CONFIRM", "READY_TO_PLACE"].includes(
        conv.confirmationStage,
      )
        ? conv.confirmationStage
        : "AWAIT_FIRST_CONFIRM"
    ) as ConfirmationStage;

    return {
      state: {
        confirmationId: pc.id,
        expiresAt: pc.expiresAt.toISOString(),
        total: pc.quotedTotal,
        requiresHighValueReconfirmation: pc.needsReconfirmHighValue,
        stage,
        createdAtTurn: conv.confirmationCreatedAtTurn ?? 0,
        firstConfirmedAtTurn: conv.firstConfirmedAtTurn,
        secondConfirmedAtTurn: conv.secondConfirmedAtTurn,
      },
      needsDbClear: false,
    };
  }

  private async hydrateConversation(
    row: {
      id: string;
      userId: string;
      title: string;
      turnCount: number;
      confirmationStage: string;
      confirmationCreatedAtTurn: number | null;
      firstConfirmedAtTurn: number | null;
      secondConfirmedAtTurn: number | null;
      groupConstraintsJson: Prisma.JsonValue | null;
      createdAt: Date;
      updatedAt: Date;
      pendingConfirmation: {
        id: string;
        userId: string;
        status: string;
        expiresAt: Date;
        quotedTotal: number;
        needsReconfirmHighValue: boolean;
      } | null;
      messages: Array<{
        role: string;
        content: string;
        toolCallsJson: Prisma.JsonValue | null;
        toolResultsJson: Prisma.JsonValue | null;
        createdAt: Date;
      }>;
    },
    applyWindowTrim: boolean,
  ): Promise<ConversationState> {
    const { state: pendingConfirmation, needsDbClear } = this.hydratePendingConfirmation(row);

    if (needsDbClear) {
      await this.prisma.conversation.updateMany({
        where: { id: row.id, userId: row.userId },
        data: {
          pendingConfirmationId: null,
          confirmationStage: "NONE",
          confirmationCreatedAtTurn: null,
          firstConfirmedAtTurn: null,
          secondConfirmedAtTurn: null,
        },
      });
    }

    const mapped: AgentMessage[] = row.messages.map((m) => ({
      role: m.role as AgentMessage["role"],
      content: m.content,
      ...(m.toolCallsJson ? { toolCalls: m.toolCallsJson as unknown as AgentToolCall[] } : {}),
      ...(m.toolResultsJson
        ? { toolResults: m.toolResultsJson as unknown as AgentToolResult[] }
        : {}),
      timestamp: m.createdAt.toISOString(),
    }));

    return {
      id: row.id,
      userId: row.userId,
      title: row.title,
      turnCount: row.turnCount,
      messages: applyWindowTrim ? trimMessagesToWindow(mapped, this.maxMessages) : mapped,
      pendingConfirmation,
      groupConstraints: (row.groupConstraintsJson as unknown as GroupConstraints | null) ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async getOrCreate(userId: string, conversationId?: string): Promise<ConversationState> {
    const id = conversationId ?? randomUUID();

    if (conversationId) {
      const existing = await this.prisma.conversation.findFirst({
        where: { id, userId },
        include: {
          pendingConfirmation: true,
          messages: {
            orderBy: { sequence: "desc" },
            take: this.maxMessages + 6, // Extra buffer so turn-boundary trimming preserves full turns
          },
        },
      });
      if (existing) {
        existing.messages.reverse();
        return this.hydrateConversation(existing, true);
      }
      // Do NOT let a user hijack another user's existing conversation UUID — generate a fresh ID.
      const otherOwner = await this.prisma.conversation.findUnique({
        where: { id },
        select: { id: true },
      });
      const safeId = otherOwner ? randomUUID() : id;
      const created = await this.prisma.conversation.create({
        data: { id: safeId, userId, title: "New conversation" },
        include: { pendingConfirmation: true, messages: true },
      });
      return this.hydrateConversation(created, true);
    }

    const created = await this.prisma.conversation.create({
      data: { id, userId, title: "New conversation" },
      include: { pendingConfirmation: true, messages: true },
    });
    return this.hydrateConversation(created, true);
  }

  async getOwned(userId: string, conversationId: string): Promise<ConversationState | null> {
    const existing = await this.prisma.conversation.findFirst({
      where: { id: conversationId, userId },
      include: {
        pendingConfirmation: true,
        messages: {
          orderBy: { sequence: "asc" },
        },
      },
    });
    if (!existing) return null;
    return this.hydrateConversation(existing, false);
  }

  async listOwned(userId: string): Promise<ConversationListItem[]> {
    const rows = await this.prisma.conversation.findMany({
      where: { userId },
      include: {
        pendingConfirmation: {
          select: { id: true, status: true, expiresAt: true },
        },
        _count: {
          select: {
            messages: {
              where: { role: { in: ["user", "assistant"] } },
            },
          },
        },
      },
      orderBy: { updatedAt: "desc" },
      take: 40,
    });

    return rows.map((r) => {
      const pc = r.pendingConfirmation;
      const isValidPending =
        pc !== null && pc.status === "PENDING" && pc.expiresAt.getTime() > Date.now();
      return {
        id: r.id,
        title: r.title,
        message_count: r._count.messages,
        turn_count: r.turnCount,
        confirmation_stage: (isValidPending ? r.confirmationStage : "NONE") as ConfirmationStage,
        updated_at: r.updatedAt.toISOString(),
      };
    });
  }

  async appendMessage(state: ConversationState, msg: AgentMessage): Promise<void> {
    // Update bounded in-memory window used by current agent turn
    state.messages = trimMessagesToWindow([...state.messages, msg], this.maxMessages);
    state.updatedAt = new Date().toISOString();

    await this.prisma.$transaction(async (tx) => {
      const last = await tx.conversationMessage.findFirst({
        where: { conversationId: state.id },
        orderBy: { sequence: "desc" },
        select: { sequence: true },
      });
      const nextSeq = (last?.sequence ?? 0) + 1;

      await tx.conversationMessage.create({
        data: {
          conversationId: state.id,
          sequence: nextSeq,
          role: msg.role,
          content: msg.content,
          toolCallsJson: msg.toolCalls
            ? (msg.toolCalls as unknown as Prisma.InputJsonValue)
            : undefined,
          toolResultsJson: msg.toolResults
            ? (msg.toolResults as unknown as Prisma.InputJsonValue)
            : undefined,
        },
      });

      const titleUpdate =
        msg.role === "user" && state.title === "New conversation"
          ? deriveConversationTitle(msg.content)
          : undefined;

      if (titleUpdate) {
        state.title = titleUpdate;
      }

      await tx.conversation.updateMany({
        where: { id: state.id, userId: state.userId },
        data: {
          ...(titleUpdate ? { title: titleUpdate } : {}),
          updatedAt: new Date(),
        },
      });
    });
  }

  async saveMetadata(state: ConversationState): Promise<void> {
    const pc = state.pendingConfirmation;
    await this.prisma.conversation.updateMany({
      where: { id: state.id, userId: state.userId },
      data: {
        title: state.title,
        turnCount: state.turnCount,
        pendingConfirmationId: pc?.confirmationId ?? null,
        confirmationStage: pc?.stage ?? "NONE",
        confirmationCreatedAtTurn: pc?.createdAtTurn ?? null,
        firstConfirmedAtTurn: pc?.firstConfirmedAtTurn ?? null,
        secondConfirmedAtTurn: pc?.secondConfirmedAtTurn ?? null,
        groupConstraintsJson: state.groupConstraints
          ? (state.groupConstraints as unknown as Prisma.InputJsonValue)
          : Prisma.DbNull,
        updatedAt: new Date(),
      },
    });
  }

  async deleteOwned(userId: string, conversationId: string): Promise<boolean> {
    const res = await this.prisma.conversation.deleteMany({
      where: { id: conversationId, userId },
    });
    return res.count > 0;
  }
}
