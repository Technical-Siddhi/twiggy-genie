import { AlertTriangle, Clock, Minus, Plus, ShieldAlert, ShoppingBag, Trash2, X } from "lucide-react";
import type { CartView, DietType } from "../lib/types";

interface CartPanelProps {
  cart: CartView | null;
  userDiet?: DietType;
  userAllergens?: string[];
  groupModeActive?: boolean;
  busy: boolean;
  onUpdateQty: (itemId: string, qty: number) => void;
  onRemoveItem: (itemId: string) => void;
  onClearCart: () => void;
  onResetGroupMode?: () => void;
  onPreviewOrder: () => void;
  onCloseMobile?: () => void;
}

function vegDotColor(vegType: string) {
  if (vegType === "veg") return "border-[#15803D] text-[#15803D]";
  if (vegType === "egg") return "border-amber-600 text-amber-600";
  return "border-[#B91C1C] text-[#B91C1C]";
}

export function CartPanel({
  cart,
  userDiet,
  userAllergens = [],
  groupModeActive = false,
  busy,
  onUpdateQty,
  onRemoveItem,
  onClearCart,
  onResetGroupMode,
  onPreviewOrder,
  onCloseMobile,
}: CartPanelProps) {
  const hasItems = Boolean(cart && cart.items.length > 0 && cart.restaurant);
  const restaurantClosed = Boolean(cart?.restaurant && !cart.restaurant.is_open);

  return (
    <aside
      aria-label="Live shopping cart"
      className="flex h-full flex-col border-l border-[#E7E0D6] bg-white"
    >
      <div className="flex items-center justify-between border-b border-[#F3EDE4] px-4 py-3.5">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-[#E85D04]" />
          <h2 className="text-sm font-semibold text-[#1C1917]">Live Cart</h2>
          {cart && cart.item_count > 0 && (
            <span className="rounded-full bg-[#FFF7ED] px-2 py-0.5 text-[11px] font-semibold text-[#C2410C]">
              {cart.item_count}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {hasItems && (
            <button
              type="button"
              disabled={busy}
              onClick={onClearCart}
              className="rounded-lg px-2 py-1 text-[11px] font-medium text-[#78716C] hover:bg-red-50 hover:text-[#B91C1C] disabled:opacity-50"
            >
              Clear
            </button>
          )}
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close cart panel"
              className="rounded-lg p-1.5 text-[#57534E] hover:bg-[#F3EDE4] lg:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Active guardrails reminder */}
      <div className="border-b border-[#F3EDE4] bg-[#FAF7F2] px-4 py-2 text-[11px] text-[#57534E]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold text-[#1C1917]">Guardrails:</span>
          <span className="rounded-md bg-white px-1.5 py-0.5 font-medium text-[#15803D] ring-1 ring-[#E7E0D6]">
            {userDiet ?? "nonveg"}
          </span>
          {userAllergens.length > 0 ? (
            userAllergens.map((a) => (
              <span
                key={a}
                className="rounded-md bg-red-50 px-1.5 py-0.5 font-medium text-[#B91C1C] ring-1 ring-red-200"
              >
                no {a}
              </span>
            ))
          ) : (
            <span className="text-[#78716C]">no blocked allergens</span>
          )}
        </div>
        {groupModeActive && onResetGroupMode && (
          <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-2 py-1 text-[10px] text-amber-900 ring-1 ring-amber-200">
            <span className="font-medium">Group rules active</span>
            <button
              type="button"
              disabled={busy}
              onClick={onResetGroupMode}
              className="font-semibold text-[#C2410C] underline hover:text-[#9A3412] disabled:opacity-50"
            >
              Reset group
            </button>
          </div>
        )}
      </div>

      {/* Cart body */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        {!hasItems ? (
          <div className="flex h-full flex-col items-center justify-center text-center py-12">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FAF7F2] text-[#A8A29E]">
              <ShoppingBag className="h-6 w-6" />
            </div>
            <p className="text-sm font-medium text-[#44403C]">Your cart is empty</p>
            <p className="mt-1 max-w-[200px] text-xs text-[#78716C]">
              Ask Genie to discover dishes or tap Add on any menu card.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Restaurant info */}
            <div className="rounded-xl border border-[#F3EDE4] bg-[#FAF7F2] p-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-[#1C1917]">
                    {cart!.restaurant!.name}
                  </div>
                  <div className="text-[11px] text-[#78716C]">
                    {cart!.restaurant!.cuisine} • {cart!.restaurant!.city}
                  </div>
                </div>
                <span className="rounded-md bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#57534E] ring-1 ring-[#E7E0D6]">
                  {cart!.restaurant!.id}
                </span>
              </div>
              {typeof cart!.eta_minutes === "number" && (
                <div className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-[#C2410C]">
                  <Clock className="h-3 w-3" />
                  <span>Estimated delivery: ~{cart!.eta_minutes} mins</span>
                </div>
              )}
            </div>

            {/* Warnings */}
            {cart!.warnings.length > 0 && (
              <div className="space-y-1.5">
                {cart!.warnings.map((w, i) => (
                  <div
                    key={i}
                    className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Line items */}
            <div className="space-y-2.5">
              {cart!.items.map((item) => (
                <div
                  key={item.item_id}
                  className="rounded-xl border border-[#E7E0D6] bg-white p-3 transition-colors hover:border-[#D6CFC5]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      <span
                        className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border ${vegDotColor(item.veg_type)}`}
                        title={item.veg_type}
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-current" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#1C1917] leading-snug">
                          {item.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#78716C]">
                          ₹{item.unit_price} each
                          {item.jain_friendly && (
                            <span className="ml-1.5 text-[#15803D] font-medium">• Jain</span>
                          )}
                        </div>
                        {item.allergens.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {item.allergens.map((a) => (
                              <span
                                key={a}
                                className="inline-flex items-center gap-0.5 rounded bg-[#F3EDE4] px-1.5 py-0.5 text-[9px] font-medium text-[#57534E]"
                              >
                                <ShieldAlert className="h-2.5 w-2.5" />
                                {a}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onRemoveItem(item.item_id)}
                      aria-label={`Remove ${item.name}`}
                      className="rounded-lg p-1 text-[#A8A29E] hover:bg-red-50 hover:text-[#B91C1C] disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between">
                    <div className="inline-flex items-center rounded-lg border border-[#E7E0D6] bg-[#FAF7F2]">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onUpdateQty(item.item_id, item.quantity - 1)}
                        aria-label={`Decrease quantity of ${item.name}`}
                        className="px-2 py-1 text-[#44403C] hover:bg-[#F3EDE4] disabled:opacity-40"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="min-w-[26px] text-center font-mono text-xs font-semibold text-[#1C1917]">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onUpdateQty(item.item_id, item.quantity + 1)}
                        aria-label={`Increase quantity of ${item.name}`}
                        className="px-2 py-1 text-[#44403C] hover:bg-[#F3EDE4] disabled:opacity-40"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                    <span className="font-mono text-xs font-semibold text-[#1C1917]">
                      ₹{item.line_total.toLocaleString("en-IN")}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Totals & CTA */}
      {hasItems && (
        <div className="border-t border-[#E7E0D6] bg-[#FAF7F2] p-4 space-y-3">
          <div className="space-y-1 text-xs">
            <div className="flex justify-between text-[#57534E]">
              <span>Subtotal</span>
              <span className="font-mono">₹{cart!.subtotal.toLocaleString("en-IN")}</span>
            </div>
            <div className="flex justify-between text-sm font-bold text-[#1C1917] pt-1 border-t border-[#E7E0D6]">
              <span>Total</span>
              <span className="font-mono">₹{cart!.total.toLocaleString("en-IN")}</span>
            </div>
            {cart!.total > 2000 && (
              <div className="mt-1.5 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[10px] text-amber-900">
                Exceeds ₹2,000 — two separate explicit confirmations will be required.
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={busy || restaurantClosed}
            onClick={onPreviewOrder}
            className="w-full rounded-xl bg-[#E85D04] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[#C2410C] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {restaurantClosed ? "Restaurant closed" : "Preview order to confirm"}
          </button>
        </div>
      )}
    </aside>
  );
}
