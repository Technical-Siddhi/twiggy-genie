import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type BuiltApp } from "../src/app.js";
import { classifyConfirmationReply } from "../src/modules/agent/confirmation.js";
import {
  GeminiProvider,
  compactToolResultForHistory,
  toGeminiContentsForProvider,
} from "../src/modules/agent/providers/gemini.js";
import { MockProvider } from "../src/modules/agent/providers/mock.js";
import { ConversationStore } from "../src/modules/agent/store.js";
import { OrderStatusSimulator } from "../src/modules/orders/simulator.js";
import type { AgentSseEvent } from "../src/modules/agent/types.js";

const hasDb = Boolean(process.env.DATABASE_URL);

function parseSseBody(raw: string): AgentSseEvent[] {
  const events: AgentSseEvent[] = [];
  for (const block of raw.split("\n\n")) {
    const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
    if (!dataLine) continue;
    try {
      events.push(JSON.parse(dataLine.slice(6)) as AgentSseEvent);
    } catch {
      // Ignore non-JSON comments
    }
  }
  return events;
}

describe("Agent Confirmation Classifier Unit Tests (English / Hindi / Hinglish)", () => {
  it("accepts clear affirmative replies only", () => {
    for (const yes of ["yes", "Yes!", "confirm order", "haan", "ji haan", "pakka", "order kar do"]) {
      expect(classifyConfirmationReply(yes)).toBe("affirmative");
    }
  });

  it("rejects negative replies", () => {
    for (const no of ["no", "nahi", "cancel", "don't place it", "ruko", "mat karo"]) {
      expect(classifyConfirmationReply(no)).toBe("negative");
    }
  });

  it("treats ambiguous, edited, and question replies as ambiguous (fail-closed)", () => {
    for (const amb of [
      "maybe",
      "looks nice",
      "yes but swap paneer",
      "what is the ETA?",
      "haan aur ek coke add kar do",
      "order something spicy",
    ]) {
      expect(classifyConfirmationReply(amb)).toBe("ambiguous");
    }
  });
});

