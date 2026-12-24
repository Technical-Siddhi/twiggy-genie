# Twiggy Genie — System Architecture

> **Production Commit:** `4d9538edc1bd3fa7317bf5ad35c92e682101bd83`  
> **Live Frontend:** https://twiggy-genie-chi-sage.vercel.app  
> **Live Backend / MCP:** https://twiggy-genie-api-qlj9.onrender.com (`/mcp`)  
> **Database:** Neon PostgreSQL (`free_v3`, PostgreSQL 18.7, AWS Singapore)

---

## 1. Deployed System Topology

![Twiggy Genie System Architecture](docs/diagrams/system-architecture.svg)

Twiggy Genie runs as a zero-cost, three-tier production stack with strict separation between **AI reasoning** and **authoritative commerce state**:

```text
User Browser (HTTPS)
  └── Vercel Hobby (Static Vite + React 18 SPA, global CDN)
        ├── REST + Bearer JWT  ──► Render Free (Fastify 5, Node 24, Singapore)
        ├── SSE Chat Stream    ──► POST /api/chat
        └── SSE Order Tracking ──► GET  /api/orders/:id/events

External MCP Clients (MCP Inspector, Claude Desktop, Cursor, Evaluator)
  └── Streamable HTTP + Bearer JWT ──► Render Free: POST /mcp

Render Fastify Service (single modular process)
  ├── Genie AI Agent Orchestrator (GeminiProvider / MockProvider)
  │     └── Internal MCP Client ──► POST /mcp (loopback, forwards user JWT)
  ├── Remote MCP Server (/mcp) ──► 8 typed tools reusing Commerce services
  ├── Commerce API Services (auth, catalog, cart, orders, group guardrails)
  ├── Order Status Simulator (15 s/step, emits EventEmitter transitions)
  ├── Contextual Recommendations (IST time + Open-Meteo -> MET Norway fallback)
  ├── Prisma ORM 7 (@prisma/adapter-pg) ──► Neon PostgreSQL (TLS pooled)
  └── Google Gen AI SDK (@google/genai)   ──► Gemini API (server-side key only)
```

### Why a Single Fastify Process for API + Agent + MCP?

Running the Commerce API, AI Agent, and Remote MCP Server (`/mcp`) inside one modular Fastify process eliminates extra cold starts on free-tier hosting while still forcing the agent through the **real authenticated Streamable HTTP `/mcp` boundary** used by external clients and challenge evaluators.

---

## 2. Request & Response Flows

### A. Conversational Ordering Flow

1. Browser submits `POST /api/chat` with `Authorization: Bearer <jwt>` and `{ message, conversation_id? }`.
2. Fastify verifies the JWT, loads the user's persisted conversation from PostgreSQL (`conversations` + `conversation_messages`), and opens an SSE stream (`text/event-stream`).
3. `GenieAgent` calls the configured `LLMProvider` (`gemini-3.5-flash-lite` in production) with compacted history, sanitized untrusted-data framing, and tool schemas discovered via `tools/list` on `/mcp`.
4. Tool requests execute over Streamable HTTP against `/mcp`, forwarding the user's Bearer JWT (never a caller-supplied `user_id`).
5. Every SSE event streams straight to the browser (`message_start`, `tool_call_started`, `tool_call_completed`, `tool_call_error`, `cart_updated`, `order_preview`, `confirmation_required`, `high_value_reconfirmation_required`, `order_placed`, `text_delta`, `error`, `done`).

### B. Direct Deterministic UI Flow

Auth, profile updates, cart quantity `+`/`−`/remove, clearing carts, manual order listing, and initial `/api/recommendations/context` bypass the LLM completely for speed, zero token cost, and deterministic reliability.

---

## 3. Authentication & Trust Boundaries

