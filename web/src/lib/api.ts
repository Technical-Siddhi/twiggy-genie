import type {
  AgentSseEvent,
  AuthUser,
  CartView,
  ContextualRecommendations,
  ConversationSummary,
  DietType,
  OrderEventEntry,
  OrderPreview,
  OrderStatus,
  OrderSummary,
  OrderTrackView,
  UserProfile,
} from "./types";

/**
 * Normalizes backend order responses (`formatOrder`) into a guaranteed safe UI shape.
 * Matches backend field names (`events`, `placed_at`, `items`) while staying tolerant
 * of optional derived fields (`can_cancel`, `item_count`) or legacy `timeline`/`created_at`.
 */
export function normalizeOrder(raw: Record<string, unknown>): OrderTrackView {
  const status = String(raw.status ?? "PLACED") as OrderStatus;
  const rawItems = Array.isArray(raw.items) ? (raw.items as Array<Record<string, unknown>>) : [];
  const items = rawItems.map((it) => ({
    dish_id: typeof it.dish_id === "string" ? it.dish_id : null,
    name: String(it.name ?? it.dish_name ?? "Item"),
    quantity: Number(it.quantity ?? 0),
    unit_price: Number(it.unit_price ?? 0),
    line_total: Number(it.line_total ?? 0),
  }));

  const rawEvents = Array.isArray(raw.events)
    ? (raw.events as Array<Record<string, unknown>>)
    : Array.isArray(raw.timeline)
      ? (raw.timeline as Array<Record<string, unknown>>)
      : [];

  const events: OrderEventEntry[] = rawEvents.map((ev) => ({
    id: typeof ev.id === "string" ? ev.id : undefined,
    from_status: (ev.from_status as OrderStatus | null) ?? null,
    to_status: String(ev.to_status ?? status) as OrderStatus,
    source: String(ev.source ?? "SYSTEM"),
    reason: typeof ev.reason === "string" ? ev.reason : null,
    created_at: String(ev.created_at ?? raw.updated_at ?? raw.placed_at ?? new Date().toISOString()),
  }));

  const rest = (raw.restaurant ?? {}) as Record<string, unknown>;
  const computedItemCount = items.reduce((sum, i) => sum + (Number.isFinite(i.quantity) ? i.quantity : 0), 0);

  return {
    order_id: String(raw.order_id ?? raw.id ?? ""),
    order_number: String(raw.order_number ?? ""),
    status,
    can_cancel:
      (status === "PLACED" || status === "ACCEPTED") && raw.can_cancel !== false,
    restaurant: {
      id: String(rest.id ?? ""),
      name: String(rest.name ?? "Restaurant"),
      city: typeof rest.city === "string" ? rest.city : undefined,
      cuisine: typeof rest.cuisine === "string" ? rest.cuisine : undefined,
    },
    delivery_address: String(raw.delivery_address ?? ""),
    item_count:
      typeof raw.item_count === "number" && Number.isFinite(raw.item_count)
        ? raw.item_count
        : computedItemCount,
    subtotal: Number(raw.subtotal ?? 0),
    total: Number(raw.total ?? 0),
    currency: String(raw.currency ?? "INR"),
    eta_minutes:
      typeof raw.eta_minutes === "number" && Number.isFinite(raw.eta_minutes)
        ? raw.eta_minutes
        : null,
    items,
    events,
    placed_at: String(raw.placed_at ?? raw.created_at ?? new Date().toISOString()),
    updated_at: String(raw.updated_at ?? raw.placed_at ?? raw.created_at ?? new Date().toISOString()),
  };
}

const ORDER_STATUS_RANK: Record<OrderStatus, number> = {
  PLACED: 0,
  ACCEPTED: 1,
  PREPARING: 2,
  OUT_FOR_DELIVERY: 3,
  DELIVERED: 4,
  CANCELLED: 5,
};