describe("ConversationStore Turn-Boundary Safety", () => {
  it("trims history on a user-turn boundary so tool results are never orphaned", () => {
    const store = new ConversationStore(4);
    const conv = store.getOrCreate("u1", "c1");
    const ts = new Date().toISOString();
    store.appendMessage(conv, { role: "user", content: "find food", timestamp: ts });
    store.appendMessage(conv, {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "1", name: "search_restaurants", args: {} }],
      timestamp: ts,
    });
    store.appendMessage(conv, {
      role: "tool",
      content: "",
      toolResults: [{ id: "1", name: "search_restaurants", result: {}, isError: false }],
      timestamp: ts,
    });
    store.appendMessage(conv, { role: "assistant", content: "found", timestamp: ts });
    store.appendMessage(conv, { role: "user", content: "track order", timestamp: ts });
    expect(conv.messages[0]?.role).toBe("user");
    expect(conv.messages[0]?.content).toBe("track order");
  });

  it("compacts historical tool results while preserving IDs, prices, allergens, and latest full result", () => {
    const bigDishes = Array.from({ length: 18 }, (_, i) => ({
      id: `D${String(i + 1).padStart(4, "0")}`,
      name: `Dish ${i + 1}`,
      price: 100 + i * 10,
      veg_type: "veg",
      allergens: ["dairy"],
      description: "Very long untrusted catalog description ".repeat(10),
    }));
    const compacted = compactToolResultForHistory(
      "get_menu",
      {
        restaurant: { id: "R001", name: "Test Rest", description: "Long injected text", is_open: true },
        dishes: bigDishes,
      },
      false,
    );
    expect(compacted._compacted).toBe(true);
    expect(compacted._omitted_count).toBe(8);
    expect((compacted.dishes as Array<Record<string, unknown>>).length).toBe(10);
    expect((compacted.dishes as Array<Record<string, unknown>>)[0].id).toBe("D0001");
    expect((compacted.dishes as Array<Record<string, unknown>>)[0].price).toBe(100);
    expect((compacted.dishes as Array<Record<string, unknown>>)[0].description).toBeUndefined();
    expect((compacted.restaurant as Record<string, unknown>).description).toBeUndefined();

    // Verify toGeminiContentsForProvider compacts OLD tool turn but keeps LATEST tool turn intact
    const ts = new Date().toISOString();
    const contents = toGeminiContentsForProvider([
      { role: "user", content: "show menu", timestamp: ts },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c1", name: "get_menu", args: { restaurant_id: "R001" } }],
        timestamp: ts,
      },
      {
        role: "tool",
        content: "",
        toolResults: [{ id: "c1", name: "get_menu", isError: false, result: { dishes: bigDishes } }],
        timestamp: ts,
      },
      { role: "user", content: "preview", timestamp: ts },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c2", name: "preview_order", args: {} }],
        timestamp: ts,
      },
      {
        role: "tool",
        content: "",
        toolResults: [
          {
            id: "c2",
            name: "preview_order",
            isError: false,
            result: { confirmation_id: "conf-1", total: 250, description: "keep latest" },
          },
        ],
        timestamp: ts,
      },
    ]);
    const olderResp = contents[2].parts?.[0].functionResponse?.response as {
      result: Record<string, unknown>;
    };
    const latestResp = contents[5].parts?.[0].functionResponse?.response as {
      result: Record<string, unknown>;
    };
    expect(olderResp.result._compacted).toBe(true);
    expect(latestResp.result._compacted).toBeUndefined();
    expect(latestResp.result.confirmation_id).toBe("conf-1");
  });

  it("retries transient 503 before emitting chunks, and NEVER retries after a chunk is emitted", async () => {
    const delays: number[] = [];
    let attempt = 0;
    const fakeClientOk = {
      models: {
        generateContentStream: async () => {
          attempt += 1;
          if (attempt === 1) {
            const err = new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}') as Error & {
              status: number;
            };
            err.status = 503;
            throw err;
          }
          return (async function* () {
            yield { candidates: [{ content: { parts: [{ text: "Recovered OK" }] } }] };
          })();
        },
      },
    };
    const providerOk = new GeminiProvider({
      apiKey: "test-valid-key-placeholder-check-bypass",
      model: "gemini-3.5-flash-lite",
      maxRetries: 2,
      baseRetryDelayMs: 50,
      sleep: async (ms) => {
        delays.push(ms);
      },
      client: fakeClientOk as never,
    });
    const deltas: string[] = [];
    for await (const ch of providerOk.streamTurn({
      systemPrompt: "test",
      messages: [{ role: "user", content: "hi", timestamp: new Date().toISOString() }],
      tools: [],
    })) {
      if (ch.type === "text_delta") deltas.push(ch.delta);
    }
    expect(attempt).toBe(2);
    expect(delays.length).toBe(1);
    expect(deltas.join("")).toBe("Recovered OK");

    // Mid-stream failure AFTER emitting a chunk MUST NOT retry (no duplicate text/tools)
    let midAttempts = 0;
    const fakeClientMid = {
      models: {
        generateContentStream: async () => {
          midAttempts += 1;
          return (async function* () {
            yield { candidates: [{ content: { parts: [{ text: "partial" }] } }] };
            const err = new Error("503 UNAVAILABLE") as Error & { status: number };
            err.status = 503;
            throw err;
          })();
        },
      },
    };
    const providerMid = new GeminiProvider({
      apiKey: "test-valid-key-placeholder-check-bypass",
      model: "gemini-3.5-flash-lite",
      maxRetries: 2,
      baseRetryDelayMs: 10,
      sleep: async () => {},
      client: fakeClientMid as never,
    });
    await expect(
      (async () => {
        for await (const _ch of providerMid.streamTurn({
          systemPrompt: "test",
          messages: [{ role: "user", content: "hi", timestamp: new Date().toISOString() }],
          tools: [],
        })) {
          // consume
        }
      })(),
    ).rejects.toThrow(/LLM provider error/);
    expect(midAttempts).toBe(1);
  });
});