| Boundary | Enforcement |
| :--- | :--- |
| **Browser ↔ Vercel** | Static SPA bundle only; contains public `VITE_API_BASE_URL`. Zero DB URLs, Gemini keys, or JWT secrets. Source maps disabled (`sourcemap: false`). |
| **Browser ↔ Render (`CORS`)** | Strict allowlist (`CORS_ORIGIN`). Production explicitly refuses wildcard `*` credentialed reflection. Unauthorized origins receive no `Access-Control-Allow-Origin` header. |
| **API / MCP Auth** | `jsonwebtoken` verifies Bearer JWT signature & expiration on every protected REST route and every `/mcp` request. Missing/invalid/tampered tokens return `401`. |
| **Eval Token Endpoint** | `POST /api/eval/token` accepts `{ diet, allergens, city, budget }`, creates a fresh isolated user + profile + empty cart in a transaction, and returns `{ token }` valid on `/api/*` and `/mcp`. |
| **Password Storage** | `bcryptjs` hashes passwords (cost `10` in prod, `4` in test). Constant-time compare on login. |
| **Object-Level Ownership** | Every query for carts, confirmations, orders, and conversations scopes strictly by `userId = authUser.id`. Cross-user lookups return `404`. |
| **Untrusted Catalog Text** | Restaurant descriptions (`8` contain prompt injections in the official dataset) are sanitized and wrapped as untrusted data; React renders all Markdown safely with zero `dangerouslySetInnerHTML`. |

---

## 4. Database Schema (12 Prisma Models)

![Twiggy Genie Database ER Diagram](docs/diagrams/database-er-diagram.svg)

Source of truth: [prisma/schema.prisma](prisma/schema.prisma) — 3 reproducible migrations applied to both local PostgreSQL 17.6 and Neon PostgreSQL 18.7 (`aws-ap-southeast-1`).

| Model (Table) | Key Design & Constraints |
| :--- | :--- |
| `User` (`users`) | UUID PK, unique `email`, `password_hash`, `role` (`USER`/`ADMIN`), `is_active` |
| `UserProfile` (`user_profiles`) | 1:1 with `User`; `city`, `address`, `diet` enum (`veg`/`jain`/`eggetarian`/`nonveg`), `allergens[]`, `default_budget`, optional `lat`/`lng` |
| `Restaurant` (`restaurants`) | Preserves exact dataset IDs `R001`–`R120`, single-string `cuisine`, untrusted `description`, `open_hours`, `is_open` (`9` closed), `price_band` (`CHECK 1..3`) |
| `Dish` (`dishes`) | Preserves exact dataset IDs `D0001`–`D3000`; **no** `UNIQUE(restaurant_id, name)` (`739` duplicate pairs exist); `spice_level` `CHECK 0..5`; integer INR `price`; `prep_minutes`; `veg_type` (`veg`/`egg`/`nonveg`); `jain_friendly`; `allergens[]` |
| `Cart` (`carts`) | 1:1 with `User`; nullable `restaurant_id` enforcing single-restaurant cart |
| `CartItem` (`cart_items`) | `UNIQUE(cart_id, dish_id)`, positive `quantity`, optional `notes` |
| `OrderConfirmation` (`order_confirmations`) | UUID `id` (`confirmation_id`), user/cart/restaurant bound, `cart_snapshot_json`, SHA-256 `cart_snapshot_hash`, `quoted_total`, `needs_reconfirm_high_value`, `reconfirmed_at`, `status`, `expires_at`, `used_at` |
| `Order` (`orders`) | Unique `order_number` (`TG-2026-XXXXXX`), unique `confirmation_id`, `UNIQUE(user_id, idempotency_key)`, integer INR `subtotal === total`, computed `eta_minutes`, exact `OrderStatus` enum |
| `OrderItem` (`order_items`) | Immutable snapshot of dish name, unit price, veg type, jain flag, and allergens at placement time (`dish_id` nullable `SetNull`) |
| `OrderEvent` (`order_events`) | Immutable status transition audit log (`from_status`, `to_status`, `source`: `USER`/`MCP`/`SIMULATOR`/`SYSTEM`, `reason`, `created_at`) |
| `Conversation` (`conversations`) | Per-user persistent chat metadata, `turn_count`, `pending_confirmation_id`, `confirmation_stage`, and persisted `group_constraints_json` |
| `ConversationMessage` (`conversation_messages`) | `UNIQUE(conversation_id, sequence)`, `role`, `content`, internal `tool_calls_json` (stores opaque Gemini `thoughtSignature`; never returned to client APIs) |

