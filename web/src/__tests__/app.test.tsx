import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AuthScreen } from "../components/AuthScreen";
import { CartPanel } from "../components/CartPanel";
import { ChatComposer } from "../components/ChatComposer";
import { ChatMessageList, parseRequestedRestaurantLimit, renderFormattedText } from "../components/ChatMessageList";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { OrderHistoryView } from "../components/OrderHistoryView";
import { PreviewCard } from "../components/PreviewCard";
import { ToolTracePanel } from "../components/ToolTracePanel";
import { AuthProvider, useAuth } from "../context/AuthContext";
import { ApiError, api, mergeOrderMonotonic, normalizeOrder, normalizePreview } from "../lib/api";
import { COMMON_ALLERGENS, type CartView } from "../lib/types";

describe("AuthScreen", () => {
  it("switches between Sign in and Create account onboarding with diet & allergens", async () => {
    const user = userEvent.setup();
    render(
      <AuthProvider>
        <AuthScreen />
      </AuthProvider>,
    );
    expect(screen.getByText("Welcome back")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByText("Create your dining profile")).toBeInTheDocument();
    expect(screen.getByLabelText("Full name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Jain/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /peanut/i })).toBeInTheDocument();
  });
});

describe("ToolTracePanel", () => {
  it("shows MCP tool chips and expands arguments, summary, and error details", async () => {
    const user = userEvent.setup();
    render(
      <ToolTracePanel
        traces={[
          {
            call_id: "c1",
            tool_name: "search_restaurants",
            args: { city: "Bengaluru", veg: true },
            status: "completed",
            duration_ms: 24,
            summary: { total: 5 },
          },
          {
            call_id: "c2",
            tool_name: "add_to_cart",
            args: { dish_id: "D0099" },
            status: "error",
            duration_ms: 12,
            error_code: "ALLERGEN_VIOLATION",
            error_message: "Contains peanut",
          },
        ]}
      />,
    );
    expect(screen.getByText("2 MCP tool calls")).toBeInTheDocument();
    expect(screen.getByText("search_restaurants")).toBeInTheDocument();
    await user.click(screen.getByRole("button"));
    expect(screen.getByText("ALLERGEN_VIOLATION:")).toBeInTheDocument();
    expect(screen.getByText(/Contains peanut/)).toBeInTheDocument();
  });
});

describe("PreviewCard", () => {
  it("requires explicit confirmation and supports high-value second confirmation (> ₹2,000)", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onDecline = vi.fn();
    const future = new Date(Date.now() + 5 * 60 * 1000).toISOString();

    const { rerender } = render(
      <PreviewCard
        confirmationStage="second"
        confirmationId="11111111-2222-3333-4444-555555555555"
        expiresAt={future}
        total={2450}
        threshold={2000}
        onConfirm={onConfirm}
        onDecline={onDecline}
      />,
    );
    expect(screen.getByText(/High-Value Reconfirmation/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Yes, confirm ₹2,450 order/i }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    // Cancel is locked once Confirm is submitted to prevent conflicting duplicate requests
    expect(screen.getByRole("button", { name: /Cancel/i })).toBeDisabled();

    // Fresh confirmation instance verifies Decline works independently
    rerender(
      <PreviewCard
        confirmationStage="second"
        confirmationId="22222222-2222-3333-4444-555555555555"
        expiresAt={future}
        total={2450}
        threshold={2000}
        onConfirm={onConfirm}
        onDecline={onDecline}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Cancel/i }));
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it("disables confirmation button when preview is expired", () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    render(
      <PreviewCard
        confirmationStage="first"
        confirmationId="11111111-2222-3333-4444-555555555555"
        expiresAt={past}
        total={296}
        onConfirm={() => {}}
        onDecline={() => {}}
      />,
    );
    expect(screen.getByText("Expired")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Yes, place order/i })).toBeDisabled();
  });
});

