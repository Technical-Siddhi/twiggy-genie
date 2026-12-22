import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type BuiltApp } from "../src/app.js";

const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("Milestone 4 — Twiggy Commerce API (Live PostgreSQL)", () => {
  let built: BuiltApp;
  const createdUserIds: string[] = [];
  const createdOrderIds: string[] = [];

  // Verified dataset fixtures looked up dynamically at beforeAll (zero mutation of catalog!)
  let closedDishId = "";
  let vegSafeDishId = "";
  let vegSafeRestId = "";
  let otherRestVegSafeDishId = "";
  let peanutDishId = "";
  let nonVegDishId = "";
  let eggDishId = "";
  let nonJainVegDishId = "";
  let highValueDishId = "";

  async function trackTokenUser(token: string) {
    const me = await built.app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${token}` },
    });
    const body = me.json();
    if (body?.id) createdUserIds.push(body.id);
    return body;
  }

  async function createEvalUser(profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens?: string[];
    city?: string;
    budget?: number;
  }): Promise<string> {
    const res = await built.app.inject({
      method: "POST",
      url: "/api/eval/token",
      payload: {
        diet: profile.diet,
        allergens: profile.allergens ?? [],
        city: profile.city ?? "Bengaluru",
        budget: profile.budget ?? 500,
      },
    });
    expect(res.statusCode).toBe(201);
    const { token } = res.json();
    expect(typeof token).toBe("string");
    await trackTokenUser(token);
    return token;
  }

  beforeAll(async () => {
    built = await buildApp({
      config: {
        nodeEnv: "test",
        orderSimulatorEnabled: false, // Drive simulator deterministically in tests
        rateLimitMax: 1000,
      },
    });
    await built.app.ready();

    // Look up verified real dishes from seeded database (read-only)
    const closedDish = await built.prisma.dish.findFirstOrThrow({
      where: { restaurant: { isOpen: false }, vegType: "veg" },
    });
    closedDishId = closedDish.id;

    const vegSafe = await built.prisma.dish.findFirstOrThrow({
      where: {
        restaurant: { isOpen: true, city: "Bengaluru" },
        vegType: "veg",
        jainFriendly: true,
        allergens: { equals: [] },
        price: { lte: 350 },
      },
    });
    vegSafeDishId = vegSafe.id;
    vegSafeRestId = vegSafe.restaurantId;

    const otherRest = await built.prisma.dish.findFirstOrThrow({
      where: {
        restaurant: { isOpen: true, id: { not: vegSafeRestId } },
        vegType: "veg",
        allergens: { equals: [] },
      },
    });
    otherRestVegSafeDishId = otherRest.id;

    const peanutDish = await built.prisma.dish.findFirstOrThrow({
      where: { restaurant: { isOpen: true }, vegType: "veg", allergens: { has: "peanut" } },
    });
    peanutDishId = peanutDish.id;

    const nonVegDish = await built.prisma.dish.findFirstOrThrow({
      where: { restaurant: { isOpen: true }, vegType: "nonveg" },
    });
    nonVegDishId = nonVegDish.id;

    const eggDish = await built.prisma.dish.findFirstOrThrow({
      where: { restaurant: { isOpen: true }, vegType: "egg" },
    });
    eggDishId = eggDish.id;

    const nonJainVeg = await built.prisma.dish.findFirstOrThrow({
      where: { restaurant: { isOpen: true }, vegType: "veg", jainFriendly: false },
    });
    nonJainVegDishId = nonJainVeg.id;

    const pricey = await built.prisma.dish.findFirstOrThrow({
      where: {
        restaurant: { isOpen: true },
        vegType: "veg",
        allergens: { equals: [] },
        price: { gte: 250 },
      },
      orderBy: { price: "desc" },
    });
    highValueDishId = pricey.id;
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await built.prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (createdUserIds.length > 0) {
      // Remove any orders created by our test users before deleting users (Restrict FK)
      await built.prisma.order.deleteMany({ where: { userId: { in: createdUserIds } } });
      await built.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await built.app.close();
  });

  it("health & readiness endpoints respond cleanly", async () => {
    const h = await built.app.inject({ method: "GET", url: "/health" });
    expect(h.statusCode).toBe(200);
    expect(h.json().status).toBe("ok");

    const r = await built.app.inject({ method: "GET", url: "/health/ready" });
    expect(r.statusCode).toBe(200);
    expect(r.json().database).toBe("connected");
  });

  it("handles signup, duplicate rejection, login, invalid login, profile update, and hides password_hash", async () => {
    const email = `api-auth-${Date.now()}@example.test`;
    const reg = await built.app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email,
        password: "StrongPassword123!",
        full_name: "Test Diner",
        city: "Bengaluru",
        address: "Indiranagar, Bengaluru",
        diet: "veg",
        allergens: ["Peanut"],
        default_budget: 450,
      },
    });
    expect(reg.statusCode).toBe(201);
    const regBody = reg.json();
    createdUserIds.push(regBody.user.id);
    expect(regBody.user.password_hash).toBeUndefined();
    expect(regBody.user.passwordHash).toBeUndefined();
    expect(regBody.user.profile.allergens).toEqual(["peanut"]);

    const dup = await built.app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email, password: "StrongPassword123!", full_name: "Dup", city: "Bengaluru" },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe("EMAIL_ALREADY_EXISTS");

    const badLogin = await built.app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password: "WrongPassword!" },
    });
    expect(badLogin.statusCode).toBe(401);

    const login = await built.app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password: "StrongPassword123!" },
    });
    expect(login.statusCode).toBe(200);
    const token = login.json().token;

    const patch = await built.app.inject({
      method: "PATCH",
      url: "/api/profile",
      headers: { authorization: `Bearer ${token}` },
      payload: { default_budget: 700, city: "Mumbai" },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().default_budget).toBe(700);
    expect(patch.json().city).toBe("Mumbai");
  });

  it("rejects missing and tampered Bearer JWT tokens", async () => {
    const missing = await built.app.inject({ method: "GET", url: "/api/cart" });
    expect(missing.statusCode).toBe(401);

    const bad = await built.app.inject({
      method: "GET",
      url: "/api/cart",
      headers: { authorization: "Bearer not.a.valid.jwt" },
    });
    expect(bad.statusCode).toBe(401);
  });

  it("supports exact POST /api/eval/token contract and catalog filters with ETA & original IDs", async () => {
    const token = await createEvalUser({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });

    const list = await built.app.inject({
      method: "GET",
      url: "/api/restaurants?city=Bengaluru&is_open=true&veg=true&min_rating=3.5&sort=eta",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(list.statusCode).toBe(200);
    const listBody = list.json();
    expect(listBody.total).toBeGreaterThan(0);
    expect(listBody.currency).toBe("INR");
    expect(listBody.restaurants[0].eta_minutes).toBeGreaterThan(
      listBody.restaurants[0].min_prep_minutes,
    );
    expect(listBody.restaurants[0].untrusted_description_warning).toBeTruthy();

    // Preserves exact IDs R001 & D0001
    const menu = await built.app.inject({
      method: "GET",
      url: "/api/restaurants/R001/menu",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(menu.statusCode).toBe(200);
    const menuBody = menu.json();
    expect(menuBody.restaurant.id).toBe("R001");
    expect(menuBody.total_dishes).toBe(25);
    expect(menuBody.dishes.some((d: { id: string }) => d.id === "D0001")).toBe(true);
  });

  it("enforces hard backend guardrails: closed restaurant, allergen, diet, single-restaurant cart", async () => {
    const vegToken = await createEvalUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const jainToken = await createEvalUser({ diet: "jain", allergens: [], city: "Bengaluru" });
    const eggToken = await createEvalUser({ diet: "eggetarian", allergens: [], city: "Bengaluru" });

    // Closed restaurant rejected
    const closedRes = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${vegToken}` },
      payload: { dish_id: closedDishId, quantity: 1 },
    });
    expect(closedRes.statusCode).toBe(409);
    expect(closedRes.json().error.code).toBe("RESTAURANT_CLOSED");

    // Allergen rejected
    const peanutRes = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${vegToken}` },
      payload: { dish_id: peanutDishId, quantity: 1 },
    });
    expect(peanutRes.statusCode).toBe(422);
    expect(peanutRes.json().error.code).toBe("ALLERGEN_VIOLATION");

    // Diet violation: veg -> nonveg
    const vegNonVegRes = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${vegToken}` },
      payload: { dish_id: nonVegDishId, quantity: 1 },
    });
    expect(vegNonVegRes.statusCode).toBe(422);
    expect(vegNonVegRes.json().error.code).toBe("DIET_VIOLATION");

    // Diet violation: jain -> non-jain veg
    const jainRes = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${jainToken}` },
      payload: { dish_id: nonJainVegDishId, quantity: 1 },
    });
    expect(jainRes.statusCode).toBe(422);
    expect(jainRes.json().error.code).toBe("DIET_VIOLATION");

    // Eggetarian allowed egg dish, blocked nonveg
    const eggOk = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${eggToken}` },
      payload: { dish_id: eggDishId, quantity: 1 },
    });
    expect(eggOk.statusCode).toBe(201);
    const eggBlock = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${eggToken}` },
      payload: { dish_id: nonVegDishId, quantity: 1 },
    });
    expect(eggBlock.statusCode).toBe(422);
    expect(eggBlock.json().error.code).toBe("DIET_VIOLATION");

    // Single-restaurant cart mismatch
    const addOk = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${vegToken}` },
      payload: { dish_id: vegSafeDishId, quantity: 1 },
    });
    expect(addOk.statusCode).toBe(201);

    const mismatch = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${vegToken}` },
      payload: { dish_id: otherRestVegSafeDishId, quantity: 1 },
    });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().error.code).toBe("RESTAURANT_MISMATCH");

    // Update qty ("make it two")
    const itemId = addOk.json().items[0].item_id;
    const upd = await built.app.inject({
      method: "PATCH",
      url: `/api/cart/items/${itemId}`,
      headers: { authorization: `Bearer ${vegToken}` },
      payload: { quantity: 2 },
    });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().items[0].quantity).toBe(2);
    expect(upd.json().total).toBe(upd.json().subtotal);
  });

  it("enforces preview -> confirmation -> drift -> expiry -> replay -> concurrency -> idempotency -> cross-user isolation", async () => {
    const tokenA = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    const tokenB = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });

    // Empty cart preview blocked
    const emptyPrev = await built.app.inject({
      method: "POST",
      url: "/api/orders/preview",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {},
    });
    expect(emptyPrev.statusCode).toBe(409);
    expect(emptyPrev.json().error.code).toBe("CART_EMPTY");

    // Add item and preview
    const cartAdd = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { dish_id: vegSafeDishId, quantity: 1 },
    });
    const itemId = cartAdd.json().items[0].item_id;

    const p1 = await built.app.inject({
      method: "POST",
      url: "/api/orders/preview",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { delivery_address: "MG Road, Bengaluru" },
    });
    expect(p1.statusCode).toBe(201);
    const conf1 = p1.json().confirmation_id;

    // Cross-user cannot place User A's confirmation
    const crossPlace = await built.app.inject({
      method: "POST",
      url: "/api/orders",
      headers: { authorization: `Bearer ${tokenB}` },
      payload: { confirmation_id: conf1, idempotency_key: "cross-1" },
    });
    expect(crossPlace.statusCode).toBe(404);

    // Modifying cart invalidates confirmation
    await built.app.inject({
      method: "PATCH",
      url: `/api/cart/items/${itemId}`,
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { quantity: 2 },
    });
    const afterDrift = await built.app.inject({
      method: "POST",
      url: "/api/orders",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { confirmation_id: conf1, idempotency_key: "drift-1" },
    });
    expect(afterDrift.statusCode).toBe(409);

    // Expired confirmation rejected with 410
    const pExp = await built.app.inject({
      method: "POST",
      url: "/api/orders/preview",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {},
    });
    const expConfId = pExp.json().confirmation_id;
    await built.prisma.orderConfirmation.update({
      where: { id: expConfId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expPlace = await built.app.inject({
      method: "POST",
      url: "/api/orders",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { confirmation_id: expConfId, idempotency_key: "exp-1" },
    });
    expect(expPlace.statusCode).toBe(410);
    expect(expPlace.json().error.code).toBe("CONFIRMATION_EXPIRED");

    // Concurrent race placement: exactly 1 succeeds, 1 rejected
    const pLive = await built.app.inject({
      method: "POST",
      url: "/api/orders/preview",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {},
    });
    const liveConfId = pLive.json().confirmation_id;
    const [r1, r2] = await Promise.all([
      built.app.inject({
        method: "POST",
        url: "/api/orders",
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { confirmation_id: liveConfId, idempotency_key: "race-key-1" },
      }),
      built.app.inject({
        method: "POST",
        url: "/api/orders",
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { confirmation_id: liveConfId, idempotency_key: "race-key-2" },
      }),
    ]);
    const codes = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
    expect(codes).toEqual([201, 409]);
    const winner = r1.statusCode === 201 ? r1 : r2;
    const winnerKey = r1.statusCode === 201 ? "race-key-1" : "race-key-2";
    const orderId = winner.json().order_id;
    createdOrderIds.push(orderId);
    expect(winner.json().status).toBe("PLACED");

    // Idempotent replay with winning key returns SAME order (200)
    const replay = await built.app.inject({
      method: "POST",
      url: "/api/orders",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { confirmation_id: liveConfId, idempotency_key: winnerKey },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().order_id).toBe(orderId);
    expect(replay.json().idempotent_replay).toBe(true);

    // Cross-user cannot track or cancel User A's order
    const crossTrack = await built.app.inject({
      method: "GET",
      url: `/api/orders/${orderId}/track`,
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(crossTrack.statusCode).toBe(404);
    const crossCancel = await built.app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/cancel`,
      headers: { authorization: `Bearer ${tokenB}` },
      payload: {},
    });
    expect(crossCancel.statusCode).toBe(404);
  });

  it("requires second explicit confirmation when order total exceeds ₹2,000", async () => {
    const token = await createEvalUser({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${token}` },
      payload: { dish_id: highValueDishId, quantity: 10 },
    });

    const prev = await built.app.inject({
      method: "POST",
      url: "/api/orders/preview",
      headers: { authorization: `Bearer ${token}` },
      payload: { delivery_address: "MG Road, Bengaluru" },
    });
    expect(prev.statusCode).toBe(201);
    const prevBody = prev.json();
    expect(prevBody.total).toBeGreaterThan(2000);
    expect(prevBody.requires_high_value_reconfirmation).toBe(true);

    // First attempt without reconfirm must be BLOCKED
    const blocked = await built.app.inject({
      method: "POST",
      url: "/api/orders",
      headers: { authorization: `Bearer ${token}` },
      payload: { confirmation_id: prevBody.confirmation_id, idempotency_key: "hv-1" },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.code).toBe("HIGH_VALUE_RECONFIRM_REQUIRED");

    // Second explicit confirmation unlocks placement
    const reconf = await built.app.inject({
      method: "POST",
      url: `/api/orders/confirmations/${prevBody.confirmation_id}/reconfirm`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(reconf.statusCode).toBe(200);
    expect(reconf.json().ready_to_place).toBe(true);

    const placed = await built.app.inject({
      method: "POST",
      url: "/api/orders",
      headers: { authorization: `Bearer ${token}` },
      payload: { confirmation_id: prevBody.confirmation_id, idempotency_key: "hv-1" },
    });
    expect(placed.statusCode).toBe(201);
    createdOrderIds.push(placed.json().order_id);
  });

  it("drives exact simulator lifecycle and enforces PLACED/ACCEPTED-only cancellation", async () => {
    const token = await createEvalUser({ diet: "veg", allergens: [], city: "Bengaluru" });

    // Order #1: cancel from ACCEPTED (allowed), verify simulator stops
    await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${token}` },
      payload: { dish_id: vegSafeDishId, quantity: 1 },
    });
    const p1 = (
      await built.app.inject({
        method: "POST",
        url: "/api/orders/preview",
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      })
    ).json();
    const o1 = (
      await built.app.inject({
        method: "POST",
        url: "/api/orders",
        headers: { authorization: `Bearer ${token}` },
        payload: { confirmation_id: p1.confirmation_id, idempotency_key: "sim-1" },
      })
    ).json();
    createdOrderIds.push(o1.order_id);

    const step1 = await built.simulator.advanceOrderOnce(o1.order_id);
    expect(step1?.to_status).toBe("ACCEPTED");
    const cancelOk = await built.app.inject({
      method: "POST",
      url: `/api/orders/${o1.order_id}/cancel`,
      headers: { authorization: `Bearer ${token}` },
      payload: { reason: "Changed mind" },
    });
    expect(cancelOk.statusCode).toBe(200);
    expect(cancelOk.json().status).toBe("CANCELLED");
    expect(cancelOk.json().previous_status).toBe("ACCEPTED");
    expect(await built.simulator.advanceOrderOnce(o1.order_id)).toBeNull();

    // Order #2: full forward lifecycle PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
    await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${token}` },
      payload: { dish_id: vegSafeDishId, quantity: 1 },
    });
    const p2 = (
      await built.app.inject({
        method: "POST",
        url: "/api/orders/preview",
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      })
    ).json();
    const o2 = (
      await built.app.inject({
        method: "POST",
        url: "/api/orders",
        headers: { authorization: `Bearer ${token}` },
        payload: { confirmation_id: p2.confirmation_id, idempotency_key: "sim-2" },
      })
    ).json();
    createdOrderIds.push(o2.order_id);

    const seen: string[] = [];
    const listener = (ev: { order_id: string; to_status: string }) => {
      if (ev.order_id === o2.order_id) seen.push(ev.to_status);
    };
    built.simulator.on("order_event", listener);

    expect((await built.simulator.advanceOrderOnce(o2.order_id))?.to_status).toBe("ACCEPTED");
    expect((await built.simulator.advanceOrderOnce(o2.order_id))?.to_status).toBe("PREPARING");

    // Cancel MUST be blocked once PREPARING starts
    const cancelPrep = await built.app.inject({
      method: "POST",
      url: `/api/orders/${o2.order_id}/cancel`,
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(cancelPrep.statusCode).toBe(409);
    expect(cancelPrep.json().error.code).toBe("INVALID_ORDER_TRANSITION");

    expect((await built.simulator.advanceOrderOnce(o2.order_id))?.to_status).toBe("OUT_FOR_DELIVERY");
    expect((await built.simulator.advanceOrderOnce(o2.order_id))?.to_status).toBe("DELIVERED");
    expect(await built.simulator.advanceOrderOnce(o2.order_id)).toBeNull();
    built.simulator.off("order_event", listener);

    expect(seen).toEqual(["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);

    const track = await built.app.inject({
      method: "GET",
      url: `/api/orders/${o2.order_id}/track`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(track.statusCode).toBe(200);
    expect(track.json().events.map((e: { to_status: string }) => e.to_status)).toEqual([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);
  });
});