### Database-Level Constraints vs. Application-Level Server Guardrails

| Enforced in PostgreSQL (Migrations / Schema) | Enforced in Backend Application Code (Services / Transactions) |
| :--- | :--- |
| Enum types (`DietType`, `VegType`, `OrderStatus`, `ConfirmationStatus`, `OrderEventSource`), PK/FK referential integrity | Dietary compatibility (`veg` / `jain` / `eggetarian` / `nonveg`) and allergen intersection blocking (`422 DIET_VIOLATION` / `ALLERGEN_VIOLATION`) |
| `CHECK` constraints (`price_band` `1..3`, `spice_level` `0..5`, positive quantities/prices) | Closed-restaurant rejection (`409 RESTAURANT_CLOSED`) and single-restaurant cart switching check |
| `UNIQUE` guarantees (`users.email`, `carts.user_id`, `cart_items(cart_id, dish_id)`, `orders.order_number`, `orders.confirmation_id`, `orders(user_id, idempotency_key)`, `conversation_messages(conversation_id, sequence)`) | Active group-ordering constraints (group diet mix, allergens, headcount, budget) across REST, MCP, and agent |
| Atomic transactional row locking and rollback on `place_order` | Confirmation TTL expiry (`410`), SHA-256 `cart_snapshot_hash` drift check (`409`), `> ₹2,000` second explicit confirmation (`409 HIGH_VALUE_RECONFIRM_REQUIRED`), ownership scoping (`404`), and cancellation cutoff (`PLACED`/`ACCEPTED` only) |

---

## 5. MCP Execution Flow

![Twiggy Genie MCP Tool Flow](docs/diagrams/mcp-tool-flow.svg)

- **Transport:** Stateless Streamable HTTP via `@modelcontextprotocol/sdk` at `POST /mcp` (`GET`/`DELETE` handled cleanly with auth enforcement).
- **Schema Validation:** Strict Zod `inputSchema` **and** `outputSchema` declared on all 8 tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) in `src/mcp/schemas.ts` and `src/mcp/server.ts`. Both `tools/list` advertisement and successful `structuredContent` runtime validation are enforced by the official MCP SDK (error payloads use `isError: true`).
- **Budget Distinction:** `profile.defaultBudget` is a **soft preference** (prompt default + suggestion filter); explicit user-specified spending limits (`"keep my order under ₹300"`, `"don't exceed ₹400"`) persist as `scope: "individual"` and hard-block cart/order mutations with `409 BUDGET_EXCEEDED`; multi-person group orders persist as `scope: "group"` and enforce `409 GROUP_BUDGET_EXCEEDED` + diet/Jain/allergen rules.
- **Shared Services:** Every MCP tool delegates directly to the exact same `CatalogService`, `CartService`, and `OrderService` used by REST routes — zero duplicated business logic.

---

## 6. Streaming Architecture & Production SSE CORS Fix

Both streaming endpoints (`POST /api/chat` and `GET /api/orders/:id/events`) call Fastify's `reply.hijack()` and write straight to `reply.raw` for unbuffered SSE (`X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`).

**Critical production bug discovered & fixed in `4d9538e`:** Calling `reply.raw.writeHead(200, { ... })` directly bypassed headers queued on `reply` by `@fastify/cors`, causing preflight `OPTIONS` to succeed while real cross-origin `200` SSE streams from Vercel → Render were blocked by the browser.

