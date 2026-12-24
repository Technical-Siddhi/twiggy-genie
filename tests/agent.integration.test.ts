import "dotenv/config";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type BuiltApp } from "../src/app.js";
import { classifyConfirmationReply } from "../src/modules/agent/confirmation.js";
import {
  GeminiProvider,
  compactToolResultForHistory,
  toGeminiContentsForProvider,
} from "../src/modules/agent/providers/gemini.js";
import { MockProvider } from "../src/modules/agent/providers/mock.js";
import {
  buildContextualRecommendations,
  clearWeatherCacheForTests,
  getCityWeather,
  getTimeContext,
} from "../src/modules/agent/context.js";
import {
  isBudgetResetRequest,
  isGroupResetRequest,
  parseGroupConstraints,
} from "../src/modules/agent/group-guardrails.js";
import { ConversationStore, trimMessagesToWindow } from "../src/modules/agent/store.js";
import { OrderStatusSimulator } from "../src/modules/orders/simulator.js";
import { AppError } from "../src/lib/errors.js";
import { GenieAgent, isPreviewOnlyRequest } from "../src/modules/agent/agent.js";
import type {
  AgentSseEvent,
  LLMProvider,
  ProviderStreamChunk,
} from "../src/modules/agent/types.js";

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
    const ts = new Date().toISOString();
    const trimmed = trimMessagesToWindow(
      [
        { role: "user", content: "find food", timestamp: ts },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "1", name: "search_restaurants", args: {} }],
          timestamp: ts,
        },
        {
          role: "tool",
          content: "",
          toolResults: [{ id: "1", name: "search_restaurants", result: {}, isError: false }],
          timestamp: ts,
        },
        { role: "assistant", content: "found", timestamp: ts },
        { role: "user", content: "track order", timestamp: ts },
      ],
      4,
    );
    expect(trimmed[0]?.role).toBe("user");
    expect(trimmed[0]?.content).toBe("track order");
  });

  it("classifies all 5 IST meal periods and handles weather fetch & failure honestly", async () => {
    // UTC times mapped to IST (+05:30)
    expect(getTimeContext(new Date("2026-12-23T02:00:00Z")).meal_period).toBe("breakfast"); // 07:30 IST
    expect(getTimeContext(new Date("2026-12-23T07:00:00Z")).meal_period).toBe("lunch"); // 12:30 IST
    expect(getTimeContext(new Date("2026-12-23T11:30:00Z")).meal_period).toBe("evening_snacks"); // 17:00 IST
    expect(getTimeContext(new Date("2026-12-23T15:00:00Z")).meal_period).toBe("dinner"); // 20:30 IST
    expect(getTimeContext(new Date("2026-12-23T18:30:00Z")).meal_period).toBe("late_night"); // 00:00 IST

    clearWeatherCacheForTests();
    let calls = 0;
    const okFetch = (async () => {
      calls += 1;
      return new Response(
        JSON.stringify({ current: { temperature_2m: 26.4, precipitation: 0, weather_code: 2 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const w1 = await getCityWeather("Bengaluru", okFetch);
    const w2 = await getCityWeather("Bengaluru", okFetch);
    expect(w1.available).toBe(true);
    expect(w1.source).toBe("Open-Meteo");
    expect(w1.temperature_c).toBe(26.4);
    expect(w1.cached).toBe(false);
    expect(w2.cached).toBe(true);
    expect(calls).toBe(1);

    clearWeatherCacheForTests();
    const failFetch = (async () => {
      throw new Error("timeout");
    }) as typeof fetch;
    const wFail = await getCityWeather("Pune", failFetch);
    expect(wFail.available).toBe(false);
    expect(wFail.temperature_c).toBeNull();
    expect(wFail.condition).toBeNull();

    // Verify Open-Meteo HTTP 429 falls back cleanly to MET Norway (cloud-IP friendly, attributed)
    clearWeatherCacheForTests();
    const fallbackFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("open-meteo.com")) {
        return new Response("", { status: 429 });
      }
      return new Response(
        JSON.stringify({
          properties: {
            timeseries: [
              {
                data: {
                  instant: { details: { air_temperature: 23.3 } },
                  next_1_hours: {
                    summary: { symbol_code: "partlycloudy_day" },
                    details: { precipitation_amount: 0 },
                  },
                },
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const wFallback = await getCityWeather("Bengaluru", fallbackFetch);
    expect(wFallback.available).toBe(true);
    expect(wFallback.source).toBe("MET Norway");
    expect(wFallback.temperature_c).toBe(23.3);
    expect(wFallback.condition).toBe("Partly cloudy");
    expect(wFallback.attribution).toContain("MET Norway");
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

  it("persists conversations across store restarts, hides thoughtSignature, blocks expired confirmations, and isolates users", async () => {
    const userA = await createEvalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const userB = await createEvalToken({ diet: "veg", city: "Pune" });

    // Create persistent conversation using first ConversationStore instance
    const store1 = new ConversationStore(built.prisma);
    const conv = await store1.getOrCreate(userA.userId);
    await store1.appendMessage(conv, {
      role: "user",
      content: "Find spicy vegetarian dinner under 400",
      timestamp: new Date().toISOString(),
    });
    await store1.appendMessage(conv, {
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "tc-sig",
          name: "search_restaurants",
          args: { city: "Bengaluru" },
          thoughtSignature: "opaque-sig-internal",
        },
      ],
      timestamp: new Date().toISOString(),
    });
    conv.turnCount = 1;
    await store1.saveMetadata(conv);

    // Simulate backend restart with a brand-new ConversationStore instance
    const store2 = new ConversationStore(built.prisma);
    const restored = await store2.getOrCreate(userA.userId, conv.id);
    expect(restored.title).toContain("Find spicy vegetarian dinner");
    expect(restored.turnCount).toBe(1);
    expect(restored.messages[1]?.toolCalls?.[0]?.thoughtSignature).toBe("opaque-sig-internal");

    // REST API exposes title & prose ONLY — never thoughtSignature or tool internals
    const restGet = await built.app.inject({
      method: "GET",
      url: `/api/conversations/${conv.id}`,
      headers: { authorization: `Bearer ${userA.token}` },
    });
    expect(restGet.statusCode).toBe(200);
    expect(restGet.body).not.toContain("opaque-sig-internal");
    expect(restGet.json().title).toContain("Find spicy vegetarian dinner");

    // Cross-user CANNOT read, list, delete, or hijack User A's conversation
    const crossList = (
      await built.app.inject({
        method: "GET",
        url: "/api/conversations",
        headers: { authorization: `Bearer ${userB.token}` },
      })
    ).json();
    expect(crossList.conversations.some((c: { id: string }) => c.id === conv.id)).toBe(false);
    const hijack = await store2.getOrCreate(userB.userId, conv.id);
    expect(hijack.id).not.toBe(conv.id);

    // Attach an EXPIRED confirmation to conv -> MUST NOT be restored as valid!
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
        payload: { delivery_address: "MG Road, Bengaluru" },
      })
    ).json();
    await built.prisma.orderConfirmation.update({
      where: { id: prev.confirmation_id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    restored.pendingConfirmation = {
      confirmationId: prev.confirmation_id,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      total: prev.total,
      requiresHighValueReconfirmation: false,
      stage: "AWAIT_FIRST_CONFIRM",
      createdAtTurn: 1,
      firstConfirmedAtTurn: null,
      secondConfirmedAtTurn: null,
    };
    await store2.saveMetadata(restored);

    const store3 = new ConversationStore(built.prisma);
    const afterExpiry = await store3.getOrCreate(userA.userId, conv.id);
    expect(afterExpiry.pendingConfirmation).toBeNull();

    // Contextual recommendations endpoint returns ONLY open restaurants and safe dishes
    const recs = await buildContextualRecommendations(
      built.prisma,
      { city: "Bengaluru", diet: "veg", allergens: ["peanut"], defaultBudget: 500 },
      { fetchWeather: false },
    );
    expect(recs.suggestions.length).toBeGreaterThan(0);
    for (const s of recs.suggestions) {
      const rest = await built.prisma.restaurant.findUnique({ where: { id: s.restaurant_id } });
      expect(rest?.isOpen).toBe(true);
      expect(s.allergens).not.toContain("peanut");
      expect(s.is_contextual_suggestion).toBe(true);
    }

    // Cleanup user-created conversations
    await store3.deleteOwned(userA.userId, conv.id);
    await store3.deleteOwned(userB.userId, hijack.id);
  });

  it("enforces server-side group guardrails (allergen, diet, Jain qty, budget, reset) via code", async () => {
    const parsed = parseGroupConstraints(
      "Order dinner for four people under ₹1,200. Two are vegetarian, one is Jain, and one has a peanut allergy.",
      1,
    );
    expect(parsed).toMatchObject({
      groupSize: 4,
      maxBudget: 1200,
      excludedAllergens: ["peanut"],
      strictVegOnly: true,
      strictJainOnly: false,
      minJainQuantity: 1,
    });
    expect(isGroupResetRequest("cancel group order")).toBe(true);

    // Account is nonveg with NO allergens — group rules must STILL block peanut, nonveg, >budget, & missing Jain!
    const { token, userId } = await createEvalToken({
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
      budget: 5000,
    });

    // Find one non-Jain safe veg dish under ₹300 in same restaurant as vegDish1 (if available)
    const restId = (
      await built.prisma.dish.findUnique({ where: { id: vegDish1 }, select: { restaurantId: true } })
    )!.restaurantId;
    const nonJainVeg = await built.prisma.dish.findFirst({
      where: {
        restaurantId: restId,
        vegType: "veg",
        jainFriendly: false,
        price: { lte: 300 },
        NOT: { allergens: { has: "peanut" } },
      },
      select: { id: true, price: true },
    });

    mock
      .enqueueToolCall("add_to_cart", { dish_id: peanutDish, quantity: 1 })
      .enqueueToolCall("add_to_cart", { dish_id: nonVegDish, quantity: 1 })
      .enqueueToolCall("add_to_cart", { dish_id: highValueDish, quantity: 10 })
      .enqueueText("Blocked unsafe group items.");
    const t1 = await chatTurn(
      token,
      "Order dinner for four people under ₹1,200. Two are vegetarian, one is Jain, and one has a peanut allergy.",
    );
    const errCodes = t1.events
      .filter((e) => e.type === "tool_call_error")
      .map((e) => (e as { code: string }).code);
    expect(errCodes).toEqual([
      "GROUP_ALLERGEN_VIOLATION",
      "GROUP_DIET_VIOLATION",
      "GROUP_BUDGET_EXCEEDED",
    ]);

    // If a non-Jain veg dish exists, preview_order must block with GROUP_JAIN_OPTION_REQUIRED
    if (nonJainVeg) {
      mock
        .enqueueToolCall("add_to_cart", { dish_id: nonJainVeg.id, quantity: 1 })
        .enqueueToolCall("preview_order", { delivery_address: "MG Road, Bengaluru" })
        .enqueueText("Need a Jain-friendly dish for the Jain guest.");
      const t2 = await chatTurn(token, "add that vegetarian dish and preview", t1.conversationId);
      const previewErr = t2.events.find(
        (e) => e.type === "tool_call_error" && (e as { code: string }).code === "GROUP_JAIN_OPTION_REQUIRED",
      );
      expect(previewErr).toBeTruthy();
    }

    // Verify groupConstraints persisted in PostgreSQL across restart!
    const freshStore = new ConversationStore(built.prisma);
    const persisted = await freshStore.getOrCreate(userId, t1.conversationId);
    expect(persisted.groupConstraints?.maxBudget).toBe(1200);
    expect(persisted.groupConstraints?.excludedAllergens).toContain("peanut");

    // Verify DIRECT REST calls CANNOT bypass active group restrictions!
    const restPeanut = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${token}` },
      payload: { dish_id: peanutDish, quantity: 1 },
    });
    expect(restPeanut.statusCode).toBe(403);
    expect(restPeanut.json().error.code).toBe("GROUP_ALLERGEN_VIOLATION");

    const restNonVeg = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${token}` },
      payload: { dish_id: nonVegDish, quantity: 1 },
    });
    expect(restNonVeg.statusCode).toBe(403);
    expect(restNonVeg.json().error.code).toBe("GROUP_DIET_VIOLATION");

    const restOverBudget = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${token}` },
      payload: { dish_id: highValueDish, quantity: 10 },
    });
    expect(restOverBudget.statusCode).toBe(409);
    expect(restOverBudget.json().error.code).toBe("GROUP_BUDGET_EXCEEDED");

    // Quantity update pushing cart above group budget must also be rejected via REST
    const currentCart = (
      await built.app.inject({
        method: "GET",
        url: "/api/cart",
        headers: { authorization: `Bearer ${token}` },
      })
    ).json();
    if (currentCart.items?.length > 0) {
      const patchRes = await built.app.inject({
        method: "PATCH",
        url: `/api/cart/items/${currentCart.items[0].item_id}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { quantity: 15 },
      });
      expect(patchRes.statusCode).toBe(409);
      expect(patchRes.json().error.code).toBe("GROUP_BUDGET_EXCEEDED");
    }

    // Explicit DELETE /api/group-mode resets group restrictions (inspect before & after)
    const beforeReset = (
      await built.app.inject({
        method: "GET",
        url: "/api/group-mode",
        headers: { authorization: `Bearer ${token}` },
      })
    ).json();
    expect(beforeReset.active).toBe(true);

    const resetRes = await built.app.inject({
      method: "DELETE",
      url: "/api/group-mode",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(resetRes.statusCode).toBe(200);

    const afterReset = (
      await built.app.inject({
        method: "GET",
        url: "/api/group-mode",
        headers: { authorization: `Bearer ${token}` },
      })
    ).json();
    expect(afterReset.active).toBe(false);

    // After explicit reset, nonveg account CAN add nonveg dish again (no stale group rule blocking)
    await built.app.inject({
      method: "DELETE",
      url: "/api/cart",
      headers: { authorization: `Bearer ${token}` },
    });
    const afterAddNonVeg = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${token}` },
      payload: { dish_id: nonVegDish, quantity: 1 },
    });
    expect(afterAddNonVeg.statusCode).toBe(201);

    await freshStore.deleteOwned(userId, t1.conversationId);
  });

  it("maps Gemini 429 quota exhaustion to RATE_LIMITED without silent mock fallback", async () => {
    const fake429Client = {
      models: {
        generateContentStream: async () => {
          const err = new Error("429 RESOURCE_EXHAUSTED quota exceeded") as Error & {
            status: number;
          };
          err.status = 429;
          throw err;
        },
      },
    };
    const p = new GeminiProvider({
      apiKey: "test-valid-key-not-placeholder",
      model: "gemini-3.5-flash-lite",
      maxRetries: 1,
      baseRetryDelayMs: 5,
      sleep: async () => {},
      client: fake429Client as never,
    });
    await expect(
      (async () => {
        for await (const _ch of p.streamTurn({
          systemPrompt: "sys",
          messages: [{ role: "user", content: "hi", timestamp: new Date().toISOString() }],
          tools: [],
        })) {
          // consume
        }
      })(),
    ).rejects.toMatchObject({ statusCode: 429, code: "RATE_LIMITED" });
  });

  it("preserves CORS allowlist headers on hijacked SSE endpoints (/api/chat and /api/orders/:id/events)", async () => {
    const allowedOrigin = "https://twiggy-genie-chi-sage.vercel.app";
    const evilOrigin = "https://evil.example.com";

    const corsApp = await buildApp({
      config: {
        nodeEnv: "test",
        corsOrigins: [allowedOrigin],
        llmProvider: "mock",
        orderSimulatorEnabled: false,
      },
      llmProvider: new MockProvider(),
    });
    const addr = await corsApp.app.listen({ host: "127.0.0.1", port: 0 });
    const createdIds: string[] = [];

    try {
      const tokRes = await fetch(`${addr}/api/eval/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }),
      });
      const tok = ((await tokRes.json()) as { token: string }).token;
      const uid = (
        JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString("utf8")) as { sub: string }
      ).sub;
      createdIds.push(uid);

      // Allowed origin on POST /api/chat (hijacked SSE response)
      const chatOk = await fetch(`${addr}/api/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${tok}`,
          origin: allowedOrigin,
        },
        body: JSON.stringify({ message: "hi" }),
      });
      expect(chatOk.status).toBe(200);
      expect(chatOk.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
      expect(chatOk.headers.get("access-control-allow-credentials")).toBe("true");
      expect(chatOk.headers.get("content-type")).toContain("text/event-stream");
      await chatOk.text();

      // Disallowed origin on POST /api/chat MUST NOT receive Access-Control-Allow-Origin
      const chatEvil = await fetch(`${addr}/api/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${tok}`,
          origin: evilOrigin,
        },
        body: JSON.stringify({ message: "hi" }),
      });
      expect(chatEvil.headers.get("access-control-allow-origin")).toBeNull();
      await chatEvil.text();

      // Create an order so we can test GET /api/orders/:id/events hijacked SSE CORS
      const dish = await corsApp.prisma.dish.findFirst({
        where: { vegType: "veg", restaurant: { is: { city: "Bengaluru", isOpen: true } } },
        orderBy: { id: "asc" },
      });
      await fetch(`${addr}/api/cart/items`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tok}` },
        body: JSON.stringify({ dish_id: dish!.id, quantity: 1 }),
      });
      const prevRes = await fetch(`${addr}/api/orders/preview`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tok}` },
        body: JSON.stringify({}),
      });
      const confId = ((await prevRes.json()) as { confirmation_id: string }).confirmation_id;
      const ordRes = await fetch(`${addr}/api/orders`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tok}` },
        body: JSON.stringify({ confirmation_id: confId, idempotency_key: `cors-sse-${Date.now()}` }),
      });
      const orderId = ((await ordRes.json()) as { order_id: string }).order_id;

      // Allowed origin on GET /api/orders/:id/events
      const ctrlOk = new AbortController();
      const evOk = await fetch(`${addr}/api/orders/${orderId}/events`, {
        headers: { authorization: `Bearer ${tok}`, origin: allowedOrigin },
        signal: ctrlOk.signal,
      });
      expect(evOk.status).toBe(200);
      expect(evOk.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
      expect(evOk.headers.get("access-control-allow-credentials")).toBe("true");
      ctrlOk.abort();

      // Evil origin on GET /api/orders/:id/events
      const ctrlEvil = new AbortController();
      const evEvil = await fetch(`${addr}/api/orders/${orderId}/events`, {
        headers: { authorization: `Bearer ${tok}`, origin: evilOrigin },
        signal: ctrlEvil.signal,
      });
      expect(evEvil.headers.get("access-control-allow-origin")).toBeNull();
      ctrlEvil.abort();
    } finally {
      for (const uid of createdIds) {
        await corsApp.prisma.conversation.deleteMany({ where: { userId: uid } });
        await corsApp.prisma.orderEvent.deleteMany({ where: { order: { userId: uid } } });
        await corsApp.prisma.orderItem.deleteMany({ where: { order: { userId: uid } } });
        await corsApp.prisma.order.deleteMany({ where: { userId: uid } });
        await corsApp.prisma.orderConfirmation.deleteMany({ where: { userId: uid } });
        await corsApp.prisma.cartItem.deleteMany({ where: { cart: { userId: uid } } });
        await corsApp.prisma.cart.deleteMany({ where: { userId: uid } });
        await corsApp.prisma.userProfile.deleteMany({ where: { userId: uid } });
        await corsApp.prisma.user.deleteMany({ where: { id: uid } });
      }
      await corsApp.app.close();
    }
  });

  it("reproduces multi-turn preview scenario: preserves group budget, uses 2 MCP tools (0 Gemini/mutations), and survives 429", async () => {
    // 1. Unit check: pure preview-only intent detection (EN/HI/Hinglish) fails closed on compound actions
    expect(isPreviewOnlyRequest("Please preview my current cart order so I can confirm.")).toBe(true);
    expect(isPreviewOnlyRequest("preview my cart")).toBe(true);
    expect(isPreviewOnlyRequest("show me my order preview")).toBe(true);
    expect(isPreviewOnlyRequest("cart ka preview dikhao")).toBe(true);
    expect(isPreviewOnlyRequest("मेरे ऑर्डर का प्रीव्यू दिखाओ")).toBe(true);
    expect(isPreviewOnlyRequest("Add Masala Dosa and preview my order")).toBe(false);
    expect(isPreviewOnlyRequest("Swap paneer for something mild and preview")).toBe(false);
    expect(isPreviewOnlyRequest("Find veg under ₹250 and preview")).toBe(false);
    expect(isPreviewOnlyRequest("dosa add karo aur cart ka preview dikhao")).toBe(false);
    expect(isPreviewOnlyRequest("पनीर हटाओ और ऑर्डर का प्रीव्यू दिखाओ")).toBe(false);

    // 2. Unit check: solo budget query MUST NOT overwrite active group maxBudget from 1200 -> 250
    const initialGroup = parseGroupConstraints(
      "Order dinner for 4 under ₹1,200: 2 veg, 1 Jain, 1 peanut allergy.",
      2,
      null,
    );
    expect(initialGroup?.maxBudget).toBe(1200);
    const afterSolo = parseGroupConstraints(
      "Kuch halka aur tasty suggest karo under ₹250",
      5,
      initialGroup,
    );
    expect(afterSolo?.maxBudget).toBe(1200);
    expect(afterSolo?.minJainQuantity).toBe(1);
    const afterExplicitGroupBudget = parseGroupConstraints(
      "Keep the group total under ₹900",
      6,
      afterSolo,
    );
    expect(afterExplicitGroupBudget?.maxBudget).toBe(900);

    // 3. Always-429 Gemini provider proves preview-only works with 0 LLM calls
    let llmCalls = 0;
    const always429Provider: LLMProvider = {
      name: "gemini",
      model: "gemini-3.5-flash-lite",
      async *streamTurn(): AsyncIterable<ProviderStreamChunk> {
        llmCalls += 1;
        throw new AppError(429, "RATE_LIMITED", "AI rate limit or quota reached.");
      },
    };

    const { token, userId } = await createEvalToken({
      diet: "veg",
      allergens: ["peanut"],
      city: "Pune",
      budget: 500,
    });
    const nonJainVegDish = await built.prisma.dish.findFirst({
      where: {
        vegType: "veg",
        jainFriendly: false,
        NOT: { allergens: { has: "peanut" } },
        restaurant: { is: { city: "Pune", isOpen: true } },
        price: { lte: 350 },
      },
      orderBy: { id: "asc" },
    });
    const jainVegDish = await built.prisma.dish.findFirst({
      where: {
        vegType: "veg",
        jainFriendly: true,
        NOT: { allergens: { has: "peanut" } },
        restaurant: { is: { city: "Pune", isOpen: true } },
        price: { lte: 350 },
      },
      orderBy: { id: "asc" },
    });
    expect(nonJainVegDish).toBeTruthy();
    expect(jainVegDish).toBeTruthy();

    const store = new ConversationStore(built.prisma);
    const previewAgent = new GenieAgent(built.prisma, always429Provider, store);
    let convId: string | undefined;

    try {
      // Cart contains 1 non-Jain veg item (exact Pune screenshot state)
      await built.app.inject({
        method: "POST",
        url: "/api/cart/items",
        headers: { authorization: `Bearer ${token}` },
        payload: { dish_id: nonJainVegDish!.id, quantity: 1 },
      });

      const conv = await store.getOrCreate(userId);
      convId = conv.id;
      conv.groupConstraints = initialGroup;
      await store.saveMetadata(conv);

      // Run exact failing prompt against ALWAYS-429 Gemini!
      const events1: AgentSseEvent[] = [];
      for await (const ev of previewAgent.runTurn({
        userId,
        bearerToken: token,
        conversationId: convId,
        message: "Please preview my current cart order so I can confirm.",
        mcpUrl: `${baseUrl}/mcp`,
      })) {
        events1.push(ev);
      }

      const started1 = events1
        .filter((e): e is Extract<AgentSseEvent, { type: "tool_call_started" }> => e.type === "tool_call_started")
        .map((e) => e.tool_name);
      expect(started1).toEqual(["view_cart", "preview_order"]);
      expect(llmCalls).toBe(0);
      expect(events1.some((e) => e.type === "tool_call_error" && e.code === "GROUP_JAIN_OPTION_REQUIRED")).toBe(true);
      expect(events1.some((e) => e.type === "error" && e.code === "RATE_LIMITED")).toBe(false);
      // Cart MUST remain completely untouched!
      const cartAfterFail = (
        await built.app.inject({
          method: "GET",
          url: "/api/cart",
          headers: { authorization: `Bearer ${token}` },
        })
      ).json();
      expect(cartAfterFail.item_count).toBe(1);
      expect(cartAfterFail.items[0].dish_id).toBe(nonJainVegDish!.id);

      // After resetting group rules and keeping a valid cart, preview succeeds with ONLY 2 tools & 0 LLM calls
      await built.app.inject({
        method: "DELETE",
        url: "/api/group-mode",
        headers: { authorization: `Bearer ${token}` },
      });
      await built.app.inject({ method: "DELETE", url: "/api/cart", headers: { authorization: `Bearer ${token}` } });
      await built.app.inject({
        method: "POST",
        url: "/api/cart/items",
        headers: { authorization: `Bearer ${token}` },
        payload: { dish_id: jainVegDish!.id, quantity: 1 },
      });

      const events2: AgentSseEvent[] = [];
      for await (const ev of previewAgent.runTurn({
        userId,
        bearerToken: token,
        conversationId: convId,
        message: "Please preview my current cart order so I can confirm.",
        mcpUrl: `${baseUrl}/mcp`,
      })) {
        events2.push(ev);
      }
      const started2 = events2
        .filter((e): e is Extract<AgentSseEvent, { type: "tool_call_started" }> => e.type === "tool_call_started")
        .map((e) => e.tool_name);
      expect(started2).toEqual(["view_cart", "preview_order"]);
      expect(llmCalls).toBe(0);
      expect(events2.some((e) => e.type === "order_preview")).toBe(true);
      expect(events2.some((e) => e.type === "confirmation_required")).toBe(true);
      // Must NOT place an order without explicit "yes"
      const orders = (
        await built.app.inject({ method: "GET", url: "/api/orders", headers: { authorization: `Bearer ${token}` } })
      ).json();
      expect(orders.total).toBe(0);
    } finally {
      if (convId) await store.deleteOwned(userId, convId);
    }
  });

  it("never repeats a successful add_to_cart mutation when the follow-up Gemini call hits 429 RATE_LIMITED", async () => {
    const { token, userId } = await createEvalToken({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });
    const dish = await built.prisma.dish.findFirst({
      where: {
        vegType: "veg",
        NOT: { allergens: { has: "peanut" } },
        restaurant: { is: { city: "Bengaluru", isOpen: true } },
        price: { lte: 250 },
      },
      orderBy: { id: "asc" },
    });
    expect(dish).toBeTruthy();

    let turnCall = 0;
    const addThen429Provider: LLMProvider = {
      name: "gemini",
      model: "gemini-3.5-flash-lite",
      async *streamTurn(): AsyncIterable<ProviderStreamChunk> {
        turnCall += 1;
        if (turnCall === 1) {
          yield {
            type: "tool_call",
            call: { id: "add-1", name: "add_to_cart", args: { dish_id: dish!.id, quantity: 1 } },
          };
          yield { type: "done", finishReason: "STOP" };
          return;
        }
        throw new AppError(429, "RATE_LIMITED", "AI rate limit or quota reached.");
      },
    };

    const store = new ConversationStore(built.prisma);
    const agent = new GenieAgent(built.prisma, addThen429Provider, store);
    const events: AgentSseEvent[] = [];
    for await (const ev of agent.runTurn({
      userId,
      bearerToken: token,
      message: "Add one veg dish to my cart",
      mcpUrl: `${baseUrl}/mcp`,
    })) {
      events.push(ev);
    }

    const addStarts = events.filter((e) => e.type === "tool_call_started" && e.tool_name === "add_to_cart");
    expect(addStarts).toHaveLength(1);
    expect(events.some((e) => e.type === "cart_updated")).toBe(true);
    expect(events.some((e) => e.type === "error" && e.code === "RATE_LIMITED")).toBe(true);

    const cart = (
      await built.app.inject({ method: "GET", url: "/api/cart", headers: { authorization: `Bearer ${token}` } })
    ).json();
    expect(cart.item_count).toBe(1); // NEVER duplicated to 2!
    const orders = (
      await built.app.inject({ method: "GET", url: "/api/orders", headers: { authorization: `Bearer ${token}` } })
    ).json();
    expect(orders.total).toBe(0);
  });

  it("enforces explicit individual spending limit (distinct from soft defaultBudget) across add, qty update, swap, preview & legitimate update", async () => {
    const { token, userId } = await createEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 200, // Soft default profile budget — MUST NOT hard-block an intentional >₹200 order!
    });

    const dish = await built.prisma.dish.findFirst({
      where: {
        vegType: "veg",
        restaurant: { is: { city: "Bengaluru", isOpen: true } },
        price: { gte: 210, lte: 290 },
      },
      orderBy: { id: "asc" },
    });
    expect(dish).toBeTruthy();

    // Also locate a pricier dish (> ₹300) at the same restaurant for swap-budget check
    const pricierDish = await built.prisma.dish.findFirst({
      where: {
        restaurantId: dish!.restaurantId,
        id: { not: dish!.id },
        vegType: "veg",
        price: { gt: 300 },
      },
      orderBy: { price: "desc" },
    });

    // 1. Soft profile defaultBudget (₹200) does NOT block an intentional ₹210–₹290 cart addition
    const softAdd = await built.app.inject({
      method: "POST",
      url: "/api/cart/items",
      headers: { authorization: `Bearer ${token}` },
      payload: { dish_id: dish!.id, quantity: 1 },
    });
    expect(softAdd.statusCode).toBe(201);
    await built.app.inject({ method: "DELETE", url: "/api/cart", headers: { authorization: `Bearer ${token}` } });

    // 2. Unit check: discovery-only price filters do NOT create a hard limit,
    //    while explicit ordering/spending caps DO create a hard individual limit.
    expect(parseGroupConstraints("Suggest spicy veg under ₹250", 1, null)).toBeNull();
    expect(parseGroupConstraints("Show me veg dishes under ₹250", 1, null)).toBeNull();
    expect(parseGroupConstraints("Find restaurants under ₹300", 1, null)).toBeNull();

    const orderCap = parseGroupConstraints("Order something spicy under ₹300", 1, null);
    expect(orderCap?.scope).toBe("individual");
    expect(orderCap?.maxBudget).toBe(300);

    const dontSpendCap = parseGroupConstraints("don't spend more than ₹300", 1, null);
    expect(dontSpendCap?.scope).toBe("individual");
    expect(dontSpendCap?.maxBudget).toBe(300);

    // 3. Explicit individual spending limit persists and blocks add/qty/swap/preview/place with BUDGET_EXCEEDED
    const soloLimit = parseGroupConstraints("Keep my order under ₹300", 1, null);
    expect(soloLimit?.scope).toBe("individual");
    expect(soloLimit?.maxBudget).toBe(300);

    const store = new ConversationStore(built.prisma);
    const conv = await store.getOrCreate(userId);
    const otherConv = await store.getOrCreate(userId);
    try {
      conv.groupConstraints = soloLimit;
      await store.saveMetadata(conv);

      // Switching to a fresh conversation MUST NOT bypass active explicit spending limit
      const bypassFromOther = await built.app.inject({
        method: "POST",
        url: "/api/cart/items",
        headers: { authorization: `Bearer ${token}` },
        payload: { dish_id: dish!.id, quantity: 2 },
      });
      expect(bypassFromOther.statusCode).toBe(409);
      expect(bypassFromOther.json().error.code).toBe("BUDGET_EXCEEDED");

      // Adding qty 1 within ₹300 succeeds
      const okAdd = await built.app.inject({
        method: "POST",
        url: "/api/cart/items",
        headers: { authorization: `Bearer ${token}` },
        payload: { dish_id: dish!.id, quantity: 1 },
      });
      expect(okAdd.statusCode).toBe(201);
      const itemId = okAdd.json().items[0].item_id as string;

      // Updating qty to 2 via PATCH exceeds ₹300 -> 409 BUDGET_EXCEEDED
      const overPatch = await built.app.inject({
        method: "PATCH",
        url: `/api/cart/items/${itemId}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { quantity: 2 },
      });
      expect(overPatch.statusCode).toBe(409);
      expect(overPatch.json().error.code).toBe("BUDGET_EXCEEDED");

      // Previewing within ₹300 succeeds and yields a confirmation_id
      const okPreview = await built.app.inject({
        method: "POST",
        url: "/api/orders/preview",
        headers: { authorization: `Bearer ${token}` },
        payload: { delivery_address: "MG Road, Bengaluru" },
      });
      expect(okPreview.statusCode).toBe(201);
      const staleConfId = okPreview.json().confirmation_id as string;

      // Swapping via MCP add_to_cart(remove_dish_id) to a forbidden (nonveg) OR over-budget dish
      // MUST fail transactionally and preserve the original cart item!
      const client = new Client({ name: "budget-swap-test", version: "1.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
      await client.connect(transport);
      try {
        const dietSwap = await client.callTool({
          name: "add_to_cart",
          arguments: { dish_id: nonVegDish, quantity: 1, remove_dish_id: dish!.id },
        });
        expect(dietSwap.isError).toBe(true);
        const dietErr = JSON.parse(
          ((dietSwap.content as Array<{ text?: string }>)[0]?.text ?? "{}"),
        ) as { error?: { code?: string } };
        expect(dietErr.error?.code).toBe("DIET_VIOLATION");

        if (pricierDish) {
          const swapRes = await client.callTool({
            name: "add_to_cart",
            arguments: { dish_id: pricierDish.id, quantity: 1, remove_dish_id: dish!.id },
          });
          expect(swapRes.isError).toBe(true);
          const swapErr = JSON.parse(
            ((swapRes.content as Array<{ text?: string }>)[0]?.text ?? "{}"),
          ) as { error?: { code?: string } };
          expect(swapErr.error?.code).toBe("BUDGET_EXCEEDED");
        }
      } finally {
        await client.close();
      }
      const afterSwap = await built.app.inject({
        method: "GET",
        url: "/api/cart",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(afterSwap.json().items.map((i: { dish_id: string }) => i.dish_id)).toEqual([dish!.id]);

      // Lowering explicit limit below current cart total blocks BOTH preview and place_order (even with prior confirmation_id)
      const tighterLimit = parseGroupConstraints("Set my budget to ₹150", 2, soloLimit);
      expect(tighterLimit?.maxBudget).toBe(150);
      conv.groupConstraints = tighterLimit;
      await store.saveMetadata(conv);

      const overPreview = await built.app.inject({
        method: "POST",
        url: "/api/orders/preview",
        headers: { authorization: `Bearer ${token}` },
        payload: { delivery_address: "MG Road, Bengaluru" },
      });
      expect(overPreview.statusCode).toBe(409);
      expect(overPreview.json().error.code).toBe("BUDGET_EXCEEDED");

      const overPlace = await built.app.inject({
        method: "POST",
        url: "/api/orders",
        headers: { authorization: `Bearer ${token}` },
        payload: { confirmation_id: staleConfId, idempotency_key: "solo-budget-stale-test-1" },
      });
      expect(overPlace.statusCode).toBe(409);
      expect(overPlace.json().error.code).toBe("BUDGET_EXCEEDED");

      // Legitimately updating limit to ₹900 unlocks qty 2 and preview cleanly
      const updatedLimit = parseGroupConstraints("Increase my budget to ₹900", 3, tighterLimit);
      expect(updatedLimit?.scope).toBe("individual");
      expect(updatedLimit?.maxBudget).toBe(900);
      conv.groupConstraints = updatedLimit;
      await store.saveMetadata(conv);

      const allowedPatch = await built.app.inject({
        method: "PATCH",
        url: `/api/cart/items/${itemId}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { quantity: 2 },
      });
      expect(allowedPatch.statusCode).toBe(200);

      const allowedPreview = await built.app.inject({
        method: "POST",
        url: "/api/orders/preview",
        headers: { authorization: `Bearer ${token}` },
        payload: { delivery_address: "MG Road, Bengaluru" },
      });
      expect(allowedPreview.statusCode).toBe(201);

      // Explicit budget reset MUST clear budget WITHOUT matching full group reset
      expect(isBudgetResetRequest("remove budget limit")).toBe(true);
      expect(isGroupResetRequest("remove budget limit")).toBe(false);

      // Clearing budget inside a GROUP conversation clears maxBudget ONLY while preserving diet & allergen rules
      conv.groupConstraints = {
        active: true,
        scope: "group",
        groupSize: 2,
        maxBudget: 500,
        excludedAllergens: ["peanut"],
        dietMix: { veg: 2, jain: 0, eggetarian: 0, nonveg: 0 },
        strictVegOnly: true,
        strictJainOnly: false,
        minJainQuantity: 0,
        sourceTurn: 4,
      };
      await store.saveMetadata(conv);
      mock.enqueueText("Removed the group budget limit while keeping vegetarian and peanut-free rules.");
      await chatTurn(token, "remove budget limit", conv.id);
      const reloaded = await store.getOrCreate(userId, conv.id);
      expect(reloaded.groupConstraints?.scope).toBe("group");
      expect(reloaded.groupConstraints?.maxBudget).toBeNull();
      expect(reloaded.groupConstraints?.strictVegOnly).toBe(true);
      expect(reloaded.groupConstraints?.excludedAllergens).toEqual(["peanut"]);
    } finally {
      await store.deleteOwned(userId, conv.id);
      if (otherConv.id !== conv.id) {
        await store.deleteOwned(userId, otherConv.id);
      }
    }
  });
});
