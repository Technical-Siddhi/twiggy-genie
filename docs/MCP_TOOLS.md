# Twiggy Genie — Remote MCP Server & Tool Plan

> **WARNING — Draft Contracts Only:** Tool names (`1–8`) are **verified mandatory challenge requirements**. However, the **exact input/output JSON schemas, filter enums, error codes, and field names below are DRAFT candidates — NOT FINAL**. They must be verified against the official challenge dataset and any detailed spec in **Milestone 2** and locked in **Milestone 5**.

---

## 1. MCP Tool Communication Flow

![Twiggy Genie MCP Tool Communication Flow](diagrams/mcp-tool-flow.svg)

---

## 2. Transport, Endpoint & SDK Compatibility

- **Transport:** **Streamable HTTP** (mandatory) mounted at `/mcp` (HTTPS in production).
- **Authentication:** Every `/mcp` request requires `Authorization: Bearer <jwt>`. Accepts tokens issued by both `/auth/login` **and** **`POST /api/eval/token`**. Missing, malformed, or expired tokens return HTTP `401 Unauthorized` **before** any tool executes.
- **No `userId` in Tool Arguments:** Tools NEVER accept `user_id` or `email` as input parameters. The authenticated user identity is extracted exclusively from the verified JWT context.
- **SDK Compatibility Note (Verified Dec 2026):**
  - **v1.x maintenance line (`@modelcontextprotocol/sdk`):** Monolithic `StreamableHTTPServerTransport`, targets protocol era up to `2025-11-25`, compatible with Zod v3.25+ / v4 compatibility layer.
  - **v2.x stable line (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`, `@modelcontextprotocol/node`):** Modular Web Standards / Node adapters (`WebStandardStreamableHTTPServerTransport` / `NodeStreamableHTTPServerTransport`), protocol era `2026-07-28`, Standard Schema support (Zod v4 native).
  - **Milestone 5 Action:** Confirm which MCP client(s) the challenge evaluator uses (e.g., MCP Inspector / Claude / custom harness) and verify protocol version negotiation (`versionNegotiation: { mode: 'auto' }` if mixing v2/v1) before freezing dependencies.

### Stateless vs. Stateful Streamable HTTP Mode
- **Proposed Default:** Start with **stateless** Streamable HTTP for reliable horizontal scaling, simple cold-start recovery on Render, and zero leaked in-memory sessions. Switch to **stateful** session mode only if server-initiated SSE notifications or evaluator requirements demand it.

---

## 3. Summary of the 8 Mandatory Authenticated MCP Tools

| # | Tool Name | Access Type | Mutates State? | Safety Gate |
| --- | --- | --- | --- | --- |
| 1 | `search_restaurants` | Read | No | Authenticated; catalog text marked untrusted |
| 2 | `get_menu` | Read | No | Authenticated; unavailable items clearly flagged |
| 3 | `add_to_cart` | Write (Cart) | Yes | Owner-scoped; **blocks user allergens, diet violations, unavailable dishes & closed restaurants** |
| 4 | `view_cart` | Read (Cart) | No | Owner-scoped; recomputes authoritative subtotal & ETA |
| 5 | `preview_order` | Write (Gate) | Creates confirmation | Server quote + `confirmation_id` + `expires_at` + **`> ₹2,000` re-confirm flag** |
| 6 | `place_order` | Write (Order) | **YES — Final** | **REQUIRES valid, unexpired `confirmation_id` + explicit `"yes"` (+ 2nd confirm if > ₹2,000)** |
| 7 | `track_order` | Read (Order) | No | Owner-scoped (`order.user_id === jwt.sub`) |
| 8 | `cancel_order` | Write (Order) | Yes | Owner-scoped; validates cancellable status + logs audit event |

---

## 4. Draft Tool Planning Specifications *(NOT FINAL)*

### 4.1 `search_restaurants`
- **Purpose:** Discover restaurants matching natural-language queries and structured constraints (cuisine, budget, dietary options, allergen safety, rating, open status).
- **Draft Candidate Inputs:** `query?`, `cuisine?`, `veg?` (boolean/enum), `max_price?` / `price_tier?`, `min_rating?`, `city?`, `exclude_allergens?[]`, `is_open?`, `limit?` (bounded, e.g. `1..20`), `offset?`.
- **Draft Candidate Outputs:** `{ total, restaurants: [{ id, name, cuisines, price_tier, rating, prep_time_mins, eta_mins, is_open, description_safe, matching_dish_count? }] }`.
- **Notes:** `eta_mins = preparation_time + distance_based_travel_time` (formula details confirmed in M2).
- **Safety Notes:** Treat `description` as untrusted data; truncate overly long fields; validate filter values with Zod.

### 4.2 `get_menu`
- **Purpose:** Retrieve dishes for a specific restaurant with optional dish-level filters (category, dietary, allergen exclusion, max price, search term, availability).
- **Draft Candidate Inputs:** `restaurant_id` (required), `query?`, `category?`, `dietary_tags?[]`, `exclude_allergens?[]`, `max_price?`, `only_available?`.
- **Draft Candidate Outputs:** `{ restaurant: { id, name, is_open, ... }, categories_or_dishes: [{ id, name, description_safe, category, price, currency, dietary_tags, allergens, is_available }] }`.
- **Safety Notes:** Always show `is_available` accurately so the AI never recommends ordering unavailable items as available; sanitize/delimit untrusted descriptions.

### 4.3 `add_to_cart`
- **Purpose:** Add a dish (or increment quantity) in the authenticated user's cart.
- **Draft Candidate Inputs:** `dish_id` (required), `quantity` (positive int, e.g., `1..20`), `notes?` (max 250 chars).
- **Draft Candidate Outputs:** `{ cart_id, restaurant_id, items: [...], item_count, subtotal, currency }` (or structured conflict error if switching restaurants).
- **Safety Notes:**
  - **Backend Guardrail:** Reject if `dish` contains any of the authenticated user's `allergens` (`ALLERGEN_VIOLATION`) or violates the user's `diet` (`veg` | `jain` | `eggetarian` | `nonveg`) (`DIET_VIOLATION`).
  - **Backend Guardrail:** Reject if `dish` does not exist, `is_available === false` (`DISH_UNAVAILABLE`), or restaurant is closed (`RESTAURANT_CLOSED`).
  - Never accept a `price` argument.
  - Handle single-restaurant conflict cleanly (do NOT silently wipe user's cart without asking).

### 4.4 `view_cart`
- **Purpose:** Return the authenticated user's current cart with live authoritative prices, availability warnings, and itemized subtotal.
- **Draft Candidate Inputs:** `{}` (none — scoped by JWT).
- **Draft Candidate Outputs:** `{ cart_id, restaurant: { id, name } | null, items: [{ item_id, dish_id, name, quantity, unit_price, line_total, is_available, warnings? }], subtotal, currency }`.
- **Safety Notes:** Flag if any previously added dish became unavailable or changed price since it was added.

### 4.5 `preview_order`
- **Purpose:** Generate an authoritative checkout summary and issue a **user-bound, expiring, single-use `confirmation_id`** without placing an order.
- **Draft Candidate Inputs:** `delivery_address?` (defaults to profile address; required before placement), `notes?`.
- **Draft Candidate Outputs:** `{ confirmation_id, status: "PENDING", expires_at, restaurant, items, subtotal, tax_fee, total, currency: "INR", eta_mins, delivery_address, requires_explicit_confirmation: true, requires_high_value_reconfirmation: boolean }`.
- **Safety Notes:**
  - Reject empty cart, closed restaurant, unavailable items, diet violations, or allergen violations.
  - When `total > ₹2,000`, set `requires_high_value_reconfirmation: true` — user must confirm **a second time**.
  - Persist `cart_snapshot_hash` so silent cart mutations invalidate the confirmation.
  - Agent **must always show the cart preview** and wait for explicit **`"yes"`** before calling `place_order`.

### 4.6 `place_order`
- **Purpose:** Finalize and persist an order **only** after explicit user confirmation of a valid preview.
- **Draft Candidate Inputs:** `confirmation_id` (required UUID), `idempotency_key` (required client-generated key per confirmation attempt).
- **Draft Candidate Outputs:** `{ order_id, order_number, status: "PLACED", restaurant, items, total, currency, delivery_address, placed_at, idempotent_replay?: boolean }`.
- **Safety Preconditions (All Enforced Server-Side in ONE DB Transaction):**
  1. Valid JWT user matches `order_confirmations.user_id`.
  2. If `(user_id, idempotency_key)` already exists → return existing order (`idempotent_replay: true`).
  3. `confirmation_id` exists, status is `PENDING`, and `now() <= expires_at`.
  4. Restaurant is **open**; every dish is available, respects user `diet`, and excludes user `allergens`.
  5. If `quoted_total > ₹2,000`, explicit **second confirmation** has been recorded.
  6. Recomputed `cart_snapshot_hash` matches stored hash (no cart/price/availability drift).
  7. Marks confirmation `USED`, creates `orders` (`status: "PLACED"`) + `order_items` snapshots + initial `order_events` row, resets active cart, and queues the **Order Status Simulator** (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).

### 4.7 `track_order`
- **Purpose:** Retrieve current status and chronological `order_events` timeline for an order owned by the authenticated user.
- **Draft Candidate Inputs:** `order_id` (or `order_number` — confirm in M5).
- **Draft Candidate Outputs:** `{ order_id, order_number, status, restaurant_name, total, currency, placed_at, events: [{ to_status, source, reason, created_at }] }`.
- **Safety Notes:** Cross-user access returns `NOT_FOUND` / `FORBIDDEN` without revealing whether the order belongs to someone else.

### 4.8 `cancel_order`
- **Purpose:** Cancel an active, eligible order owned by the authenticated user and record an audit event.
- **Draft Candidate Inputs:** `order_id` (required), `reason?` (max 300 chars).
- **Draft Candidate Outputs:** `{ order_id, order_number, status: "CANCELLED", previous_status, cancelled_at, reason }`.
- **Safety Notes:**
  - Reject if owned by another user.
  - Reject invalid transitions (e.g., `OUT_FOR_DELIVERY`, `DELIVERED`, or already `CANCELLED`).
  - Write `order_events` audit entry inside the same transaction.

---

## 5. Standardized Error Codes (Draft)

| Code | HTTP Equivalent | Meaning |
| --- | --- | --- |
| `UNAUTHENTICATED` | `401` | Missing, invalid, or expired Bearer JWT |
| `FORBIDDEN` | `403` | Authenticated user lacks permission |
| `NOT_FOUND` | `404` | Restaurant, dish, cart item, or owned order not found |
| `VALIDATION_ERROR` | `400` | Input failed Zod validation |
| `DISH_UNAVAILABLE` | `409` | Dish is sold out / unavailable |
| `RESTAURANT_CLOSED` | `409` | Closed restaurants cannot accept orders |
| `ALLERGEN_VIOLATION` | `422` / `409` | Dish contains an allergen listed on the user's profile |
| `DIET_VIOLATION` | `422` / `409` | Dish violates the user's `diet` (`veg` \| `jain` \| `eggetarian` \| `nonveg`) |
| `HIGH_VALUE_RECONFIRM_REQUIRED` | `409` | Order total exceeds **₹2,000** — second explicit confirmation required |
| `CART_EMPTY` | `409` | Cannot preview/place an empty cart |
| `RESTAURANT_MISMATCH` | `409` | Cart holds items from a different restaurant |
| `CONFIRMATION_INVALID` | `400` / `403` | Missing, unknown, or wrong-user `confirmation_id` |
| `CONFIRMATION_EXPIRED` | `410` | `expires_at` passed — must call `preview_order` again |
| `CONFIRMATION_ALREADY_USED` | `409` | Single-use confirmation already consumed |
| `CART_CHANGED_SINCE_PREVIEW` | `409` | Snapshot hash mismatch — must re-preview |
| `INVALID_ORDER_TRANSITION` | `409` | Order cannot transition to requested state |
| `RATE_LIMITED` | `429` | Too many requests |

---

## 6. External MCP Client Access Plan

Documented in final `README.md` during Milestone 12:
1. Obtain a JWT via `POST /auth/login` **or** `POST /api/eval/token` (fresh evaluation user with custom `diet`, `allergens`, `city`, `budget`).
2. Configure any real Streamable HTTP MCP client — **MCP Inspector**, **Claude Desktop**, or **Cursor** — with:
   - **URL:** `https://<deployed-render-host>/mcp`
   - **Header:** `Authorization: Bearer <jwt>`
3. Verify `tools/list` returns exactly the 8 authenticated tools with typed input/output schemas.
4. Run read → cart → `preview_order` → **explicit `"yes"` confirmation (+ 2nd confirm if > ₹2,000)** → `place_order` → `track_order` (simulator progression) / `cancel_order`.