describe("CartPanel", () => {
  it("renders items, high-value warning above ₹2,000, and dispatches quantity/remove actions", async () => {
    const user = userEvent.setup();
    const onUpdateQty = vi.fn();
    const onRemoveItem = vi.fn();
    const onPreview = vi.fn();

    const sampleCart: CartView = {
      cart_id: "cart-1",
      restaurant: {
        id: "R001",
        name: "Test Kitchen",
        city: "Bengaluru",
        cuisine: "South Indian",
        is_open: true,
        rating: 4.5,
      },
      items: [
        {
          item_id: "item-1",
          dish_id: "D0001",
          name: "Masala Dosa",
          veg_type: "veg",
          jain_friendly: true,
          spice_level: 2,
          allergens: ["dairy"],
          prep_minutes: 15,
          quantity: 10,
          unit_price: 220,
          line_total: 2200,
          notes: null,
        },
      ],
      item_count: 10,
      subtotal: 2200,
      total: 2200,
      currency: "INR",
      eta_minutes: 28,
      warnings: [],
    };

    render(
      <CartPanel
        cart={sampleCart}
        userDiet="veg"
        userAllergens={["peanut"]}
        busy={false}
        onUpdateQty={onUpdateQty}
        onRemoveItem={onRemoveItem}
        onClearCart={() => {}}
        onPreviewOrder={onPreview}
      />,
    );

    expect(screen.getByText(/Exceeds ₹2,000/i)).toBeInTheDocument();
    expect(screen.getByText("no peanut")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Increase quantity of Masala Dosa" }));
    expect(onUpdateQty).toHaveBeenCalledWith("item-1", 11);
    await user.click(screen.getByRole("button", { name: "Remove Masala Dosa" }));
    expect(onRemoveItem).toHaveBeenCalledWith("item-1");
    await user.click(screen.getByRole("button", { name: /Preview order to confirm/i }));
    expect(onPreview).toHaveBeenCalledTimes(1);
  });

  it("shows active Group rules badge and Reset group button without hiding account guardrails", async () => {
    const user = userEvent.setup();
    const onResetGroupMode = vi.fn();
    render(
      <CartPanel
        cart={null}
        userDiet="veg"
        userAllergens={["peanut"]}
        groupModeActive={true}
        busy={false}
        onUpdateQty={() => {}}
        onRemoveItem={() => {}}
        onClearCart={() => {}}
        onResetGroupMode={onResetGroupMode}
        onPreviewOrder={() => {}}
      />,
    );
    expect(screen.getByText("Group rules active")).toBeInTheDocument();
    expect(screen.getByText("veg")).toBeInTheDocument();
    expect(screen.getByText("no peanut")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reset group" }));
    expect(onResetGroupMode).toHaveBeenCalledTimes(1);
  });
});

describe("ChatComposer", () => {
  it("handles sending, Stop button while streaming, and graceful voice fallback", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const onStop = vi.fn();

    const { rerender } = render(
      <ChatComposer streaming={false} onSend={onSend} onStop={onStop} />,
    );

    // Unsupported voice in jsdom shows clear non-fatal notice
    await user.click(screen.getByRole("button", { name: "Start voice input" }));
    expect(screen.getByText(/Voice input is unavailable in this browser/i)).toBeInTheDocument();

    const input = screen.getByPlaceholderText(/Ask Genie/i);
    await user.type(input, "Spicy veg under 300{Enter}");
    expect(onSend).toHaveBeenCalledWith("Spicy veg under 300");

    rerender(<ChatComposer streaming={true} onSend={onSend} onStop={onStop} />);
    await user.click(screen.getByRole("button", { name: "Stop streaming response" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});

describe("Track live / OrderHistoryView regression tests", () => {
  it("normalizes exact backend formatOrder payload (events without timeline) without crashing", () => {
    const rawBackendOrder = {
      order_id: "8718a962-3836-4ec5-8a45-9f19dcfeba2a",
      order_number: "TG-2026-FB63CE",
      status: "DELIVERED",
      restaurant: { id: "R017", name: "Masala Kitchen 17", city: "Pune", cuisine: "North Indian" },
      items: [
        {
          dish_id: "D0401",
          name: "Kadai Paneer (Special)",
          unit_price: 228,
          quantity: 2,
          line_total: 456,
        },
      ],
      subtotal: 456,
      total: 456,
      currency: "INR",
      delivery_address: "Demo Address, Hadapsar, Pune",
      eta_minutes: 24,
      placed_at: "2026-12-23T07:38:51.713Z",
      updated_at: "2026-12-23T07:39:46.524Z",
      events: [
        { id: "e1", from_status: null, to_status: "PLACED", source: "MCP", reason: "Placed", created_at: "2026-12-23T07:38:51.713Z" },
        { id: "e2", from_status: "PLACED", to_status: "ACCEPTED", source: "SIMULATOR", reason: "Accepted", created_at: "2026-12-23T07:39:06.000Z" },
        { id: "e3", from_status: "ACCEPTED", to_status: "PREPARING", source: "SIMULATOR", reason: "Preparing", created_at: "2026-12-23T07:39:21.000Z" },
        { id: "e4", from_status: "PREPARING", to_status: "OUT_FOR_DELIVERY", source: "SIMULATOR", reason: "Out", created_at: "2026-12-23T07:39:36.000Z" },
        { id: "e5", from_status: "OUT_FOR_DELIVERY", to_status: "DELIVERED", source: "SIMULATOR", reason: "Delivered", created_at: "2026-12-23T07:39:46.524Z" },
      ],
    };

    const normalized = normalizeOrder(rawBackendOrder);
    expect(normalized.events).toHaveLength(5);
    expect(normalized.item_count).toBe(2);
    expect(normalized.can_cancel).toBe(false);
  });

  it("renders Track live button on order receipt and fires onTrackOrder", async () => {
    const user = userEvent.setup();
    const onTrackOrder = vi.fn();
    render(
      <ChatMessageList
        messages={[
          {
            id: "m1",
            role: "assistant",
            content: "Order placed!",
            timestamp: new Date().toISOString(),
            toolTraces: [],
            restaurants: [],
            dishes: [],
            placedOrder: {
              order_id: "8718a962-3836-4ec5-8a45-9f19dcfeba2a",
              order_number: "TG-2026-FB63CE",
              total: 456,
              status: "PLACED",
            },
          },
        ]}
        userName="Demo User"
        userCity="Pune"
        userDiet="veg"
        streaming={false}
        onQuickPrompt={() => {}}
        onAddDish={() => {}}
        onInspectRestaurant={() => {}}
        onConfirmAction={() => {}}
        onTrackOrder={onTrackOrder}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Track live" }));
    expect(onTrackOrder).toHaveBeenCalledWith("8718a962-3836-4ec5-8a45-9f19dcfeba2a");
  });

  it("renders DELIVERED order (original crash case) with exact 5-step timeline & no Cancel button", async () => {
    const delivered = normalizeOrder({
      order_id: "8718a962-3836-4ec5-8a45-9f19dcfeba2a",
      order_number: "TG-2026-FB63CE",
      status: "DELIVERED",
      restaurant: { id: "R017", name: "Masala Kitchen 17" },
      items: [{ dish_id: "D0401", name: "Kadai Paneer (Special)", quantity: 2, unit_price: 228, line_total: 456 }],
      subtotal: 456,
      total: 456,
      delivery_address: "Demo Address, Hadapsar, Pune",
      eta_minutes: 24,
      placed_at: "2026-12-23T07:38:51.713Z",
      updated_at: "2026-12-23T07:39:46.524Z",
      events: [
        { id: "e1", from_status: null, to_status: "PLACED", source: "MCP", reason: "Placed", created_at: "2026-12-23T07:38:51.713Z" },
        { id: "e2", from_status: "PLACED", to_status: "ACCEPTED", source: "SIMULATOR", reason: "Accepted", created_at: "2026-12-23T07:39:06.000Z" },
        { id: "e3", from_status: "ACCEPTED", to_status: "PREPARING", source: "SIMULATOR", reason: "Preparing", created_at: "2026-12-23T07:39:21.000Z" },
        { id: "e4", from_status: "PREPARING", to_status: "OUT_FOR_DELIVERY", source: "SIMULATOR", reason: "Out", created_at: "2026-12-23T07:39:36.000Z" },
        { id: "e5", from_status: "OUT_FOR_DELIVERY", to_status: "DELIVERED", source: "SIMULATOR", reason: "Delivered", created_at: "2026-12-23T07:39:46.524Z" },
      ],
    });

    const spy = vi.spyOn(api, "streamOrderEvents").mockImplementation(async (_t, _id, handlers) => {
      handlers.onSnapshot(delivered);
    });

    render(
      <OrderHistoryView
        token="fake"
        orders={[delivered]}
        initialSelectedOrderId={delivered.order_id}
        onRefreshList={async () => {}}
      />,
    );

    expect(await screen.findByText("Kadai Paneer (Special)")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.getByText("OUT_FOR_DELIVERY")).toBeInTheDocument();
    expect(screen.getByText("DELIVERED")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cancel order/i })).not.toBeInTheDocument();
    spy.mockRestore();
  });

  it("renders Cancel order on PLACED, hides on CANCELLED, and displays friendly 404 error", async () => {
    const placed = normalizeOrder({
      order_id: "ord-placed",
      order_number: "TG-2026-0001",
      status: "PLACED",
      restaurant: { id: "R001", name: "Test Rest" },
      items: [{ dish_id: "D0001", name: "Dosa", quantity: 1, unit_price: 120, line_total: 120 }],
      subtotal: 120,
      total: 120,
      delivery_address: "MG Road",
      events: [{ id: "e1", from_status: null, to_status: "PLACED", source: "MCP", reason: "Placed", created_at: "2026-12-23T07:38:51.713Z" }],
    });

    const spyPlaced = vi.spyOn(api, "streamOrderEvents").mockImplementation(async (_t, _id, handlers) => {
      handlers.onSnapshot(placed);
    });

    const { rerender } = render(
      <OrderHistoryView
        token="fake"
        orders={[placed]}
        initialSelectedOrderId="ord-placed"
        onRefreshList={async () => {}}
      />,
    );
    expect(await screen.findByRole("button", { name: /Cancel order/i })).toBeInTheDocument();
    expect(screen.getByText("Live SSE")).toBeInTheDocument();
    spyPlaced.mockRestore();

    const cancelled = normalizeOrder({ ...placed, order_id: "ord-cancel", status: "CANCELLED" });
    const spyCancel = vi.spyOn(api, "streamOrderEvents").mockImplementation(async (_t, _id, handlers) => {
      handlers.onSnapshot(cancelled);
    });
    rerender(
      <OrderHistoryView
        token="fake"
        orders={[cancelled]}
        initialSelectedOrderId="ord-cancel"
        onRefreshList={async () => {}}
      />,
    );
    expect(await screen.findByText(/This order has been cancelled/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cancel order/i })).not.toBeInTheDocument();
    spyCancel.mockRestore();

    const spy404 = vi.spyOn(api, "streamOrderEvents").mockImplementation(async (_t, _id, handlers) => {
      handlers.onError?.(new ApiError(404, "NOT_FOUND", "Order not found."));
    });
    rerender(
      <OrderHistoryView
        token="fake"
        orders={[]}
        initialSelectedOrderId="bad-id"
        onRefreshList={async () => {}}
      />,
    );
    expect(await screen.findByText("Unable to load order")).toBeInTheDocument();
    expect(screen.getByText("Order not found.")).toBeInTheDocument();
    spy404.mockRestore();
  });

  it("ErrorBoundary catches render crashes and shows friendly recovery UI", () => {
    const Boom = () => {
      throw new Error("Simulated render crash");
    };
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <ErrorBoundary title="Order tracking paused safely">
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByText("Order tracking paused safely")).toBeInTheDocument();
    expect(screen.getByText("Simulated render crash")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Try again/i })).toBeInTheDocument();
    consoleSpy.mockRestore();
  });
});

describe("Consolidated bug-fix regression tests", () => {
  it("prevents stale PLACED responses from regressing DELIVERED and syncs order list via onOrderSynced", async () => {
    const stale = normalizeOrder({
      order_id: "518e0025-0576-4670-a391-b5c68026f4cf",
      order_number: "TG-2026-8334DD",
      status: "PLACED",
      restaurant: { id: "R017", name: "Masala Kitchen 17" },
      items: [{ dish_id: "D0401", name: "Kadai Paneer", quantity: 1, unit_price: 228, line_total: 228 }],
      total: 228,
      events: [{ id: "e1", from_status: null, to_status: "PLACED", source: "MCP", reason: "Placed", created_at: "2026-12-23T07:40:00Z" }],
    });
    const delivered = normalizeOrder({
      ...stale,
      status: "DELIVERED",
      events: [
        ...stale.events,
        { id: "e5", from_status: "OUT_FOR_DELIVERY", to_status: "DELIVERED", source: "SIMULATOR", reason: "Delivered", created_at: "2026-12-23T07:41:00Z" },
      ],
    });

    // Stale PLACED payload MUST NOT overwrite DELIVERED
    const merged = mergeOrderMonotonic(delivered, stale);
    expect(merged.status).toBe("DELIVERED");
    expect(merged.can_cancel).toBe(false);
    expect(merged.events).toHaveLength(2);

    const onOrderSynced = vi.fn();
    const spy = vi.spyOn(api, "streamOrderEvents").mockImplementation(async (_t, _id, handlers) => {
      handlers.onSnapshot(delivered);
    });

    render(
      <OrderHistoryView
        token="fake"
        orders={[stale]}
        initialSelectedOrderId={delivered.order_id}
        onRefreshList={async () => {}}
        onOrderSynced={onOrderSynced}
      />,
    );
    expect(await screen.findByText("Simulated delivery")).toBeInTheDocument();
    expect(onOrderSynced).toHaveBeenCalledWith(expect.objectContaining({ status: "DELIVERED" }));
    spy.mockRestore();
  });

  it("normalizes backend items[].dish_name in PreviewCard and blocks duplicate confirmation clicks", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const preview = normalizePreview({
      confirmation_id: "11111111-2222-3333-4444-555555555555",
      restaurant: { id: "R017", name: "Masala Kitchen 17", city: "Pune" },
      items: [
        {
          dish_id: "D0401",
          dish_name: "Kadai Paneer (Special)",
          quantity: 2,
          unit_price: 228,
          line_total: 456,
        },
      ],
      subtotal: 456,
      total: 456,
      eta_minutes: 24,
      delivery_address: "Hadapsar, Pune",
      expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    });

    render(
      <PreviewCard
        preview={preview}
        confirmationStage="first"
        confirmationId={preview.confirmation_id}
        expiresAt={preview.expires_at}
        total={preview.total}
        onConfirm={onConfirm}
        onDecline={() => {}}
      />,
    );

    expect(screen.getByText("Kadai Paneer (Special)")).toBeInTheDocument();
    expect(screen.queryByText(/11111111/)).not.toBeInTheDocument();

    const btn = screen.getByRole("button", { name: /Yes, place order/i });
    await user.click(btn);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Submitting/i })).toBeDisabled();
  });

  it("renders Markdown headings/emphasis safely, strips UUIDs, and preserves order numbers", () => {
    const { container } = render(
      renderFormattedText(
        "### Top Picks\n1. **Masala Kitchen** *spicy*\nOrder `TG-2026-FB63CE` (ID: 8718a962-3836-4ec5-8a45-9f19dcfeba2a)\n<script>alert(1)</script>",
      ),
    );
    expect(screen.getByText("Top Picks")).toBeInTheDocument();
    expect(screen.getByText("Masala Kitchen").tagName).toBe("STRONG");
    expect(screen.getByText("spicy").tagName).toBe("EM");
    expect(screen.getByText("TG-2026-FB63CE")).toBeInTheDocument();
    expect(container.textContent).not.toContain("###");
    expect(container.textContent).not.toContain("8718a962-3836-4ec5-8a45-9f19dcfeba2a");
    expect(container.querySelector("script")).toBeNull();
  });

  it("respects requested restaurant limits and groups dishes under their restaurants", () => {
    expect(parseRequestedRestaurantLimit("Find top 2 restaurants in Pune")).toBe(2);
    expect(parseRequestedRestaurantLimit("Show me something spicy")).toBeNull();

    render(
      <ChatMessageList
        messages={[
          {
            id: "m-rec",
            role: "assistant",
            userPrompt: "Find top 2 restaurants in Pune",
            content: "Here are the top 2 spots.",
            timestamp: new Date().toISOString(),
            toolTraces: [],
            restaurants: [
              { rank: 1, id: "R001", name: "Alpha", cuisine: "North Indian", rating: 4.8, is_open: true },
              { rank: 2, id: "R002", name: "Beta", cuisine: "South Indian", rating: 4.6, is_open: true },
              { rank: 3, id: "R003", name: "Gamma", cuisine: "Desserts", rating: 4.3, is_open: true },
            ],
            dishes: [
              { id: "D0001", name: "Paneer Tikka", price: 220, veg_type: "veg", jain_friendly: false, spice_level: 3, allergens: ["dairy"], restaurant_id: "R001", restaurant_name: "Alpha" },
              { id: "D0050", name: "Masala Dosa", price: 140, veg_type: "veg", jain_friendly: false, spice_level: 1, allergens: [], restaurant_id: "R002", restaurant_name: "Beta" },
            ],
          },
        ]}
        userName="Test"
        userCity="Pune"
        userDiet="veg"
        streaming={false}
        onQuickPrompt={() => {}}
        onAddDish={() => {}}
        onInspectRestaurant={() => {}}
        onConfirmAction={() => {}}
        onTrackOrder={() => {}}
      />,
    );
    expect(screen.getByText("Top 2 recommended")).toBeInTheDocument();
    expect(screen.getByText("Additional matching options (1)")).toBeInTheDocument();
    expect(screen.getByText("Paneer Tikka")).toBeInTheDocument();
    expect(screen.getByText("Masala Dosa")).toBeInTheDocument();
    expect(screen.getByText("(R001)")).toBeInTheDocument();
    expect(screen.getByText("(R002)")).toBeInTheDocument();
  });

  it("includes all 7 dataset allergens (including egg) and supports password visibility toggle", async () => {
    expect([...COMMON_ALLERGENS]).toEqual([
      "dairy",
      "egg",
      "gluten",
      "peanut",
      "shellfish",
      "soy",
      "tree_nut",
    ]);

    const user = userEvent.setup();
    render(
      <AuthProvider>
        <AuthScreen />
      </AuthProvider>,
    );
    const pw = screen.getByLabelText("Password") as HTMLInputElement;
    expect(pw.type).toBe("password");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(pw.type).toBe("text");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByRole("button", { name: "egg" })).toBeInTheDocument();
    expect(screen.getByText(/confirm directly with the restaurant/i)).toBeInTheDocument();
  });

  it("populates editable Hindi voice transcript without auto-submitting or auto-confirming", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const holder: {
      current: {
        lang: string;
        onresult: ((e: unknown) => void) | null;
        onend: (() => void) | null;
      } | null;
    } = { current: null };

    class FakeSpeechRecognition {
      lang = "en-IN";
      continuous = false;
      interimResults = true;
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      constructor() {
        holder.current = this;
      }
      start() {}
      stop() {
        this.onend?.();
      }
    }

    const w = window as unknown as { SpeechRecognition?: unknown };
    const orig = w.SpeechRecognition;
    w.SpeechRecognition = FakeSpeechRecognition;
    try {
      render(<ChatComposer streaming={false} onSend={onSend} onStop={() => {}} />);
      await user.selectOptions(screen.getByLabelText("Voice input language"), "hi-IN");
      await user.click(screen.getByRole("button", { name: "Start voice input" }));
      expect(holder.current?.lang).toBe("hi-IN");

      act(() => {
        holder.current?.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript: "haan order kar do" } }],
        });
      });
      const input = screen.getByPlaceholderText(/Ask Genie/i) as HTMLTextAreaElement;
      expect(input.value).toBe("haan order kar do");
      // Critical safety rule: voice transcript NEVER auto-submits or auto-confirms!
      expect(onSend).not.toHaveBeenCalled();
    } finally {
      w.SpeechRecognition = orig;
    }
  });
});

