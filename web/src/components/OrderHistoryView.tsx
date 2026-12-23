import { useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  Radio,
  Receipt,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { api, ApiError, mergeOrderMonotonic } from "../lib/api";
import {
  EXACT_ORDER_STEPS,
  type OrderStatus,
  type OrderSummary,
  type OrderTrackView,
} from "../lib/types";

interface OrderHistoryViewProps {
  token: string;
  orders: OrderSummary[];
  initialSelectedOrderId?: string | null;
  onRefreshList: () => Promise<void>;
  onOrderSynced?: (order: OrderTrackView) => void;
}

const STATUS_LABELS: Record<OrderStatus, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

function statusBadgeClass(status: OrderStatus): string {
  switch (status) {
    case "DELIVERED":
      return "bg-green-50 text-[#15803D] ring-1 ring-green-200";
    case "CANCELLED":
      return "bg-red-50 text-[#B91C1C] ring-1 ring-red-200";
    case "OUT_FOR_DELIVERY":
      return "bg-[#FFF7ED] text-[#C2410C] ring-1 ring-orange-200";
    default:
      return "bg-amber-50 text-amber-800 ring-1 ring-amber-200";
  }
}

function formatEventTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function isNonRetryableStatus(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.status === 400 || err.status === 401 || err.status === 403 || err.status === 404;
  }
  return false;
}