/**
 * Prevents stale HTTP/SSE responses from regressing an order's lifecycle status.
 * Once an order reaches a later state (or terminal DELIVERED/CANCELLED), older payloads cannot revert it.
 */
export function mergeOrderMonotonic(
  existing: OrderTrackView | undefined,
  incoming: OrderTrackView,
): OrderTrackView {
  if (!existing) return incoming;
  const existingRank = ORDER_STATUS_RANK[existing.status] ?? -1;
  const incomingRank = ORDER_STATUS_RANK[incoming.status] ?? -1;

  // Never regress a terminal or more-advanced status with a stale snapshot.
  const keepExistingStatus =
    existing.status === "DELIVERED" ||
    existing.status === "CANCELLED" ||
    existingRank > incomingRank;

  const status = keepExistingStatus ? existing.status : incoming.status;

  // Merge unique status events sorted chronologically
  const seen = new Set<string>();
  const mergedEvents: OrderEventEntry[] = [];
  for (const ev of [...(existing.events ?? []), ...(incoming.events ?? [])]) {
    const key = ev.id ?? `${ev.to_status}:${ev.created_at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    mergedEvents.push(ev);
  }
  mergedEvents.sort((a, b) => a.created_at.localeCompare(b.created_at));

  return {
    ...existing,
    ...incoming,
    status,
    can_cancel: status === "PLACED" || status === "ACCEPTED",
    items: incoming.items.length > 0 ? incoming.items : existing.items,
    item_count: incoming.item_count || existing.item_count,
    events: mergedEvents,
    updated_at:
      existing.updated_at.localeCompare(incoming.updated_at) > 0
        ? existing.updated_at
        : incoming.updated_at,
  };
}

/**
 * Normalizes backend previewOrder() responses so items[].dish_name renders reliably as item.name.
 */
export function normalizePreview(raw: Record<string, unknown>): OrderPreview {
  const rest = (raw.restaurant ?? {}) as Record<string, unknown>;
  const rawItems = Array.isArray(raw.items) ? (raw.items as Array<Record<string, unknown>>) : [];
  const items = rawItems.map((it) => {
    const label = String(it.name ?? it.dish_name ?? "Item");
    return {
      dish_id: String(it.dish_id ?? ""),
      name: label,
      dish_name: typeof it.dish_name === "string" ? it.dish_name : label,
      quantity: Number(it.quantity ?? 0),
      unit_price: Number(it.unit_price ?? 0),
      line_total: Number(it.line_total ?? 0),
      veg_type: typeof it.veg_type === "string" ? it.veg_type : undefined,
      allergens: Array.isArray(it.allergens) ? (it.allergens as string[]) : undefined,
    };
  });

  return {
    confirmation_id: String(raw.confirmation_id ?? ""),
    cart_id: typeof raw.cart_id === "string" ? raw.cart_id : undefined,
    restaurant: {
      id: String(rest.id ?? ""),
      name: String(rest.name ?? "Restaurant"),
      city: String(rest.city ?? ""),
      cuisine: typeof rest.cuisine === "string" ? rest.cuisine : undefined,
    },
    items,
    subtotal: Number(raw.subtotal ?? 0),
    total: Number(raw.total ?? 0),
    currency: String(raw.currency ?? "INR"),
    eta_minutes:
      typeof raw.eta_minutes === "number" && Number.isFinite(raw.eta_minutes)
        ? raw.eta_minutes
        : null,
    delivery_address: String(raw.delivery_address ?? ""),
    expires_at: String(raw.expires_at ?? new Date().toISOString()),
    requires_high_value_reconfirmation: Boolean(raw.requires_high_value_reconfirmation),
    reconfirmation_threshold:
      typeof raw.high_value_threshold === "number"
        ? raw.high_value_threshold
        : typeof raw.reconfirmation_threshold === "number"
          ? raw.reconfirmation_threshold
          : 2000,
    reconfirmed_at: typeof raw.reconfirmed_at === "string" ? raw.reconfirmed_at : null,
    next_step: typeof raw.next_step === "string" ? raw.next_step : undefined,
  };
}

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

function isWakeupStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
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

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(
      503,
      "SERVICE_UNAVAILABLE",
      "Could not reach the Twiggy Genie server. If it is waking up from sleep, please wait a few seconds and try again.",
    );
  }
  const isJson = res.headers.get("content-type")?.includes("application/json");
  const data = isJson ? await res.json() : null;

  if (!res.ok) {
    const errObj = data?.error;
    const fallbackMessage = isWakeupStatus(res.status)
      ? "The server is waking up from sleep. Please wait a few seconds and retry."
      : `Request failed (${res.status})`;
    throw new ApiError(
      res.status,
      errObj?.code ?? (isWakeupStatus(res.status) ? "SERVICE_UNAVAILABLE" : "REQUEST_FAILED"),
      errObj?.message ?? fallbackMessage,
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

  getGroupMode(token: string) {
    return apiFetch<{
      active: boolean;
      conversation_id: string | null;
      constraints: {
        groupSize?: number | null;
        maxBudget?: number | null;
        minJainQuantity?: number;
        excludedAllergens?: string[];
      } | null;
    }>("/api/group-mode", token);
  },

  resetGroupMode(token: string) {
    return apiFetch<{ reset: boolean; cleared_conversations: number }>("/api/group-mode", token, {
      method: "DELETE",
    });
  },

  // Orders & Confirmation
  async previewOrder(token: string, delivery_address?: string) {
    const raw = await apiFetch<Record<string, unknown>>("/api/orders/preview", token, {
      method: "POST",
      body: JSON.stringify(delivery_address ? { delivery_address } : {}),
    });
    return normalizePreview(raw);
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

  async placeOrder(token: string, payload: { confirmation_id: string; idempotency_key: string }) {
    const raw = await apiFetch<Record<string, unknown>>("/api/orders", token, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return normalizeOrder(raw);
  },

  async listOrders(token: string): Promise<{ total: number; orders: OrderSummary[] }> {
    const raw = await apiFetch<{ total?: number; orders?: Array<Record<string, unknown>> }>(
      "/api/orders",
      token,
    );
    const list = Array.isArray(raw?.orders) ? raw.orders.map(normalizeOrder) : [];
    return { total: raw?.total ?? list.length, orders: list };
  },

  async trackOrder(token: string, orderId: string) {
    const raw = await apiFetch<Record<string, unknown>>(`/api/orders/${orderId}/track`, token);
    return normalizeOrder(raw);
  },

  async cancelOrder(token: string, orderId: string, reason?: string) {
    const raw = await apiFetch<Record<string, unknown>>(`/api/orders/${orderId}/cancel`, token, {
      method: "POST",
      body: JSON.stringify(reason ? { reason } : {}),
    });
    return normalizeOrder(raw);
  },

  getContextualRecommendations(token: string) {
    return apiFetch<ContextualRecommendations>("/api/recommendations/context", token);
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
      title: string;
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
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new ApiError(
        503,
        "SERVICE_UNAVAILABLE",
        "Could not reach the Twiggy Genie server. If it is waking up from sleep, please wait a few seconds and try again.",
      );
    }

    if (!res.ok) {
      let msg = isWakeupStatus(res.status)
        ? "The server is waking up from sleep. Please wait a few seconds and retry."
        : `Chat request failed (${res.status})`;
      let code = isWakeupStatus(res.status) ? "SERVICE_UNAVAILABLE" : "CHAT_FAILED";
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
          if (parsed.event === "snapshot" && d.order && typeof d.order === "object") {
            handlers.onSnapshot(normalizeOrder(d.order as Record<string, unknown>));
          } else if (parsed.event === "status_update" && d.event && typeof d.event === "object") {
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