**Resolution (`src/modules/agent/routes.ts`):** `buildSseHeaders(reply)` copies all Fastify-queued headers (including `Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials`, and `Vary`) into `reply.raw.writeHead(200, ...)`, preserving strict allowlist enforcement. Verified via real-HTTP regression test in `tests/agent.integration.test.ts` and live Playwright E2E.

On the frontend (`web/src/lib/api.ts`), SSE uses `fetch()` + `ReadableStream` (not `EventSource`) so `Authorization: Bearer <jwt>` headers and `POST /api/chat` bodies work cleanly.

---

## 7. Order Confirmation, >₹2,000 Double Confirmation & Simulator

![Twiggy Genie Order Lifecycle](docs/diagrams/order-lifecycle.svg)

1. **`preview_order`:** Validates non-empty cart, open restaurant, user diet/allergens, and active group rules. Computes canonical SHA-256 `cart_snapshot_hash` over sorted items, prices, restaurant, delivery address, and total. Issues a `PENDING` `OrderConfirmation` expiring in `10` minutes (`CONFIRMATION_TTL_MINUTES`).
2. **Explicit Confirmation Gate:** Agent requires explicit affirmative user confirmation (`yes` / `haan` / button click) on a subsequent turn after displaying the preview — never inferred from the initial order request or catalog text.
3. **High-Value Double Confirmation (`> ₹2,000`):** Sets `needs_reconfirm_high_value = true`. Placement returns `409 HIGH_VALUE_RECONFIRM_REQUIRED` until a second explicit confirmation turn calls `reconfirmHighValueOrder`.
4. **Atomic Placement (`place_order`):** Single PostgreSQL transaction checks `(user_id, idempotency_key)` for safe replay, locks the confirmation row, verifies ownership, `status = PENDING`, `now() <= expires_at` (`410 CONFIRMATION_EXPIRED`), re-validates open restaurant/diet/allergens/group rules, verifies matching `cart_snapshot_hash` (`409 CONFIRMATION_INVALID` on cart drift), marks confirmation `USED`, inserts `Order` (`PLACED`) + immutable `OrderItem` snapshots + initial `OrderEvent`, and clears the cart.
5. **Order Status Simulator:** Background timer (`ORDER_SIMULATOR_INTERVAL_MS=15000`) advances active orders strictly along `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, appending `OrderEvent` rows and emitting live SSE `status_update` events. Cancellation is allowed only in `PLACED` or `ACCEPTED` and halts simulation immediately.
6. **Frontend Monotonic Sync:** `mergeOrderMonotonic()` prevents stale HTTP snapshots from regressing an order's displayed status behind newer SSE events.

---

## 8. Prompt-Injection Defense & Group Ordering

- **Prompt-injection protection:** `sanitizeUntrustedText()` strips control characters and flags suspicious directive patterns; dataset text is delimited as untrusted data; backend enforces every mutation regardless of model output; React renders zero raw HTML. All 8 official injected restaurants (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are covered by tests.
- **Persistent conversations:** Stored in PostgreSQL (`Conversation` / `ConversationMessage`). Model context is bounded and trimmed strictly on user-turn boundaries so Gemini `functionCall` / `functionResponse` pairs stay valid. Expired or consumed confirmations are **never** restored as valid after reload.
- **Server-enforced group ordering:** Group requests (e.g., *"Order dinner for 4 under ₹1,200: 2 veg, 1 Jain, 1 peanut allergy"*) persist structured constraints in `group_constraints_json` and enforce them identically in REST cart edits, MCP `add_to_cart`, preview, and placement. Solo discovery budgets (e.g., *"under ₹250"*) no longer overwrite an active group's `maxBudget` — only explicit group-budget phrases do. Live Cart displays **`Group rules active`** with a one-click **`Reset group`** action (`DELETE /api/group-mode`) without ever relaxing account-level guardrails.
- **Deterministic preview-only fast path & Gemini-independent checkout:** Pure cart-preview requests (English, Hindi Devanagari, and Hinglish; fail-closed on compound requests) execute **only** `view_cart` + `preview_order` over real `/mcp` with **0 Gemini calls, 0 optional weather waits, 0 cart mutations, and 0 unrelated recommendations**, reporting `GROUP_*` errors honestly. The Live Cart **`Preview order to confirm`** button calls `POST /api/orders/preview` (and explicit `reconfirm`/`placeOrder`) directly without invoking Gemini at all, so checkout remains resilient to free-tier `429 RATE_LIMITED` errors. `MAX_TOOL_ITERATIONS` remains `8` so complex multi-step discovery intents (e.g., historical intents taking `6–11` tool calls) are not prematurely truncated.

---

## 9. Contextual Recommendations (Time + Weather Fallback)

- **IST time classification:** Deterministic `Intl.DateTimeFormat` in `Asia/Kolkata` classifies `breakfast`, `lunch`, `evening_snacks`, `dinner`, and `late_night`.
- **Two-provider weather pipeline (`src/modules/agent/context.ts`):**
  1. **Primary:** **Open-Meteo** (free, no key, `CC-BY 4.0`).
  2. **Fallback:** **MET Norway Locationforecast 2.0 (`api.met.no`)** (free, no key, `CC BY 4.0 / NLOD 2.0`, 4-decimal city-centre coordinates, identifying `User-Agent`). Added after Render Singapore's shared egress IP hit `HTTP 429` from Open-Meteo.
  3. **Graceful degradation:** 30-minute per-city cache, 3-second timeout per provider. If both fail, returns `available: false` with a diagnostic reason and **never fabricates weather**.
- UI badge renders `{weather.source ?? "Live"}` dynamically so attribution always matches the real provider.

---

## 10. Token Optimization & Reliability

- **Historical tool-result compaction:** Compact older large catalog tool payloads while keeping restaurant/dish IDs, prices, veg/Jain flags, allergens, and the latest full tool output intact.
- **Measured effect:** Reduced single-turn group-ordering benchmark input tokens by ~33% (previous controlled benchmark) without losing safety fields.
- **Bounded retries:** Transient `503`/network errors before streaming starts retry with bounded exponential backoff + jitter. **Never** retries after chunks emit or on non-idempotent commerce mutations. `429` quota errors surface loudly as `RATE_LIMITED` — **never** silently falling back to mock responses in production.
- **Frontend cold-start recovery:** `AuthContext` preserves the stored JWT on transient `502`/`503`/`504`/network failures and clears it only on actual `401`/`403` auth errors.

---

## 11. Engineering Trade-offs & Free-Tier Limitations

| Decision | Trade-off |
| :--- | :--- |
| **Single Fastify process (API + Agent + MCP)** | Simpler deployment & fewer cold starts, at the cost of shared memory/CPU on 512 MB Render Free. Clean module boundaries allow splitting later with env vars only. |
| **Neon PostgreSQL (not Render Free PG)** | Render Free PG expires permanently after **30 days** (before the 31 Jan 2027 deadline). Neon `free_v3` has no expiry and scales to zero cleanly. |
| **Bulk parameterized upsert seeder** | Prisma row-by-row upserts hit `P2028` timeouts over cloud RTT; refactoring `prisma/seed.ts` to parameterized bulk `INSERT ... ON CONFLICT` cut Neon seed time to ~3–4 s while preserving idempotency. |
| **Stateless MCP Streamable HTTP** | Clean horizontal semantics and easy external evaluator use; requires per-request JWT verification (fast local HMAC/RSA verify). |
| **Deterministic haversine ETA** | Transparent and reproducible from dataset coordinates (`ETA_TRAVEL_SPEED_KMH=25`, `ETA_ROAD_DISTANCE_FACTOR=1.3`), without pretending to use live traffic. |
| **Free-tier cold starts & quotas** | Render Free sleeps when idle (~30–50 s wake-up); Gemini free tier enforces RPM/TPM limits (handled via pacing and explicit `RATE_LIMITED` errors). |