export function OrderHistoryView({
  token,
  orders,
  initialSelectedOrderId,
  onRefreshList,
  onOrderSynced,
}: OrderHistoryViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedOrderId ?? orders[0]?.order_id ?? null,
  );
  const [tracked, setTracked] = useState<OrderTrackView | null>(null);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [streamState, setStreamState] = useState<"idle" | "live" | "reconnecting" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    if (initialSelectedOrderId) {
      setSelectedId(initialSelectedOrderId);
    } else if (!selectedId && orders.length > 0) {
      setSelectedId(orders[0].order_id);
    }
  }, [initialSelectedOrderId, orders, selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setTracked(null);
      setLoadingSnapshot(false);
      setStreamState("idle");
      setError(null);
      return;
    }

    const controller = new AbortController();
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let active = true;
    let isTerminalOrder = false;

    setTracked((prev) => (prev?.order_id === selectedId ? prev : null));
    setLoadingSnapshot(true);
    setError(null);
    setStreamState("idle");

    const connect = () => {
      if (!active || controller.signal.aborted || isTerminalOrder) return;
      setStreamState("live");
      void api
        .streamOrderEvents(
          token,
          selectedId,
          {
            onSnapshot: (order) => {
              if (!active) return;
              setLoadingSnapshot(false);
              setError(null);
              let mergedOrder = order;
              setTracked((prev) => {
                mergedOrder = prev?.order_id === order.order_id ? mergeOrderMonotonic(prev, order) : order;
                return mergedOrder;
              });
              onOrderSynced?.(mergedOrder);
              if (mergedOrder.status === "DELIVERED" || mergedOrder.status === "CANCELLED") {
                isTerminalOrder = true;
                setStreamState("idle");
                controller.abort();
              }
            },
            onStatusUpdate: (ev) => {
              if (!active) return;
              let syncedOrder: OrderTrackView | null = null;
              setTracked((prev) => {
                if (!prev || prev.order_id !== ev.order_id) return prev;
                const incoming: OrderTrackView = {
                  ...prev,
                  status: ev.to_status,
                  can_cancel: ev.to_status === "PLACED" || ev.to_status === "ACCEPTED",
                  updated_at: ev.created_at,
                  events: [...(Array.isArray(prev.events) ? prev.events : []), ev],
                };
                const merged = mergeOrderMonotonic(prev, incoming);
                syncedOrder = merged;
                if (merged.status === "DELIVERED" || merged.status === "CANCELLED") {
                  isTerminalOrder = true;
                  setStreamState("idle");
                }
                return merged;
              });
              if (syncedOrder) {
                onOrderSynced?.(syncedOrder);
              }
              void onRefreshList();
            },
            onError: (err) => {
              if (!active || controller.signal.aborted || isTerminalOrder) return;
              setLoadingSnapshot(false);
              if (isNonRetryableStatus(err)) {
                setStreamState("error");
                setError(
                  err instanceof ApiError
                    ? err.message
                    : "This order could not be loaded.",
                );
                return;
              }
              setStreamState("reconnecting");
              setError("Live updates interrupted — reconnecting automatically…");
              reconnectTimer = setTimeout(connect, 4000);
            },
          },
          controller.signal,
        )
        .finally(() => {
          if (active && !controller.signal.aborted && !isTerminalOrder) {
            setLoadingSnapshot(false);
          }
        });
    };

    connect();

    return () => {
      active = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      controller.abort();
    };
  }, [token, selectedId, onRefreshList, onOrderSynced, retryToken]);

  const handleCancel = async () => {
    if (!tracked || !tracked.can_cancel) return;
    setCancelling(true);
    setError(null);
    try {
      const updated = await api.cancelOrder(
        token,
        tracked.order_id,
        "Cancelled by user from Genie UI",
      );
      setTracked(updated);
      onOrderSynced?.(updated);
      setStreamState("idle");
      await onRefreshList();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not cancel order.");
    } finally {
      setCancelling(false);
    }
  };

  const activeStepIdx = tracked ? EXACT_ORDER_STEPS.indexOf(tracked.status) : -1;
  const isTerminal = tracked?.status === "DELIVERED" || tracked?.status === "CANCELLED";
  const events = Array.isArray(tracked?.events) ? tracked.events : [];
  const items = Array.isArray(tracked?.items) ? tracked.items : [];
  const hasSelectionOutsideList =
    Boolean(selectedId) && !orders.some((o) => o.order_id === selectedId);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#FAF7F2]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E7E0D6] bg-white px-5 py-3.5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-lg font-bold text-[#1C1917]">
              Orders &amp; Live Tracking
            </h1>
            <span className="rounded-full bg-[#FFF7ED] px-2.5 py-0.5 text-[10px] font-semibold text-[#C2410C] ring-1 ring-orange-200">
              Simulated delivery
            </span>
          </div>
          <p className="text-xs text-[#78716C]">
            Order lifecycle driven by Twiggy simulator: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onRefreshList()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E0D6] bg-[#FAF7F2] px-3 py-1.5 text-xs font-medium text-[#44403C] hover:bg-[#F3EDE4]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        {orders.length === 0 && !selectedId ? (
          <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed border-[#D6CFC5] bg-white/60 p-12 text-center">
            <Receipt className="mb-3 h-10 w-10 text-[#A8A29E]" />
            <h2 className="font-display text-lg font-bold text-[#1C1917]">No orders yet</h2>
            <p className="mt-1 max-w-sm text-xs text-[#57534E]">
              Once you preview and explicitly confirm an order with Genie, it will appear here
              with real-time status updates.
            </p>
          </div>
        ) : (
          <div className="grid gap-5 lg:grid-cols-12">
            {/* Order list */}
            <div className="space-y-2.5 lg:col-span-5">
              {orders.length === 0 && hasSelectionOutsideList && (
                <div className="rounded-2xl border border-dashed border-[#D6CFC5] bg-white/70 p-4 text-xs text-[#78716C]">
                  Loading selected order details…
                </div>
              )}
              {orders.map((o) => {
                const selected = o.order_id === selectedId;
                const count =
                  typeof o.item_count === "number" && Number.isFinite(o.item_count)
                    ? o.item_count
                    : (o.items ?? []).reduce((s, i) => s + i.quantity, 0);
                return (
                  <button
                    key={o.order_id}
                    type="button"
                    onClick={() => setSelectedId(o.order_id)}
                    className={`w-full rounded-2xl border p-4 text-left transition-all ${
                      selected
                        ? "border-[#E85D04] bg-white shadow-sm ring-1 ring-[#E85D04]/25"
                        : "border-[#E7E0D6] bg-white/80 hover:border-[#D6CFC5] hover:bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-[#1C1917]">
                        {o.order_number}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(o.status)}`}
                      >
                        {STATUS_LABELS[o.status] ?? o.status}
                      </span>
                    </div>
                    <div className="mt-1.5 text-sm font-semibold text-[#1C1917]">
                      {o.restaurant.name}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs text-[#57534E]">
                      <span>
                        {count} item{count === 1 ? "" : "s"}
                      </span>
                      <span className="font-mono font-semibold text-[#1C1917]">
                        ₹{o.total.toLocaleString("en-IN")}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Live detail & timeline */}
            <div className="lg:col-span-7">
              {loadingSnapshot && !tracked ? (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-[#E7E0D6] bg-white p-12 text-center shadow-sm">
                  <Loader2 className="mb-2.5 h-6 w-6 animate-spin text-[#E85D04]" />
                  <div className="text-sm font-medium text-[#1C1917]">Loading order tracking…</div>
                  <div className="mt-0.5 text-xs text-[#78716C]">
                    Connecting to live status stream
                  </div>
                </div>
              ) : !tracked && error ? (
                <div
                  role="alert"
                  className="rounded-2xl border border-red-200 bg-white p-6 text-center shadow-sm"
                >
                  <AlertCircle className="mx-auto mb-2 h-7 w-7 text-[#B91C1C]" />
                  <h2 className="text-sm font-semibold text-[#1C1917]">Unable to load order</h2>
                  <p className="mt-1 text-xs text-[#57534E]">{error}</p>
                  <div className="mt-4 flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setRetryToken((n) => n + 1)}
                      className="rounded-xl bg-[#E85D04] px-4 py-2 text-xs font-semibold text-white hover:bg-[#C2410C]"
                    >
                      Retry
                    </button>
                    {orders.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedId(orders[0].order_id)}
                        className="rounded-xl border border-[#E7E0D6] px-4 py-2 text-xs font-medium text-[#44403C] hover:bg-[#F3EDE4]"
                      >
                        View latest order
                      </button>
                    )}
                  </div>
                </div>
              ) : tracked ? (
                <div className="space-y-4 rounded-2xl border border-[#E7E0D6] bg-white p-5 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#F3EDE4] pb-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-[#57534E]">
                          {tracked.order_number}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusBadgeClass(tracked.status)}`}
                        >
                          {STATUS_LABELS[tracked.status] ?? tracked.status}
                        </span>
                      </div>
                      <h2 className="mt-1 font-display text-xl font-bold text-[#1C1917]">
                        {tracked.restaurant.name}
                      </h2>
                      <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-[#57534E]">
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3.5 w-3.5" />
                          {tracked.delivery_address}
                        </span>
                        {typeof tracked.eta_minutes === "number" && !isTerminal && (
                          <span className="inline-flex items-center gap-1 font-medium text-[#C2410C]">
                            <Clock className="h-3.5 w-3.5" />~{tracked.eta_minutes} mins
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {isTerminal ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#F3EDE4] px-2.5 py-1 text-[10px] font-semibold text-[#57534E]">
                          {tracked.status === "DELIVERED" ? "Completed" : "Closed"}
                        </span>
                      ) : (
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold ${
                            streamState === "live"
                              ? "bg-green-50 text-[#15803D]"
                              : "bg-amber-50 text-amber-800"
                          }`}
                        >
                          <Radio
                            className={`h-3 w-3 ${streamState === "live" ? "animate-pulse" : ""}`}
                          />
                          {streamState === "live" ? "Live SSE" : "Reconnecting"}
                        </span>
                      )}
                      {tracked.can_cancel && (tracked.status === "PLACED" || tracked.status === "ACCEPTED") && (
                        <button
                          type="button"
                          disabled={cancelling}
                          onClick={() => void handleCancel()}
                          className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-[#B91C1C] hover:bg-red-100 disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          {cancelling ? "Cancelling..." : "Cancel order"}
                        </button>
                      )}
                    </div>
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-[#B91C1C]"
                    >
                      <span className="flex items-center gap-2">
                        <AlertCircle className="h-4 w-4 shrink-0" />
                        <span>{error}</span>
                      </span>
                      {streamState === "error" && (
                        <button
                          type="button"
                          onClick={() => setRetryToken((n) => n + 1)}
                          className="shrink-0 font-semibold underline"
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  )}

                  {/* Exact 5-step progress bar */}
                  {tracked.status === "CANCELLED" ? (
                    <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs font-medium text-[#B91C1C]">
                      This order has been cancelled.
                    </div>
                  ) : (
                    <div className="py-2">
                      <div className="grid grid-cols-5 gap-1.5">
                        {EXACT_ORDER_STEPS.map((step, idx) => {
                          const isDeliveredAll = tracked.status === "DELIVERED";
                          const completed = isDeliveredAll || activeStepIdx >= idx;
                          const showCheck = isDeliveredAll || (completed && activeStepIdx > idx);
                          const current = !isDeliveredAll && activeStepIdx === idx;
                          return (
                            <div key={step} className="flex flex-col items-center text-center">
                              <div
                                className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold transition-all ${
                                  showCheck
                                    ? "bg-[#15803D] text-white"
                                    : current
                                      ? "bg-[#E85D04] text-white ring-4 ring-orange-100"
                                      : "bg-[#F3EDE4] text-[#A8A29E]"
                                }`}
                              >
                                {showCheck ? (
                                  <CheckCircle2 className="h-4 w-4" />
                                ) : (
                                  idx + 1
                                )}
                              </div>
                              <span
                                className={`mt-1.5 text-[9px] sm:text-[10px] font-semibold leading-tight ${
                                  completed ? "text-[#1C1917]" : "text-[#A8A29E]"
                                }`}
                              >
                                {STATUS_LABELS[step]}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Items */}
                  <div>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[#78716C]">
                      Items
                    </h3>
                    <div className="divide-y divide-[#F3EDE4] rounded-xl border border-[#F3EDE4] bg-[#FAF7F2]/60">
                      {items.map((item, i) => (
                        <div
                          key={`${item.dish_id ?? "item"}-${i}`}
                          className="flex items-center justify-between px-3.5 py-2.5 text-xs"
                        >
                          <span>
                            <span className="font-semibold">{item.quantity}×</span> {item.name}
                          </span>
                          <span className="font-mono font-medium">
                            ₹{item.line_total.toLocaleString("en-IN")}
                          </span>
                        </div>
                      ))}
                      <div className="flex items-center justify-between px-3.5 py-2.5 text-sm font-bold text-[#1C1917]">
                        <span>Total</span>
                        <span className="font-mono">₹{tracked.total.toLocaleString("en-IN")}</span>
                      </div>
                    </div>
                  </div>

                  {/* Status events timeline */}
                  <div>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[#78716C]">
                      Status Timeline
                    </h3>
                    {events.length === 0 ? (
                      <div className="rounded-xl bg-[#FAF7F2] px-3 py-2.5 text-xs text-[#78716C]">
                        No status events recorded yet.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {events.map((ev, idx) => (
                          <div
                            key={ev.id ?? `${ev.to_status}-${idx}`}
                            className="flex items-start justify-between gap-3 rounded-xl bg-[#FAF7F2] px-3 py-2 text-xs"
                          >
                            <div>
                              <span className="font-mono font-semibold text-[#1C1917]">
                                {ev.to_status}
                              </span>
                              {ev.reason && (
                                <span className="ml-2 text-[#57534E]">{ev.reason}</span>
                              )}
                            </div>
                            <span className="shrink-0 font-mono text-[10px] text-[#78716C]">
                              {formatEventTime(ev.created_at)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl border border-[#E7E0D6] bg-white p-10 text-center text-xs text-[#78716C]">
                  Select an order to view live tracking.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