describe("Vercel / cold-start resilience tests", () => {
  it("preserves stored JWT on transient 503 cold-start error and clears it on 401", async () => {
    function SessionProbe() {
      const { token, sessionError } = useAuth();
      return (
        <div>
          <span data-testid="tok">{token ?? "NONE"}</span>
          <span data-testid="err">{sessionError ?? "OK"}</span>
        </div>
      );
    }

    window.localStorage.setItem("twiggy_genie_token", "test-jwt-123");
    const me503 = vi
      .spyOn(api, "me")
      .mockRejectedValueOnce(new ApiError(503, "SERVICE_UNAVAILABLE", "Server waking up"));

    const { unmount } = render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>,
    );
    expect(await screen.findByText("Server waking up")).toBeInTheDocument();
    expect(screen.getByTestId("tok")).toHaveTextContent("test-jwt-123");
    expect(window.localStorage.getItem("twiggy_genie_token")).toBe("test-jwt-123");
    unmount();
    me503.mockRestore();

    const me401 = vi
      .spyOn(api, "me")
      .mockRejectedValueOnce(new ApiError(401, "UNAUTHORIZED", "Invalid token"));
    render(
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>,
    );
    expect(await screen.findByTestId("tok")).toHaveTextContent("NONE");
    expect(window.localStorage.getItem("twiggy_genie_token")).toBeNull();
    me401.mockRestore();
  });

  it("maps 503 responses to a friendly waking-up error without auto-retrying mutations", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("", { status: 503, headers: { "content-type": "text/html" } }),
    );
    try {
      await expect(
        api.placeOrder("tok", {
          confirmation_id: "11111111-2222-3333-4444-555555555555",
          idempotency_key: "idem-1",
        }),
      ).rejects.toThrow(/waking up from sleep/i);
      // Critical safety check: NEVER retry non-idempotent order placement automatically!
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