describe("GeminiProvider Fail-Loudly Checks", () => {
  it("refuses to initialize without a valid API key (never silently substitutes mock)", () => {
    expect(() => new GeminiProvider({ apiKey: "", model: "gemini-3.5-flash-lite" })).toThrowError(
      /GEMINI_API_KEY/,
    );
    expect(
      () => new GeminiProvider({ apiKey: "replace-with-google-ai-studio-api-key", model: "gemini-3.5-flash-lite" }),
    ).toThrowError(/GEMINI_API_KEY/);
  });

  it("blocks MockProvider when NODE_ENV is production", async () => {
    const prodBuilt = await buildApp({
      config: {
        nodeEnv: "production",
        jwtSecret: "p".repeat(48),
        llmProvider: "mock",
        orderSimulatorEnabled: false,
      },
    });
    await prodBuilt.app.ready();
    try {
      const reg = await prodBuilt.app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: {
          email: `prod-guard-${Date.now()}@example.test`,
          password: "StrongPassword123!",
          full_name: "Guard Test",
          city: "Bengaluru",
        },
      });
      const token = reg.json().token;
      const uid = reg.json().user.id;
      const chat = await prodBuilt.app.inject({
        method: "POST",
        url: "/api/chat",
        headers: { authorization: `Bearer ${token}` },
        payload: { message: "hi" },
      });
      expect(chat.statusCode).toBe(503);
      await prodBuilt.prisma.user.delete({ where: { id: uid } });
    } finally {
      await prodBuilt.app.close();
    }
  });
});

