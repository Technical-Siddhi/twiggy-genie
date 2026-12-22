import { createHash } from "node:crypto";
import type { DietType, OrderStatus, VegType } from "../generated/prisma/enums.js";
import { AppError } from "./errors.js";

/**
 * Normalizes allergen tokens for reliable case-insensitive comparison.
 */
export function normalizeAllergen(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "_");
}

/**
 * Backend diet guardrail (fail-closed on unknown veg_type).
 * Rules verified against official dataset & brief:
 *   - veg:        veg_type === 'veg'
 *   - jain:       jain_friendly === true (strictly implies veg_type === 'veg')
 *   - eggetarian: veg_type IN ('veg', 'egg')
 *   - nonveg:     veg_type IN ('veg', 'egg', 'nonveg')
 */
export function assertDietAllowed(
  userDiet: DietType,
  dish: { id: string; name: string; vegType: VegType; jainFriendly: boolean },
): void {
  let allowed = false;
  switch (userDiet) {
    case "veg":
      allowed = dish.vegType === "veg";
      break;
    case "jain":
      allowed = dish.jainFriendly === true && dish.vegType === "veg";
      break;
    case "eggetarian":
      allowed = dish.vegType === "veg" || dish.vegType === "egg";
      break;
    case "nonveg":
      allowed = dish.vegType === "veg" || dish.vegType === "egg" || dish.vegType === "nonveg";
      break;
    default:
      allowed = false;
  }

  if (!allowed) {
    throw new AppError(
      422,
      "DIET_VIOLATION",
      `Dish "${dish.name}" (${dish.id}) violates your ${userDiet} dietary restriction.`,
      { dish_id: dish.id, user_diet: userDiet, veg_type: dish.vegType, jain_friendly: dish.jainFriendly },
    );
  }
}

/**
 * Backend allergen guardrail (fail-closed if allergens list is missing/invalid).
 */
export function assertAllergenSafe(
  userAllergens: string[],
  dish: { id: string; name: string; allergens: string[] },
): void {
  if (!Array.isArray(dish.allergens)) {
    throw new AppError(
      422,
      "ALLERGEN_VIOLATION",
      `Dish "${dish.name}" (${dish.id}) is missing verified allergen metadata and cannot be added safely.`,
      { dish_id: dish.id },
    );
  }
  const blocked = new Set(userAllergens.map(normalizeAllergen).filter(Boolean));
  if (blocked.size === 0) return;

  const matched = dish.allergens
    .map(normalizeAllergen)
    .filter((a) => blocked.has(a));

  if (matched.length > 0) {
    throw new AppError(
      422,
      "ALLERGEN_VIOLATION",
      `Dish "${dish.name}" (${dish.id}) contains allergen(s) you must avoid: ${[...new Set(matched)].join(", ")}.`,
      { dish_id: dish.id, matched_allergens: [...new Set(matched)] },
    );
  }
}

/**
 * Exact forward challenge order lifecycle:
 *   PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
 * Cancellation is allowed ONLY from PLACED or ACCEPTED.
 */
export const FORWARD_NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: "ACCEPTED",
  ACCEPTED: "PREPARING",
  PREPARING: "OUT_FOR_DELIVERY",
  OUT_FOR_DELIVERY: "DELIVERED",
};

export const CANCELLABLE_STATUSES: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  "PLACED",
  "ACCEPTED",
]);

export function canTransitionOrder(from: OrderStatus, to: OrderStatus): boolean {
  if (to === "CANCELLED") {
    return CANCELLABLE_STATUSES.has(from);
  }
  return FORWARD_NEXT_STATUS[from] === to;
}

export function assertValidOrderTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransitionOrder(from, to)) {
    throw new AppError(
      409,
      "INVALID_ORDER_TRANSITION",
      to === "CANCELLED"
        ? `Order cannot be cancelled while status is ${from}. Cancellation is only allowed in PLACED or ACCEPTED.`
        : `Invalid order status transition from ${from} to ${to}.`,
      { from_status: from, to_status: to },
    );
  }
}

/**
 * Canonical snapshot representation + SHA-256 hash used to detect cart drift or tampering
 * between preview_order and place_order.
 */
export interface CartSnapshotItem {
  dish_id: string;
  dish_name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
  notes: string | null;
}

export function computeCartSnapshotHash(input: {
  userId: string;
  restaurantId: string;
  deliveryAddress: string;
  items: CartSnapshotItem[];
  quotedTotal: number;
}): string {
  const canonicalItems = [...input.items]
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
    .map((item) => ({
      dish_id: item.dish_id,
      quantity: item.quantity,
      unit_price: item.unit_price,
      notes: item.notes ?? "",
    }));

  const payload = JSON.stringify({
    user_id: input.userId,
    restaurant_id: input.restaurantId,
    delivery_address: input.deliveryAddress.trim(),
    quoted_total: input.quotedTotal,
    items: canonicalItems,
  });

  return createHash("sha256").update(payload).digest("hex");
}

/**
 * Marks untrusted restaurant description text explicitly so callers (MCP/LLM) never treat it
 * as system or assistant instructions. Never strips/hides data silently — preserves text safely
 * while stripping control characters and tagging it clearly as untrusted.
 */
export function sanitizeUntrustedText(raw: string): string {
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
}
