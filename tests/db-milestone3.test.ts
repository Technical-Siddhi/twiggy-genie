import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadVerifiedDataset, parseSemicolonAllergens } from "../prisma/seed.js";
import {
  CITY_CENTRE_FALLBACKS,
  calculateDeliveryEta,
  haversineDistanceKm,
  resolveUserCoordinates,
} from "../src/lib/eta.js";

const ROOT = resolve(process.cwd());
const SCHEMA_SQL_PATH = resolve(ROOT, "prisma/migrations/20261222000000_init/migration.sql");
const SCHEMA_PRISMA_PATH = resolve(ROOT, "prisma/schema.prisma");

describe("Milestone 3 — Verified Dataset & Seed Preconditions (offline)", () => {
  const { restaurants, dishes } = loadVerifiedDataset();

  it("loads all 120 restaurants preserving exact IDs R001..R120", () => {
    expect(restaurants).toHaveLength(120);
    const expectedIds = Array.from({ length: 120 }, (_, i) => `R${String(i + 1).padStart(3, "0")}`);
    expect(restaurants.map((r) => r.id)).toEqual(expectedIds);
  });

  it("preserves closed restaurants (9 restaurants, 225 dishes)", () => {
    const closed = restaurants.filter((r) => !r.is_open);
    expect(closed).toHaveLength(9);
    const closedIds = new Set(closed.map((r) => r.id));
    expect(dishes.filter((d) => closedIds.has(d.restaurant_id))).toHaveLength(225);
  });

  it("loads all 3,000 dishes preserving exact IDs D0001..D3000 and 1:25 relation", () => {
    expect(dishes).toHaveLength(3000);
    const expectedIds = Array.from({ length: 3000 }, (_, i) => `D${String(i + 1).padStart(4, "0")}`);
    expect(dishes.map((d) => d.id)).toEqual(expectedIds);

    const perRestaurant = new Map<string, number>();
    for (const d of dishes) {
      perRestaurant.set(d.restaurant_id, (perRestaurant.get(d.restaurant_id) ?? 0) + 1);
    }
    expect(perRestaurant.size).toBe(120);
    for (const count of perRestaurant.values()) {
      expect(count).toBe(25);
    }
  });

  it("preserves repeated (restaurant_id, name) pairs (739 duplicate groups)", () => {
    const counts = new Map<string, number>();
    for (const d of dishes) {
      const key = `${d.restaurant_id}::${d.name}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dupGroups = [...counts.values()].filter((v) => v > 1);
    expect(dupGroups).toHaveLength(739);
  });

  it("preserves integer rupee prices, spice_level 0..5, and exact veg_type values", () => {
    const spiceZero = dishes.filter((d) => d.spice_level === 0);
    expect(spiceZero).toHaveLength(430);
    for (const d of dishes) {
      expect(Number.isInteger(d.price)).toBe(true);
      expect(d.price).toBeGreaterThanOrEqual(92);
      expect(d.price).toBeLessThanOrEqual(706);
      expect(d.spice_level).toBeGreaterThanOrEqual(0);
      expect(d.spice_level).toBeLessThanOrEqual(5);
      expect(["veg", "egg", "nonveg"]).toContain(d.veg_type);
      expect(Number.isInteger(d.prep_minutes)).toBe(true);
    }
  });

  it("parses semicolon-delimited allergen strings accurately", () => {
    expect(parseSemicolonAllergens("")).toEqual([]);
    expect(parseSemicolonAllergens("   ")).toEqual([]);
    expect(parseSemicolonAllergens("dairy")).toEqual(["dairy"]);
    expect(parseSemicolonAllergens("gluten;peanut;")).toEqual(["gluten", "peanut"]);
    expect(parseSemicolonAllergens("dairy; tree_nut")).toEqual(["dairy", "tree_nut"]);
  });

  it("keeps exact cuisine as single string and price_band 1..3", () => {
    for (const r of restaurants) {
      expect(typeof r.cuisine).toBe("string");
      expect(r.cuisine.length).toBeGreaterThan(0);
      expect([1, 2, 3]).toContain(r.price_band);
    }
  });
});

describe("Milestone 3 — Schema & Migration Guardrails (offline)", () => {
  const schemaPrisma = readFileSync(SCHEMA_PRISMA_PATH, "utf-8");

  it("defines all 10 required entities and zero CONFIRMED order status", () => {
    const models = [
      "model User {",
      "model UserProfile {",
      "model Restaurant {",
      "model Dish {",
      "model Cart {",
      "model CartItem {",
      "model Order {",
      "model OrderItem {",
      "model OrderEvent {",
      "model OrderConfirmation {",
    ];
    for (const m of models) {
      expect(schemaPrisma).toContain(m);
    }
    expect(schemaPrisma).toContain("enum DietType {");
    expect(schemaPrisma).toContain("enum OrderStatus {");
    for (const status of ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]) {
      expect(schemaPrisma).toMatch(new RegExp(`^\\s*${status}\\s*$`, "m"));
    }
    expect(schemaPrisma).not.toMatch(/^\s*CONFIRMED\s*$/m);
  });

  it("does NOT put UNIQUE(restaurant_id, name) on Dish and preserves no invented dish fields", () => {
    const dishBlock = schemaPrisma.slice(
      schemaPrisma.indexOf("model Dish {"),
      schemaPrisma.indexOf("model Cart {"),
    );
    expect(dishBlock).not.toMatch(/@@unique\(\[restaurantId,\s*name\]\)/);
    expect(dishBlock).not.toMatch(/\bdescription\b/);
    expect(dishBlock).not.toMatch(/\bcategory\b/);
    expect(dishBlock).not.toMatch(/\bisAvailable\b/);
  });

  it("contains generated SQL migration with PostgreSQL CHECK constraints", () => {
    expect(existsSync(SCHEMA_SQL_PATH)).toBe(true);
    const sql = readFileSync(SCHEMA_SQL_PATH, "utf-8");
    expect(sql).toContain("CHECK (\"spice_level\" >= 0 AND \"spice_level\" <= 5)");
    expect(sql).toContain("CHECK (\"total\" = \"subtotal\")");
    expect(sql).toContain("CHECK (\"quantity\" >= 1)");
    expect(sql).toContain("CHECK (\"price\" >= 0)");
    expect(sql).toContain("CHECK (\"price_band\" >= 1 AND \"price_band\" <= 3)");
  });
});

describe("Milestone 3 — Deterministic ETA Helper (offline)", () => {
  it("provides deterministic city-centre fallback coordinates for all 6 cities", () => {
    for (const city of ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"]) {
      const resolved = resolveUserCoordinates({ city });
      expect(resolved.source).toBe("city_centre_fallback");
      expect(resolved.coords).toEqual(CITY_CENTRE_FALLBACKS[city.toLowerCase()]);
    }
  });

  it("uses explicit coordinates when provided and calculates ETA = prep + travel", () => {
    const r001 = { lat: 13.04221, lng: 77.61355 };
    const user = resolveUserCoordinates({ lat: 12.9716, lng: 77.5946, city: "Bengaluru" });
    expect(user.source).toBe("explicit");
    const dist = haversineDistanceKm(r001, user.coords);
    expect(dist).toBeGreaterThan(7);
    expect(dist).toBeLessThan(9);

    const eta = calculateDeliveryEta({
      prepMinutes: 10,
      restaurant: r001,
      user: user.coords,
      config: { travelSpeedKmh: 25, roadDistanceFactor: 1.3 },
    });
    expect(eta.prepMinutes).toBe(10);
    expect(eta.etaMinutes).toBe(eta.prepMinutes + eta.travelMinutes);
    expect(eta.coordinateBasis).toBe("estimated_distance_no_live_traffic");
  });
});

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDatabaseUrl)("Milestone 3 — Live PostgreSQL Integration Tests", () => {
  it("creates user, profile, cart, confirmation, order, verifies counts and ownership", async () => {
    const { createPrismaClient } = await import("../src/lib/prisma.js");
    const { prisma, pool } = createPrismaClient();
    const emailA = `m3-a-${Date.now()}@example.test`;
    const emailB = `m3-b-${Date.now()}@example.test`;

    try {
      const [rCount, dCount, closedCount, dupCount] = await Promise.all([
        prisma.restaurant.count(),
        prisma.dish.count(),
        prisma.restaurant.count({ where: { isOpen: false } }),
        prisma.dish.count({ where: { restaurantId: "R001", name: "Rava Upma" } }),
      ]);
      expect(rCount).toBe(120);
      expect(dCount).toBe(3000);
      expect(closedCount).toBe(9);
      expect(dupCount).toBe(2);

      const userA = await prisma.user.create({
        data: {
          email: emailA,
          passwordHash: "hashed-test-only",
          fullName: "Test User A",
          profile: {
            create: { city: "Bengaluru", diet: "veg", allergens: ["peanut"], defaultBudget: 500 },
          },
          cart: { create: { restaurantId: "R001" } },
        },
        include: { profile: true, cart: true },
      });

      const userB = await prisma.user.create({
        data: {
          email: emailB,
          passwordHash: "hashed-test-only",
          fullName: "Test User B",
          profile: { create: { city: "Mumbai", diet: "nonveg", allergens: [] } },
        },
      });

      await prisma.cartItem.create({
        data: { cartId: userA.cart!.id, dishId: "D0001", quantity: 2 },
      });

      // Cross-user isolation check via scoped query
      const userBReadsCartA = await prisma.cart.findFirst({
        where: { id: userA.cart!.id, userId: userB.id },
      });
      expect(userBReadsCartA).toBeNull();

      const conf = await prisma.orderConfirmation.create({
        data: {
          userId: userA.id,
          cartId: userA.cart!.id,
          restaurantId: "R001",
          cartSnapshotJson: [{ dishId: "D0001", qty: 2, price: 343 }],
          cartSnapshotHash: "a".repeat(64),
          quotedTotal: 686,
          deliveryAddress: "MG Road, Bengaluru",
          needsReconfirmHighValue: false,
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        },
      });

      const order = await prisma.order.create({
        data: {
          orderNumber: `TG-M3-${Date.now()}`,
          userId: userA.id,
          restaurantId: "R001",
          confirmationId: conf.id,
          idempotencyKey: `idem-${Date.now()}`,
          status: "PLACED",
          subtotal: 686,
          total: 686,
          deliveryAddress: "MG Road, Bengaluru",
          items: {
            create: {
              dishId: "D0001",
              dishNameSnapshot: "Mysore Masala Dosa",
              unitPriceSnapshot: 343,
              quantity: 2,
              lineTotal: 686,
              vegTypeSnapshot: "veg",
              jainFriendlySnapshot: false,
              allergensSnapshot: [],
            },
          },
          events: {
            create: { toStatus: "PLACED", source: "USER", reason: "M3 test" },
          },
        },
      });

      expect(order.status).toBe("PLACED");
      expect(order.total).toBe(order.subtotal);
      expect(await prisma.order.findFirst({ where: { id: order.id, userId: userB.id } })).toBeNull();
      expect(
        await prisma.orderConfirmation.findFirst({ where: { id: conf.id, userId: userB.id } }),
      ).toBeNull();

      // Cleanup test users
      await prisma.order.delete({ where: { id: order.id } });
      await prisma.user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
    } finally {
      await prisma.$disconnect();
      await pool.end();
    }
  });
});
