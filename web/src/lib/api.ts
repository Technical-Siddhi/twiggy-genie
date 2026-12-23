import type {
  AgentSseEvent,
  AuthUser,
  CartView,
  ConversationSummary,
  DietType,
  OrderEventEntry,
  OrderPreview,
  OrderSummary,
  OrderTrackView,
  UserProfile,
} from "./types";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function apiFetch<T>(
  path: string,
  token: string | null,
  init: RequestInit = {},
): Promise<T> {
  const headers: Record<string, string> = {
    ...(init.body ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(init.headers as Record<string, string> | undefined),
  };

  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  const isJson = res.headers.get("content-type")?.includes("application/json");
  const data = isJson ? await res.json() : null;

  if (!res.ok) {
    const errObj = data?.error;
    throw new ApiError(
      res.status,
      errObj?.code ?? "REQUEST_FAILED",
      errObj?.message ?? `Request failed (${res.status})`,
    );
  }
  return data as T;
}

function parseSseBlock(block: string): { event: string; data: unknown } | null {
  let eventName = "message";
  const dataLines: string[] = [];
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trim());
    }
  }
  if (dataLines.length === 0) return null;
  try {
    return { event: eventName, data: JSON.parse(dataLines.join("\n")) };
  } catch {
    return null;
  }
}

export const api = {
  // Auth & Profile
  register(payload: {
    email: string;
    password: string;
    full_name: string;
    city: string;
    address?: string;
    diet: DietType;
    allergens: string[];
    default_budget?: number;
  }) {
    return apiFetch<{ token: string; user: AuthUser }>("/api/auth/register", null, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  login(payload: { email: string; password: string }) {
    return apiFetch<{ token: string; user: AuthUser }>("/api/auth/login", null, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  me(token: string) {
    return apiFetch<AuthUser>("/api/auth/me", token);
  },

  updateProfile(
    token: string,
    payload: {
      city?: string;
      address?: string | null;
      diet?: DietType;
      allergens?: string[];
      default_budget?: number | null;
    },
  ) {
    return apiFetch<UserProfile>("/api/profile", token, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  // Cart
  getCart(token: string) {
    return apiFetch<CartView>("/api/cart", token);
  },

  addToCart(token: string, payload: { dish_id: string; quantity?: number; notes?: string }) {
    return apiFetch<CartView>("/api/cart/items", token, {
      method: "POST",
      body: JSON.stringify({ quantity: 1, ...payload }),
    });
  },

  updateCartItem(token: string, itemId: string, quantity: number) {
    return apiFetch<CartView>(`/api/cart/items/${itemId}`, token, {
      method: "PATCH",
      body: JSON.stringify({ quantity }),
    });
  },

  removeCartItem(token: string, itemId: string) {
    return apiFetch<CartView>(`/api/cart/items/${itemId}`, token, {
      method: "DELETE",
    });
  },

  clearCart(token: string) {
    return apiFetch<CartView>("/api/cart", token, { method: "DELETE" });
  },

  // Orders & Confirmation
  previewOrder(token: string, delivery_address?: string) {
    return apiFetch<OrderPreview>("/api/orders/preview", token, {
      method: "POST",
      body: JSON.stringify(delivery_address ? { delivery_address } : {}),
    });
  },

  reconfirmOrder(token: string, confirmationId: string) {
    return apiFetch<{
      confirmation_id: string;
      reconfirmed_at: string;
      expires_at: string;
      ready_to_place: boolean;
    }>(`/api/orders/confirmations/${confirmationId}/reconfirm`, token, {
      method: "POST",
    });
  },

  placeOrder(token: string, payload: { confirmation_id: string; idempotency_key: string }) {
    return apiFetch<OrderTrackView>("/api/orders", token, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  listOrders(token: string) {
    return apiFetch<{ total: number; orders: OrderSummary[] }>("/api/orders", token);
  },

  trackOrder(token: string, orderId: string) {
    return apiFetch<OrderTrackView>(`/api/orders/${orderId}/track`, token);
  },

  cancelOrder(token: string, orderId: string, reason?: string) {
    return apiFetch<OrderTrackView>(`/api/orders/${orderId}/cancel`, token, {
      method: "POST",
      body: JSON.stringify(reason ? { reason } : {}),
    });
  },

  // Conversations
  listConversations(token: string) {
    return apiFetch<{ total: number; conversations: ConversationSummary[] }>(
      "/api/conversations",
      token,
    );
  },

  getConversation(token: string, conversationId: string) {
    return apiFetch<{
      id: string;
      turn_count: number;
      confirmation_stage: string;
      pending_confirmation: {
        confirmation_id: string;
        expires_at: string;
        total: number;
        requires_high_value_reconfirmation: boolean;
        stage: string;
      } | null;
      messages: Array<{ role: "user" | "assistant"; content: string; timestamp: string }>;
      updated_at: string;
    }>(`/api/conversations/${conversationId}`, token);
  },

  deleteConversation(token: string, conversationId: string) {
    return apiFetch<{ deleted: boolean; id: string }>(
      `/api/conversations/${conversationId}`,
      token,
      { method: "DELETE" },
    );
  },

  // Real SSE streaming chat (POST /api/chat)
  async streamChat(
    token: string,
    payload: { message: string; conversation_id?: string },
    onEvent: (event: AgentSseEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await fetch(`${API_BASE}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok) {
      let msg = `Chat request failed (${res.status})`;
      let code = "CHAT_FAILED";
      try {
        const body = await res.json();
        if (body?.error?.message) msg = body.error.message;
        if (body?.error?.code) code = body.error.code;
      } catch {
        // Ignore parse error
      }
      throw new ApiError(res.status, code, msg);
    }

    if (!res.body) {
      throw new ApiError(500, "NO_STREAM", "Server did not return a readable stream.");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? "";
        for (const part of parts) {
          const parsed = parseSseBlock(part);
          if (parsed && parsed.data && typeof parsed.data === "object") {
            onEvent(parsed.data as AgentSseEvent);
          }
        }
      }
      if (buffer.trim()) {
        const parsed = parseSseBlock(buffer);
        if (parsed && parsed.data && typeof parsed.data === "object") {
          onEvent(parsed.data as AgentSseEvent);
        }
      }
    } finally {
      reader.releaseLock();
    }
  },

  // Real SSE live order tracking stream (GET /api/orders/:id/events)
  async streamOrderEvents(
    token: string,
    orderId: string,
    handlers: {
      onSnapshot: (order: OrderTrackView) => void;
      onStatusUpdate: (event: OrderEventEntry & { order_id: string }) => void;
      onError?: (err: unknown) => void;
    },
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const res = await fetch(`${API_BASE}/api/orders/${orderId}/events`, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      });
      if (!res.ok || !res.body) {
        throw new ApiError(res.status, "STREAM_FAILED", `Tracking stream error (${res.status})`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? "";
        for (const part of parts) {
          const parsed = parseSseBlock(part);
          if (!parsed || !parsed.data || typeof parsed.data !== "object") continue;
          const d = parsed.data as Record<string, unknown>;
          if (parsed.event === "snapshot" && d.order) {
            handlers.onSnapshot(d.order as OrderTrackView);
          } else if (parsed.event === "status_update" && d.event) {
            handlers.onStatusUpdate(d.event as OrderEventEntry & { order_id: string });
          }
        }
      }
      reader.releaseLock();
    } catch (err) {
      if (!signal.aborted) {
        handlers.onError?.(err);
      }
    }
  },
};
