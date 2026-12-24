import { useCallback, useEffect, useRef, useState } from "react";
import { Menu, ShoppingBag } from "lucide-react";
import { useAuth } from "./context/AuthContext";
import { api, ApiError, mergeOrderMonotonic, normalizePreview } from "./lib/api";
import type {
  AgentSseEvent,
  CartView,
  ChatDishCard,
  ChatRestaurantCard,
  ContextualRecommendations,
  ConversationSummary,
  OrderSummary,
  OrderTrackView,
  UiChatMessage,
} from "./lib/types";
import { AuthScreen } from "./components/AuthScreen";
import { BrandLogo } from "./components/BrandLogo";
import { CartPanel } from "./components/CartPanel";
import { ChatComposer } from "./components/ChatComposer";
import { ChatMessageList } from "./components/ChatMessageList";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { OrderHistoryView } from "./components/OrderHistoryView";
import { ProfileModal } from "./components/ProfileModal";
import { Sidebar } from "./components/Sidebar";

export function App() {
  const { token, user, loading, sessionError, refreshUser, logout } = useAuth();
  const [activeView, setActiveView] = useState<"chat" | "orders">("chat");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [cart, setCart] = useState<CartView | null>(null);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [contextualRecs, setContextualRecs] = useState<ContextualRecommendations | null>(null);
  const [groupModeActive, setGroupModeActive] = useState(false);
  const [trackOrderId, setTrackOrderId] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [toast, setToast] = useState<{ kind: "err" | "ok"; text: string } | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const msgSeqRef = useRef(0);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((kind: "err" | "ok", text: string) => {
    setToast({ kind, text });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const refreshCart = useCallback(async () => {
    if (!token) return;
    try {
      setCart(await api.getCart(token));
    } catch {
      // ignore transient refresh failure
    }
  }, [token]);

  const handleOrderSynced = useCallback((synced: OrderTrackView) => {
    setOrders((prev) => {
      const idx = prev.findIndex((o) => o.order_id === synced.order_id);
      if (idx === -1) return [synced, ...prev];
      const next = [...prev];
      next[idx] = mergeOrderMonotonic(prev[idx], synced);
      return next;
    });
  }, []);

  const refreshOrders = useCallback(async () => {
    if (!token) return;
    try {
      const res = await api.listOrders(token);
      setOrders((prev) => {
        const prevMap = new Map(prev.map((o) => [o.order_id, o]));
        return res.orders.map((incoming) =>
          mergeOrderMonotonic(prevMap.get(incoming.order_id), incoming),
        );
      });
    } catch {
      // ignore
    }
  }, [token]);

  const refreshConversations = useCallback(async () => {
    if (!token) return;
    try {
      const res = await api.listConversations(token);
      setConversations(res.conversations);
    } catch {
      // ignore
    }
  }, [token]);

  const refreshContextualRecs = useCallback(async () => {
    if (!token) return;
    try {
      setContextualRecs(await api.getContextualRecommendations(token));
    } catch {
      setContextualRecs(null);
    }
  }, [token]);

  const refreshGroupMode = useCallback(async () => {
    if (!token) return;
    try {
      const res = await api.getGroupMode(token);
      setGroupModeActive(Boolean(res.active));
    } catch {
      // ignore transient failure
    }
  }, [token]);

  useEffect(() => {
    if (!token) {
      setMessages([]);
      setConversationId(null);
      setConversations([]);
      setCart(null);
      setOrders([]);
      setContextualRecs(null);
      setGroupModeActive(false);
      return;
    }
    void Promise.all([
      refreshCart(),
      refreshOrders(),
      refreshConversations(),
      refreshContextualRecs(),
      refreshGroupMode(),
    ]);
  }, [token, refreshCart, refreshOrders, refreshConversations, refreshContextualRecs, refreshGroupMode]);

  useEffect(() => {
    if (token && user?.profile) {
      void refreshContextualRecs();
    }
  }, [token, user?.profile?.city, user?.profile?.diet, user?.profile?.default_budget, refreshContextualRecs]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleStopStream = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightRef.current = false;
    setStreaming(false);
  }, []);

  const handleSendMessage = useCallback(
    async (rawText: string) => {
      if (!token || inFlightRef.current || streaming) return;
      const text = rawText.trim();
      if (!text) return;

      inFlightRef.current = true;
      setActiveView("chat");
      msgSeqRef.current += 1;
      const seq = msgSeqRef.current;
      const userMsgId = `u-${seq}-${Date.now()}`;
      const assistantMsgId = `a-${seq}-${Date.now()}`;
      const now = new Date().toISOString();

      setMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          role: "user",
          content: text,
          timestamp: now,
          toolTraces: [],
          restaurants: [],
          dishes: [],
        },
        {
          id: assistantMsgId,
          role: "assistant",
          content: "",
          userPrompt: text,
          timestamp: now,
          streaming: true,
          toolTraces: [],
          restaurants: [],
          dishes: [],
        },
      ]);

      setStreaming(true);
      const controller = new AbortController();
      abortRef.current = controller;

      const patchAssistant = (fn: (m: UiChatMessage) => UiChatMessage) => {
        setMessages((prev) => prev.map((m) => (m.id === assistantMsgId ? fn(m) : m)));
      };

      const applyEvent = (ev: AgentSseEvent) => {
        switch (ev.type) {
          case "message_start":
            setConversationId(ev.conversation_id);
            patchAssistant((m) => ({
              ...m,
              provider: ev.provider,
              model: ev.model,
            }));
            break;

          case "text_delta":
            patchAssistant((m) => ({ ...m, content: m.content + ev.delta }));
            break;

          case "tool_call_started":
            patchAssistant((m) => ({
              ...m,
              toolTraces: [
                ...m.toolTraces,
                {
                  call_id: ev.call_id,
                  tool_name: ev.tool_name,
                  args: ev.args,
                  status: "running",
                },
              ],
            }));
            break;

          case "tool_call_completed":
            patchAssistant((m) => {
              const summary = ev.summary ?? {};
              const nextRestaurants = Array.isArray(summary.restaurants)
                ? (summary.restaurants as ChatRestaurantCard[])
                : m.restaurants;
              let nextDishes = m.dishes;
              if (Array.isArray(summary.dishes)) {
                const incoming = summary.dishes as ChatDishCard[];
                const merged = new Map<string, ChatDishCard>();
                for (const d of m.dishes) merged.set(`${d.restaurant_id ?? ""}:${d.id}`, d);
                for (const d of incoming) merged.set(`${d.restaurant_id ?? ""}:${d.id}`, d);
                nextDishes = [...merged.values()];
              }
              return {
                ...m,
                restaurants: nextRestaurants,
                dishes: nextDishes,
                toolTraces: m.toolTraces.map((t) =>
                  t.call_id === ev.call_id
                    ? { ...t, status: "completed", duration_ms: ev.duration_ms, summary }
                    : t,
                ),
              };
            });
            break;

          case "tool_call_error":
            patchAssistant((m) => ({
              ...m,
              toolTraces: m.toolTraces.map((t) =>
                t.call_id === ev.call_id
                  ? {
                      ...t,
                      status: "error",
                      duration_ms: ev.duration_ms,
                      error_code: ev.code,
                      error_message: ev.message,
                    }
                  : t,
              ),
            }));
            break;

          case "cart_updated":
            setCart(ev.cart as unknown as CartView);
            break;

          case "order_preview":
            patchAssistant((m) => ({
              ...m,
              preview: normalizePreview(ev.preview as Record<string, unknown>),
            }));
            break;

          case "confirmation_required":
            patchAssistant((m) => ({
              ...m,
              confirmationPrompt: {
                confirmation_id: ev.confirmation_id,
                expires_at: ev.expires_at,
                total: ev.total,
                stage: "first",
                message: ev.message,
              },
            }));
            break;

          case "high_value_reconfirmation_required":
            patchAssistant((m) => ({
              ...m,
              confirmationPrompt: {
                confirmation_id: ev.confirmation_id,
                expires_at: ev.expires_at,
                total: ev.total,
                threshold: ev.threshold,
                stage: "second",
                message: ev.message,
              },
            }));
            break;

          case "order_placed":
            patchAssistant((m) => ({
              ...m,
              placedOrder: ev.order,
              confirmationPrompt: undefined,
            }));
            void refreshCart();
            void refreshOrders();
            break;

          case "error":
            patchAssistant((m) => ({
              ...m,
              error: { code: ev.code, message: ev.message, retryable: ev.retryable },
            }));
            break;

          case "done":
            setConversationId(ev.conversation_id);
            patchAssistant((m) => ({
              ...m,
              streaming: false,
              latency_ms: ev.latency_ms,
              usage: ev.usage,
              content: m.content || ev.text,
            }));
            break;
        }
      };

      try {
        await api.streamChat(
          token,
          { message: text, conversation_id: conversationId ?? undefined },
          applyEvent,
          controller.signal,
        );
      } catch (err) {
        if (!controller.signal.aborted) {
          patchAssistant((m) => ({
            ...m,
            streaming: false,
            error: {
              code: err instanceof ApiError ? err.code : "STREAM_ERROR",
              message: err instanceof Error ? err.message : "Failed to reach Twiggy Genie API.",
            },
          }));
        }
      } finally {
        patchAssistant((m) => ({ ...m, streaming: false }));
        inFlightRef.current = false;
        setStreaming(false);
        abortRef.current = null;
        void refreshConversations();
        void refreshGroupMode();
      }
    },
    [token, streaming, conversationId, refreshCart, refreshOrders, refreshConversations, refreshGroupMode],
  );

  const handleNewChat = () => {
    handleStopStream();
    setConversationId(null);
    setMessages([]);
    setActiveView("chat");
  };

  const handleSelectConversation = async (id: string) => {
    if (!token) return;
    handleStopStream();
    try {
      const data = await api.getConversation(token, id);
      setConversationId(data.id);
      setActiveView("chat");
      setMessages(
        data.messages.map((m, idx) => ({
          id: `${id}-${idx}`,
          role: m.role,
          content: m.content,
          timestamp: m.timestamp,
          toolTraces: [],
          restaurants: [],
          dishes: [],
        })),
      );
    } catch (err) {
      showToast("err", err instanceof ApiError ? err.message : "Could not load conversation.");
    }
  };

  const handleDeleteConversation = async (id: string) => {
    if (!token) return;
    try {
      await api.deleteConversation(token, id);
      if (id === conversationId) {
        setConversationId(null);
        setMessages([]);
      }
      await refreshConversations();
    } catch (err) {
      showToast("err", err instanceof ApiError ? err.message : "Could not delete conversation.");
    }
  };

  const handleAddDishDirect = async (dishId: string) => {
    if (!token) return;
    setCartBusy(true);
    try {
      const updated = await api.addToCart(token, { dish_id: dishId, quantity: 1 });
      setCart(updated);
      showToast("ok", "Added to cart.");
      // Invalidate any stale confirmation prompts in visible messages
      setMessages((prev) => prev.map((m) => ({ ...m, confirmationPrompt: undefined })));
    } catch (err) {
      showToast("err", err instanceof ApiError ? err.message : "Could not add dish.");
    } finally {
      setCartBusy(false);
    }
  };

  const handleUpdateQty = async (itemId: string, qty: number) => {
    if (!token) return;
    setCartBusy(true);
    try {
      const updated =
        qty <= 0 ? await api.removeCartItem(token, itemId) : await api.updateCartItem(token, itemId, qty);
      setCart(updated);
      setMessages((prev) => prev.map((m) => ({ ...m, confirmationPrompt: undefined })));
    } catch (err) {
      showToast("err", err instanceof ApiError ? err.message : "Could not update cart.");
    } finally {
      setCartBusy(false);
    }
  };

  const handleRemoveItem = async (itemId: string) => {
    if (!token) return;
    setCartBusy(true);
    try {
      setCart(await api.removeCartItem(token, itemId));
      setMessages((prev) => prev.map((m) => ({ ...m, confirmationPrompt: undefined })));
    } catch (err) {
      showToast("err", err instanceof ApiError ? err.message : "Could not remove item.");
    } finally {
      setCartBusy(false);
    }
  };

  const handleClearCart = async () => {
    if (!token) return;
    setCartBusy(true);
    try {
      setCart(await api.clearCart(token));
      setMessages((prev) => prev.map((m) => ({ ...m, confirmationPrompt: undefined })));
    } catch (err) {
      showToast("err", err instanceof ApiError ? err.message : "Could not clear cart.");
    } finally {
      setCartBusy(false);
    }
  };

  const handleResetGroupMode = async () => {
    if (!token) return;
    setCartBusy(true);
    try {
      await api.resetGroupMode(token);
      setGroupModeActive(false);
      showToast("ok", "Group rules cleared. Account diet & allergen guardrails stay active.");
    } catch (err) {
      showToast("err", err instanceof ApiError ? err.message : "Could not reset group rules.");
    } finally {
      setCartBusy(false);
    }
  };

  // Direct deterministic cart preview — works independently of Gemini availability (0 LLM calls).
  const handlePreviewOrderFromCart = async () => {
    if (!token || cartBusy) return;
    setMobileCartOpen(false);
    setActiveView("chat");
    setCartBusy(true);
    msgSeqRef.current += 1;
    const msgId = `direct-prev-${msgSeqRef.current}-${Date.now()}`;
    const now = new Date().toISOString();

    try {
      const preview = await api.previewOrder(token);
      const needsHv = Boolean(preview.requires_high_value_reconfirmation);
      setMessages((prev) => [
        ...prev.map((m) => ({ ...m, confirmationPrompt: undefined })),
        {
          id: msgId,
          role: "assistant",
          content: needsHv
            ? `Here is your order preview for **${preview.restaurant.name}**. Because the total exceeds ₹${(preview.reconfirmation_threshold ?? 2000).toLocaleString("en-IN")}, two separate explicit confirmations are required.`
            : `Here is your order preview for **${preview.restaurant.name}**. Review the items below and click **Yes, place order** to confirm.`,
          timestamp: now,
          toolTraces: [],
          restaurants: [],
          dishes: [],
          preview,
          confirmationPrompt: {
            confirmation_id: preview.confirmation_id,
            expires_at: preview.expires_at,
            total: preview.total,
            stage: "first",
            threshold: preview.reconfirmation_threshold ?? 2000,
            message: `Confirm preview for ₹${preview.total}`,
            direct: true,
          },
        },
      ]);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "PREVIEW_FAILED";
      const msg = err instanceof Error ? err.message : "Could not preview your order.";
      const groupHint = code.startsWith("GROUP_")
        ? "\n\nI did not modify your cart. If this is no longer a group order, click **Reset group** in the cart panel — your account diet and allergen guardrails remain active."
        : "";
      setMessages((prev) => [
        ...prev,
        {
          id: msgId,
          role: "assistant",
          content: `${msg}${groupHint}`,
          timestamp: now,
          toolTraces: [],
          restaurants: [],
          dishes: [],
          error: { code, message: msg },
        },
      ]);
      showToast("err", msg);
      if (code.startsWith("GROUP_")) void refreshGroupMode();
    } finally {
      setCartBusy(false);
    }
  };

  // Handles confirmation buttons for both direct REST previews (zero Gemini dependency) and agent previews.
  const handleConfirmAction = async (reply: string) => {
    const lastPrompt = messages[messages.length - 1]?.confirmationPrompt;
    const lastMsgId = messages[messages.length - 1]?.id;
    if (!lastPrompt?.direct || !token || !lastMsgId) {
      void handleSendMessage(reply);
      return;
    }

    const now = new Date().toISOString();
    if (reply === "no") {
      setMessages((prev) => [
        ...prev.map((m) => (m.id === lastMsgId ? { ...m, confirmationPrompt: undefined } : m)),
        {
          id: `direct-cancel-${Date.now()}`,
          role: "assistant",
          content: "Got it — I have not placed the order. Your cart is still intact.",
          timestamp: now,
          toolTraces: [],
          restaurants: [],
          dishes: [],
        },
      ]);
      return;
    }

    // Two-step explicit confirmation for high-value orders (> ₹2,000)
    const threshold = lastPrompt.threshold ?? 2000;
    if (lastPrompt.stage === "first" && lastPrompt.total > threshold) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === lastMsgId
            ? {
                ...m,
                confirmationPrompt: {
                  ...lastPrompt,
                  stage: "second",
                  message: `Total ₹${lastPrompt.total} exceeds ₹${threshold}. Confirm once more to place.`,
                },
              }
            : m,
        ),
      );
      return;
    }

    setCartBusy(true);
    try {
      if (lastPrompt.stage === "second") {
        await api.reconfirmOrder(token, lastPrompt.confirmation_id);
      }
      const order = await api.placeOrder(token, {
        confirmation_id: lastPrompt.confirmation_id,
        idempotency_key: `ui-${lastPrompt.confirmation_id}`,
      });
      setMessages((prev) => [
        ...prev.map((m) => (m.id === lastMsgId ? { ...m, confirmationPrompt: undefined } : m)),
        {
          id: `direct-placed-${Date.now()}`,
          role: "assistant",
          content: `Order **${order.order_number}** placed for **₹${order.total.toLocaleString("en-IN")}**.`,
          timestamp: new Date().toISOString(),
          toolTraces: [],
          restaurants: [],
          dishes: [],
          placedOrder: order as unknown as Record<string, unknown>,
        },
      ]);
      void refreshCart();
      void refreshOrders();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : "ORDER_FAILED";
      const msg = err instanceof Error ? err.message : "Could not place order.";
      setMessages((prev) => [
        ...prev.map((m) => (m.id === lastMsgId ? { ...m, confirmationPrompt: undefined } : m)),
        {
          id: `direct-err-${Date.now()}`,
          role: "assistant",
          content: msg,
          timestamp: new Date().toISOString(),
          toolTraces: [],
          restaurants: [],
          dishes: [],
          error: { code, message: msg },
        },
      ]);
      showToast("err", msg);
    } finally {
      setCartBusy(false);
    }
  };

  const handleTrackOrder = (orderId: string) => {
    setTrackOrderId(orderId);
    setActiveView("orders");
    void refreshOrders();
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#FAF7F2] px-6 text-center">
        <div className="flex flex-col items-center gap-3">
          <BrandLogo />
          <div className="text-xs text-[#57534E]">Loading your dining profile...</div>
          <div className="max-w-xs text-[11px] text-[#A8A29E]">
            First visit after idle can take ~30–50 seconds while the server wakes up.
          </div>
        </div>
      </div>
    );
  }

  if (token && !user && sessionError) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#FAF7F2] px-6">
        <div className="w-full max-w-md rounded-2xl border border-[#E7E0D6] bg-white p-6 text-center shadow-sm">
          <div className="mb-3 flex justify-center">
            <BrandLogo compact />
          </div>
          <h1 className="font-display text-lg font-bold text-[#1C1917]">
            Connecting to Twiggy Genie
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-[#57534E]">{sessionError}</p>
          <div className="mt-5 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => void refreshUser()}
              className="rounded-xl bg-[#E85D04] px-4 py-2 text-xs font-semibold text-white hover:bg-[#C2410C]"
            >
              Retry connection
            </button>
            <button
              type="button"
              onClick={logout}
              className="rounded-xl border border-[#E7E0D6] px-4 py-2 text-xs font-medium text-[#44403C] hover:bg-[#F3EDE4]"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!token || !user) {
    return <AuthScreen />;
  }

  const cartItemCount = cart?.item_count ?? 0;

  return (
    <div className="flex h-screen overflow-hidden bg-[#FAF7F2]">
      {/* Desktop Left Sidebar */}
      <div className="hidden w-[256px] shrink-0 lg:block">
        <Sidebar
          user={user}
          activeView={activeView}
          conversations={conversations}
          activeConversationId={conversationId}
          orderCount={orders.length}
          onSelectView={setActiveView}
          onNewChat={handleNewChat}
          onSelectConversation={(id) => void handleSelectConversation(id)}
          onDeleteConversation={(id) => void handleDeleteConversation(id)}
          onOpenProfile={() => setShowProfile(true)}
          onLogout={logout}
        />
      </div>

      {/* Mobile Sidebar Drawer */}
      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-[#1C1917]/40"
            onClick={() => setMobileSidebarOpen(false)}
          />
          <div className="relative z-10 w-[270px] max-w-[85vw]">
            <Sidebar
              user={user}
              activeView={activeView}
              conversations={conversations}
              activeConversationId={conversationId}
              orderCount={orders.length}
              onSelectView={setActiveView}
              onNewChat={handleNewChat}
              onSelectConversation={(id) => void handleSelectConversation(id)}
              onDeleteConversation={(id) => void handleDeleteConversation(id)}
              onOpenProfile={() => setShowProfile(true)}
              onLogout={logout}
              onCloseMobile={() => setMobileSidebarOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Center Workspace */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Mobile Header */}
        <div className="flex items-center justify-between border-b border-[#E7E0D6] bg-white px-3 py-2.5 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            aria-label="Open menu"
            className="rounded-lg p-2 text-[#44403C] hover:bg-[#F3EDE4]"
          >
            <Menu className="h-5 w-5" />
          </button>
          <BrandLogo compact />
          <button
            type="button"
            onClick={() => setMobileCartOpen(true)}
            aria-label="Open cart"
            className="relative rounded-lg p-2 text-[#44403C] hover:bg-[#F3EDE4]"
          >
            <ShoppingBag className="h-5 w-5" />
            {cartItemCount > 0 && (
              <span className="absolute right-0.5 top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#E85D04] px-1 text-[10px] font-bold text-white">
                {cartItemCount}
              </span>
            )}
          </button>
        </div>

        {/* Toast notification */}
        {toast && (
          <div
            role="status"
            className={`mx-4 mt-2 rounded-xl px-3.5 py-2 text-xs font-medium shadow-sm ${
              toast.kind === "err"
                ? "border border-red-200 bg-red-50 text-[#B91C1C]"
                : "border border-green-200 bg-green-50 text-[#15803D]"
            }`}
          >
            {toast.text}
          </div>
        )}

        {activeView === "orders" ? (
          <ErrorBoundary
            title="Order tracking paused safely"
            onReset={() => setActiveView("chat")}
          >
            <OrderHistoryView
              token={token}
              orders={orders}
              initialSelectedOrderId={trackOrderId}
              onRefreshList={refreshOrders}
              onOrderSynced={handleOrderSynced}
            />
          </ErrorBoundary>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto">
              <ChatMessageList
                messages={messages}
                userName={user.full_name}
                userCity={user.profile?.city ?? "Bengaluru"}
                userDiet={user.profile?.diet ?? "nonveg"}
                streaming={streaming}
                contextualRecs={contextualRecs}
                onQuickPrompt={(p) => void handleSendMessage(p)}
                onAddDish={(dishId) => void handleAddDishDirect(dishId)}
                onInspectRestaurant={(r) =>
                  void handleSendMessage(`Show me the menu for ${r.name} (${r.id}).`)
                }
                onConfirmAction={(reply) => void handleConfirmAction(reply)}
                onTrackOrder={handleTrackOrder}
              />
              <div ref={scrollEndRef} />
            </div>

            <ChatComposer
              streaming={streaming}
              onSend={(msg) => void handleSendMessage(msg)}
              onStop={handleStopStream}
            />
          </>
        )}
      </main>

      {/* Desktop Right Live Cart Panel — hidden on tracking view to reclaim full workspace width */}
      {activeView === "chat" && (
        <div className="hidden w-[300px] shrink-0 lg:block xl:w-[320px]">
          <CartPanel
            cart={cart}
            userDiet={user.profile?.diet}
            userAllergens={user.profile?.allergens}
            groupModeActive={groupModeActive}
            busy={cartBusy}
            onUpdateQty={(id, qty) => void handleUpdateQty(id, qty)}
            onRemoveItem={(id) => void handleRemoveItem(id)}
            onClearCart={() => void handleClearCart()}
            onResetGroupMode={() => void handleResetGroupMode()}
            onPreviewOrder={() => void handlePreviewOrderFromCart()}
          />
        </div>
      )}

      {/* Mobile Cart Drawer */}
      {mobileCartOpen && (
        <div className="fixed inset-0 z-40 flex justify-end lg:hidden">
          <div
            className="fixed inset-0 bg-[#1C1917]/40"
            onClick={() => setMobileCartOpen(false)}
          />
          <div className="relative z-10 w-[320px] max-w-[90vw]">
            <CartPanel
              cart={cart}
              userDiet={user.profile?.diet}
              userAllergens={user.profile?.allergens}
              groupModeActive={groupModeActive}
              busy={cartBusy}
              onUpdateQty={(id, qty) => void handleUpdateQty(id, qty)}
              onRemoveItem={(id) => void handleRemoveItem(id)}
              onClearCart={() => void handleClearCart()}
              onResetGroupMode={() => void handleResetGroupMode()}
              onPreviewOrder={() => void handlePreviewOrderFromCart()}
              onCloseMobile={() => setMobileCartOpen(false)}
            />
          </div>
        </div>
      )}

      {showProfile && <ProfileModal onClose={() => setShowProfile(false)} />}
    </div>
  );
}