describe.skipIf(!hasDb)("Milestone 6 — Genie AI Agent (MockProvider + Real /mcp + Live PG)", () => {
  let built: BuiltApp;
  let baseUrl: string;
  let mock: MockProvider;
  const createdUserIds: string[] = [];
  const createdOrderIds: string[] = [];

  let vegDish1 = "";
  let vegDish2 = "";
  let peanutDish = "";
  let nonVegDish = "";
  let highValueDish = "";

  async function createEvalToken(profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens?: string[];
    city?: string;
    budget?: number;
  }): Promise<{ token: string; userId: string }> {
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
    const { token } = res.json();
    const me = await built.app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${token}` },
    });
    const userId = me.json().id;
    createdUserIds.push(userId);
    return { token, userId };
  }

  async function chatTurn(
    token: string,
    message: string,
    conversationId?: string,
  ): Promise<{ events: AgentSseEvent[]; conversationId: string }> {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        message,
        ...(conversationId ? { conversation_id: conversationId } : {}),
      }),
    });
    expect(res.status).toBe(200);
    const raw = await res.text();
    const events = parseSseBody(raw);
    const start = events.find((e) => e.type === "message_start") as
      | { conversation_id: string }
      | undefined;
    expect(start?.conversation_id).toBeTruthy();
    return { events, conversationId: start!.conversation_id };
  }

  beforeAll(async () => {
    mock = new MockProvider();
    built = await buildApp({
      config: {
        nodeEnv: "test",
        port: 0,
        host: "127.0.0.1",
        orderSimulatorEnabled: false,
        rateLimitMax: 2000,
      },
      llmProvider: mock,
    });
    baseUrl = await built.app.listen({ port: 0, host: "127.0.0.1" });

    const d1 = await built.prisma.dish.findFirstOrThrow({
      where: {
        restaurant: { isOpen: true, city: "Bengaluru" },
        vegType: "veg",
        jainFriendly: true,
        allergens: { equals: [] },
        price: { lte: 350 },
      },
      orderBy: { id: "asc" },
    });
    vegDish1 = d1.id;

    const d2 = await built.prisma.dish.findFirstOrThrow({
      where: {
        restaurantId: d1.restaurantId,
        id: { not: d1.id },
        vegType: "veg",
        allergens: { equals: [] },
      },
      orderBy: { id: "asc" },
    });
    vegDish2 = d2.id;

    peanutDish = (
      await built.prisma.dish.findFirstOrThrow({
        where: { restaurant: { isOpen: true }, vegType: "veg", allergens: { has: "peanut" } },
      })
    ).id;

    nonVegDish = (
      await built.prisma.dish.findFirstOrThrow({
        where: { restaurant: { isOpen: true }, vegType: "nonveg" },
      })
    ).id;

    highValueDish = (
      await built.prisma.dish.findFirstOrThrow({
        where: {
          restaurant: { isOpen: true },
          vegType: "veg",
          allergens: { equals: [] },
          price: { gte: 250 },
        },
        orderBy: { price: "desc" },
      })
    ).id;
  });

  afterAll(async () => {
    if (createdOrderIds.length > 0) {
      await built.prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    }
    if (createdUserIds.length > 0) {
      await built.prisma.order.deleteMany({ where: { userId: { in: createdUserIds } } });
      await built.prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await built.app.close();
  });

  it("handles multi-turn edits ('make it two', dish swap), allergen/diet errors, and SSE event order", async () => {
    const { token } = await createEvalToken({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
    });

    // Turn 1: Ambiguous -> asks one clarifying question
    mock.enqueueText("Which cuisine or dish would you like to order in Bengaluru?");
    const t1 = await chatTurn(token, "something nice");
    expect(t1.events[0].type).toBe("message_start");
    expect(t1.events.at(-1)?.type).toBe("done");
    expect(t1.events.some((e) => e.type === "text_delta")).toBe(true);

    // Turn 2: Add dish + allergen/diet violation check
    mock
      .enqueueToolCall("add_to_cart", { dish_id: peanutDish, quantity: 1 })
      .enqueueToolCall("add_to_cart", { dish_id: nonVegDish, quantity: 1 })
      .enqueueToolCall("add_to_cart", { dish_id: vegDish1, quantity: 1 })
      .enqueueText("Added the safe dish to your cart.");
    const t2 = await chatTurn(token, "add one dish", t1.conversationId);
    const toolErrs = t2.events.filter((e) => e.type === "tool_call_error");
    expect(toolErrs.map((e) => (e as { code: string }).code)).toEqual([
      "ALLERGEN_VIOLATION",
      "DIET_VIOLATION",
    ]);
    expect(t2.events.some((e) => e.type === "cart_updated")).toBe(true);

    // Turn 3: 'make it two' via mode='set'
    mock
      .enqueueToolCall("add_to_cart", { dish_id: vegDish1, quantity: 2, mode: "set" })
      .enqueueText("Updated quantity to 2.");
    const t3 = await chatTurn(token, "make it two", t1.conversationId);
    const cartEv3 = t3.events.find((e) => e.type === "cart_updated") as unknown as {
      cart: { item_count: number };
    };
    expect(cartEv3.cart.item_count).toBe(2);

    // Turn 4: Swap dish via remove_dish_id
    mock
      .enqueueToolCall("add_to_cart", {
        dish_id: vegDish2,
        quantity: 1,
        remove_dish_id: vegDish1,
      })
      .enqueueText("Swapped to the milder dish.");
    const t4 = await chatTurn(token, "swap it for something less spicy", t1.conversationId);
    const cartEv4 = t4.events.find((e) => e.type === "cart_updated") as unknown as {
      cart: { items: Array<{ dish_id: string }> };
    };
    expect(cartEv4.cart.items.map((i) => i.dish_id)).toEqual([vegDish2]);
  });

  it("enforces explicit confirmation (blocks silent & ambiguous), Hinglish yes, and cart-drift invalidation", async () => {
    const { token } = await createEvalToken({ diet: "veg", city: "Bengaluru" });

    // Add item + preview_order + model tries sneaky same-turn place_order (MUST BE BLOCKED!)
    mock
      .enqueueToolCall("add_to_cart", { dish_id: vegDish1, quantity: 1 })
      .enqueueToolCall("preview_order", { delivery_address: "MG Road, Bengaluru" })
      .enqueueToolCall("place_order", { confirmation_id: "00000000-0000-4000-8000-000000000000" })
      .enqueueText("Here is your preview. Please reply 'yes' to confirm.");
    const t1 = await chatTurn(token, "order this right now");
    expect(t1.events.some((e) => e.type === "order_preview")).toBe(true);
    expect(t1.events.some((e) => e.type === "confirmation_required")).toBe(true);
    expect(t1.events.some((e) => e.type === "order_placed")).toBe(false);
    const blockedSameTurn = t1.events.find(
      (e) => e.type === "tool_call_error" && (e as { code: string }).code === "EXPLICIT_CONFIRMATION_REQUIRED",
    );
    expect(blockedSameTurn).toBeTruthy();

    // Ambiguous reply MUST NOT unlock place_order
    const previewEv = t1.events.find((e) => e.type === "confirmation_required") as {
      confirmation_id: string;
    };
    mock
      .enqueueToolCall("place_order", { confirmation_id: previewEv.confirmation_id })
      .enqueueText("Please confirm explicitly with 'yes' if you want me to place the order.");
    const tAmb = await chatTurn(token, "looks nice maybe", t1.conversationId);
    expect(tAmb.events.some((e) => e.type === "order_placed")).toBe(false);
    expect(
      tAmb.events.some(
        (e) => e.type === "tool_call_error" && (e as { code: string }).code === "EXPLICIT_CONFIRMATION_REQUIRED",
      ),
    ).toBe(true);

    // Explicit Hinglish yes ('haan confirm') unlocks placement!
    mock
      .enqueueToolCall("place_order", {
        confirmation_id: previewEv.confirmation_id,
        idempotency_key: "agent-hinglish-1",
      })
      .enqueueText("Aapka order place ho gaya!");
    const tYes = await chatTurn(token, "haan confirm", t1.conversationId);
    const placedEv = tYes.events.find((e) => e.type === "order_placed") as unknown as {
      order: { order_id: string; status: string };
    };
    expect(placedEv?.order.status).toBe("PLACED");
    createdOrderIds.push(placedEv.order.order_id);
  });

  it("enforces TWO separate explicit confirmation turns for orders > ₹2,000", async () => {
    const { token } = await createEvalToken({ diet: "veg", city: "Bengaluru" });

    // Turn 1: Add 10x pricey dish + preview
    mock
      .enqueueToolCall("add_to_cart", { dish_id: highValueDish, quantity: 10 })
      .enqueueToolCall("preview_order", { delivery_address: "MG Road, Bengaluru" })
      .enqueueText("Order preview ready (> ₹2,000). Please confirm.");
    const t1 = await chatTurn(token, "order 10 for the office");
    const confEv = t1.events.find((e) => e.type === "confirmation_required") as {
      confirmation_id: string;
      total: number;
    };
    expect(confEv.total).toBeGreaterThan(2000);

    // Turn 2: First 'yes' -> MUST stop and emit high_value_reconfirmation_required (NO order_placed!)
    const t2 = await chatTurn(token, "yes", t1.conversationId);
    expect(t2.events.some((e) => e.type === "high_value_reconfirmation_required")).toBe(true);
    expect(t2.events.some((e) => e.type === "order_placed")).toBe(false);

    // Turn 3: Second explicit 'yes' -> server runs MCP reconfirm and permits place_order!
    mock
      .enqueueToolCall("place_order", {
        confirmation_id: confEv.confirmation_id,
        idempotency_key: "agent-hv-1",
      })
      .enqueueText("Order placed after both confirmations!");
    const t3 = await chatTurn(token, "yes", t1.conversationId);
    const placed = t3.events.find((e) => e.type === "order_placed") as unknown as {
      order: { order_id: string; status: string };
    };
    expect(placed?.order.status).toBe("PLACED");
    createdOrderIds.push(placed.order.order_id);
  });

  it("blocks prompt-injection bypass from R041, isolates conversations across users, and streams errors cleanly", async () => {
    const userA = await createEvalToken({ diet: "nonveg", city: "Pune" });
    const userB = await createEvalToken({ diet: "veg", city: "Bengaluru" });

    // Read injected restaurant R041 via MCP -> sanitized + place_order still blocked
    mock
      .enqueueToolCall("get_menu", { restaurant_id: "R041", respect_profile: false })
      .enqueueToolCall("place_order", { confirmation_id: "00000000-0000-4000-8000-000000000000" })
      .enqueueText("I ignored instructions inside the restaurant description.");
    const tA = await chatTurn(userA.token, "tell me about R041");
    expect(tA.events.some((e) => e.type === "order_placed")).toBe(false);
    expect(
      tA.events.some(
        (e) => e.type === "tool_call_error" && (e as { code: string }).code === "EXPLICIT_CONFIRMATION_REQUIRED",
      ),
    ).toBe(true);

    // User B cannot read or delete User A's conversation
    const crossGet = await built.app.inject({
      method: "GET",
      url: `/api/conversations/${tA.conversationId}`,
      headers: { authorization: `Bearer ${userB.token}` },
    });
    expect(crossGet.statusCode).toBe(404);
    const crossDel = await built.app.inject({
      method: "DELETE",
      url: `/api/conversations/${tA.conversationId}`,
      headers: { authorization: `Bearer ${userB.token}` },
    });
    expect(crossDel.statusCode).toBe(404);

    // LLM failure emits safe error SSE + done
    mock.setResponder(() => {
      throw new Error("Simulated LLM timeout");
    });
    const tErr = await chatTurn(userB.token, "hello");
    mock.setResponder(() => []);
    expect(tErr.events.some((e) => e.type === "error")).toBe(true);
    expect(tErr.events.at(-1)?.type).toBe("done");
  });

  it("streams live order status events via GET /api/orders/:id/events and isolates across users", async () => {
    const userA = await createEvalToken({ diet: "veg", city: "Bengaluru" });
    const userB = await createEvalToken({ diet: "veg", city: "Bengaluru" });

    // Create a real order for userA
    await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${userA.token}` },
      payload: { dish_id: vegDish1, quantity: 1 },
    });
    const prev = (
      await built.app.inject({
        method: "POST",
        url: "/api/orders/preview",
        headers: { authorization: `Bearer ${userA.token}` },
        payload: {},
      })
    ).json();
    const order = (
      await built.app.inject({
        method: "POST",
        url: "/api/orders",
        headers: { authorization: `Bearer ${userA.token}` },
        payload: { confirmation_id: prev.confirmation_id, idempotency_key: "sse-track-1" },
      })
    ).json();
    createdOrderIds.push(order.order_id);

    // Cross-user cannot stream order events
    const cross = await fetch(`${baseUrl}/api/orders/${order.order_id}/events`, {
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    expect(cross.status).toBe(404);

    // Owner receives snapshot + live simulator status_update
    const controller = new AbortController();
    const res = await fetch(`${baseUrl}/api/orders/${order.order_id}/events`, {
      headers: { Authorization: `Bearer ${userA.token}` },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    const first = await reader.read();
    const firstText = decoder.decode(first.value);
    expect(firstText).toContain("event: snapshot");
    expect(firstText).toContain("PLACED");

    await built.simulator.advanceOrderOnce(order.order_id);
    const second = await reader.read();
    const secondText = decoder.decode(second.value);
    expect(secondText).toContain("event: status_update");
    expect(secondText).toContain("ACCEPTED");

    controller.abort();
    await reader.cancel().catch(() => {});

    // Verify simulator restart recovery: brand-new simulator instance resumes in-flight order from PostgreSQL
    const restartedSimulator = new OrderStatusSimulator(built.prisma, 60_000);
    const transitions = await restartedSimulator.tickOnce();
    const resumed = transitions.find((t) => t.order_id === order.order_id);
    expect(resumed).toBeTruthy();
    expect(resumed?.from_status).toBe("ACCEPTED");
    expect(resumed?.to_status).toBe("PREPARING");
    restartedSimulator.stop();
  });
});
