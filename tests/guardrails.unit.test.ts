import { describe, expect, it } from "vitest";
import { AppError } from "../src/lib/errors.js";
import {
  assertAllergenSafe,
  assertDietAllowed,
  assertValidOrderTransition,
  canTransitionOrder,
  computeCartSnapshotHash,
  normalizeAllergen,
  sanitizeUntrustedText,
} from "../src/lib/guardrails.js";

describe("Guardrails Unit Tests — Diet & Allergen Rules", () => {
  const vegNonJain = { id: "D1", name: "Dosa", vegType: "veg" as const, jainFriendly: false, allergens: [] };
  const vegJain = { id: "D2", name: "Jain Pulao", vegType: "veg" as const, jainFriendly: true, allergens: ["dairy"] };
  const eggDish = { id: "D3", name: "Egg Fried Rice", vegType: "egg" as const, jainFriendly: false, allergens: ["egg", "soy"] };
  const nonVegDish = { id: "D4", name: "Prawn Curry", vegType: "nonveg" as const, jainFriendly: false, allergens: ["shellfish"] };

  it("enforces veg diet strictly", () => {
    expect(() => assertDietAllowed("veg", vegNonJain)).not.toThrow();
    expect(() => assertDietAllowed("veg", vegJain)).not.toThrow();
    expect(() => assertDietAllowed("veg", eggDish)).toThrowError(AppError);
    expect(() => assertDietAllowed("veg", nonVegDish)).toThrowError(AppError);
  });

  it("enforces jain diet strictly", () => {
    expect(() => assertDietAllowed("jain", vegJain)).not.toThrow();
    expect(() => assertDietAllowed("jain", vegNonJain)).toThrowError(AppError);
    expect(() => assertDietAllowed("jain", eggDish)).toThrowError(AppError);
    expect(() => assertDietAllowed("jain", nonVegDish)).toThrowError(AppError);
  });

  it("enforces eggetarian diet strictly", () => {
    expect(() => assertDietAllowed("eggetarian", vegNonJain)).not.toThrow();
    expect(() => assertDietAllowed("eggetarian", eggDish)).not.toThrow();
    expect(() => assertDietAllowed("eggetarian", nonVegDish)).toThrowError(AppError);
  });

  it("allows all valid dishes for nonveg diet", () => {
    for (const d of [vegNonJain, vegJain, eggDish, nonVegDish]) {
      expect(() => assertDietAllowed("nonveg", d)).not.toThrow();
    }
  });

  it("blocks matching allergens case-insensitively and normalizes whitespace", () => {
    expect(normalizeAllergen(" Tree Nut ")).toBe("tree_nut");
    expect(() => assertAllergenSafe(["Shellfish"], nonVegDish)).toThrowError(/shellfish/i);
    expect(() => assertAllergenSafe(["EGG"], eggDish)).toThrowError(/egg/i);
    expect(() => assertAllergenSafe(["peanut"], vegJain)).not.toThrow();
  });

  it("fails closed if allergen metadata is missing", () => {
    expect(() =>
      assertAllergenSafe(["peanut"], { id: "DX", name: "Mystery", allergens: null as unknown as string[] }),
    ).toThrowError(AppError);
  });
});

describe("Guardrails Unit Tests — Exact Order Lifecycle & Hash", () => {
  it("enforces exact forward sequence PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED", () => {
    expect(canTransitionOrder("PLACED", "ACCEPTED")).toBe(true);
    expect(canTransitionOrder("ACCEPTED", "PREPARING")).toBe(true);
    expect(canTransitionOrder("PREPARING", "OUT_FOR_DELIVERY")).toBe(true);
    expect(canTransitionOrder("OUT_FOR_DELIVERY", "DELIVERED")).toBe(true);

    // Skipping or going backward must fail
    expect(canTransitionOrder("PLACED", "PREPARING")).toBe(false);
    expect(canTransitionOrder("PLACED", "DELIVERED")).toBe(false);
    expect(canTransitionOrder("DELIVERED", "PLACED")).toBe(false);
    expect(() => assertValidOrderTransition("ACCEPTED", "PLACED")).toThrowError(AppError);
  });

  it("allows cancellation ONLY in PLACED or ACCEPTED", () => {
    expect(canTransitionOrder("PLACED", "CANCELLED")).toBe(true);
    expect(canTransitionOrder("ACCEPTED", "CANCELLED")).toBe(true);
    expect(canTransitionOrder("PREPARING", "CANCELLED")).toBe(false);
    expect(canTransitionOrder("OUT_FOR_DELIVERY", "CANCELLED")).toBe(false);
    expect(canTransitionOrder("DELIVERED", "CANCELLED")).toBe(false);
    expect(canTransitionOrder("CANCELLED", "CANCELLED")).toBe(false);
  });

  it("computes order-independent SHA-256 cart snapshot hash that detects tampering", () => {
    const a = {
      dish_id: "D0001",
      dish_name: "A",
      quantity: 1,
      unit_price: 100,
      line_total: 100,
      veg_type: "veg" as const,
      jain_friendly: false,
      allergens: [],
      notes: null,
    };
    const b = { ...a, dish_id: "D0002", quantity: 2, line_total: 200 };
    const h1 = computeCartSnapshotHash({
      userId: "u1",
      restaurantId: "R001",
      deliveryAddress: "MG Road",
      items: [a, b],
      quotedTotal: 300,
    });
    const h2 = computeCartSnapshotHash({
      userId: "u1",
      restaurantId: "R001",
      deliveryAddress: "MG Road",
      items: [b, a],
      quotedTotal: 300,
    });
    const hDrift = computeCartSnapshotHash({
      userId: "u1",
      restaurantId: "R001",
      deliveryAddress: "MG Road",
      items: [{ ...a, quantity: 2 }, b],
      quotedTotal: 400,
    });
    expect(h1).toHaveLength(64);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(hDrift);
  });

  it("strips ASCII control chars from untrusted descriptions", () => {
    expect(sanitizeUntrustedText("  Fresh\u0000 food\u0007  ")).toBe("Fresh food");
  });
});
