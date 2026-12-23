import { randomUUID } from "node:crypto";
import type { AgentMessage, ConversationState } from "./types.js";

const DEFAULT_MAX_MESSAGES = 24;
const DEFAULT_MAX_CONVERSATIONS_PER_USER = 20;
const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

/**
 * Isolated per-user conversation store with bounded history to control token usage & memory.
 * Strictly enforces userId ownership on every read, write, and delete — zero cross-user leakage.
 */
export class ConversationStore {
  private readonly store = new Map<string, ConversationState>();

  constructor(
    private readonly maxMessages = DEFAULT_MAX_MESSAGES,
    private readonly maxPerUser = DEFAULT_MAX_CONVERSATIONS_PER_USER,
    private readonly ttlMs = DEFAULT_TTL_MS,
  ) {}

  private key(userId: string, conversationId: string): string {
    return `${userId}::${conversationId}`;
  }

  private pruneExpired() {
    const cutoff = Date.now() - this.ttlMs;
    for (const [k, v] of this.store.entries()) {
      if (new Date(v.updatedAt).getTime() < cutoff) {
        this.store.delete(k);
      }
    }
  }

  getOrCreate(userId: string, conversationId?: string): ConversationState {
    this.pruneExpired();
    const id = conversationId ?? randomUUID();
    const k = this.key(userId, id);
    const existing = this.store.get(k);
    if (existing) {
      return existing;
    }

    // Enforce bounded conversations per user (evict oldest)
    const userEntries = [...this.store.entries()]
      .filter(([, v]) => v.userId === userId)
      .sort((a, b) => a[1].updatedAt.localeCompare(b[1].updatedAt));
    while (userEntries.length >= this.maxPerUser) {
      const oldest = userEntries.shift();
      if (oldest) this.store.delete(oldest[0]);
    }

    const now = new Date().toISOString();
    const created: ConversationState = {
      id,
      userId,
      turnCount: 0,
      messages: [],
      pendingConfirmation: null,
      createdAt: now,
      updatedAt: now,
    };
    this.store.set(k, created);
    return created;
  }

  getOwned(userId: string, conversationId: string): ConversationState | null {
    this.pruneExpired();
    return this.store.get(this.key(userId, conversationId)) ?? null;
  }

  listOwned(userId: string): Array<{
    id: string;
    message_count: number;
    turn_count: number;
    confirmation_stage: string;
    updated_at: string;
  }> {
    this.pruneExpired();
    return [...this.store.values()]
      .filter((c) => c.userId === userId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((c) => ({
        id: c.id,
        message_count: c.messages.length,
        turn_count: c.turnCount,
        confirmation_stage: c.pendingConfirmation?.stage ?? "NONE",
        updated_at: c.updatedAt,
      }));
  }

  appendMessage(state: ConversationState, msg: AgentMessage) {
    state.messages.push(msg);
    if (state.messages.length > this.maxMessages) {
      // Keep most recent bounded window aligned to a user-turn boundary
      // so we never orphan assistant toolCalls or tool results.
      const sliced = state.messages.slice(-this.maxMessages);
      const firstUserIdx = sliced.findIndex((m) => m.role === "user");
      state.messages = firstUserIdx >= 0 ? sliced.slice(firstUserIdx) : sliced;
    }
    state.updatedAt = new Date().toISOString();
  }

  deleteOwned(userId: string, conversationId: string): boolean {
    return this.store.delete(this.key(userId, conversationId));
  }
}
