import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AuthScreen } from "../components/AuthScreen";
import { CartPanel } from "../components/CartPanel";
import { ChatComposer } from "../components/ChatComposer";
import { PreviewCard } from "../components/PreviewCard";
import { ToolTracePanel } from "../components/ToolTracePanel";
import { AuthProvider } from "../context/AuthContext";
import type { CartView } from "../lib/types";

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

    render(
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
