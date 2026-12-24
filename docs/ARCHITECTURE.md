# Twiggy Genie — System Architecture (Historical Milestone 1 Draft)

> **Historical Planning Document:** This file preserves the original Milestone 1 preliminary architecture draft. For the **actual deployed production architecture**, see the root **[../ARCHITECTURE.md](../ARCHITECTURE.md)**.

> **Document Purpose:** Defines the logical components, runtime boundaries, communication protocols, security model, and design invariants for Twiggy Genie.  
> **Status:** Preliminary architecture pending Milestone 2 (Dataset Inspection) for final domain fields and MCP contract schemas.

---

## 1. End-to-End Architecture Diagram

![Twiggy Genie System Architecture](diagrams/system-architecture.svg)

### Primary Request Path (Genie Web App)

```text
User (Browser)
  → Genie Web Application (React / Vite / TS / Tailwind on Vercel)
    → AI Agent Orchestrator (Fastify backend service + Gemini Adapter)
      → MCP Client (Internal, official TypeScript MCP SDK)
        → Remote MCP Server (/mcp over Streamable HTTP + Bearer JWT)
          → Twiggy Commerce API (Fastify + Zod + Auth/Ownership + Business Logic)
            → PostgreSQL (Prisma ORM, managed non-expiring instance)
```

### Direct External MCP Path

External AI assistants (such as **MCP Inspector**, **Claude Desktop**, or **Cursor**, or an automated challenge evaluator) connect **directly** to the **Remote MCP Server (`/mcp`)** over **Streamable HTTP** with a valid **Bearer JWT** (from `/auth/login` or `POST /api/eval/token`), bypassing the Genie UI and AI Agent Orchestrator while executing the **exact same 8 authenticated tools and server-side safety checks**.

### Direct UI-to-API Path (Non-AI Operations)

Certain deterministic UI interactions bypass the LLM entirely for speed, reliability, and cost savings:
- Registration, login, logout, and profile management (`/auth/*`, `/profile`)
- Browsing/filtering restaurants directly (`/restaurants`, `/restaurants/:id/menu`)
- Manual cart quantity adjustments or clicking the **Explicit Confirm Order** button (`/cart/*`, `/orders/preview`, `/orders`)
- Fetching live order status on page load (`/orders/:id/track`)

---

## 2. Component Responsibilities & Boundaries

| Component | Owns | Explicitly Must NOT Do |
| --- | --- | --- |
| **Genie Web Application** | Auth UI, chat UI, SSE token & tool-call rendering, restaurant/menu explorer, live cart sidebar, explicit order confirmation card, order tracking view | Store LLM API keys, store DB credentials, calculate authoritative totals, skip preview/confirmation, trust raw HTML from descriptions |
| **AI Agent Orchestrator** | Multi-turn conversation management & edits (*"make it two"*, *"swap the paneer for something less spicy"*), asking **one** clarifying question when ambiguous, always showing cart preview, waiting for explicit `"yes"`, streaming replies + readable tool-call traces, replaceable `LLMProvider` adapter | Access PostgreSQL directly, forge `userId`, bypass MCP, silently auto-confirm or call `place_order` without an explicit user-confirmed `confirmation_id` |
| **MCP Client (Internal)** | Establishes Streamable HTTP connection to `/mcp`, forwards the authenticated user's Bearer JWT, lists & invokes the 8 tools, handles timeouts/structured errors, records tool call timing | Hold admin/bypass credentials, swallow validation errors, retry non-idempotent writes without an idempotency key |
| **Remote MCP Server** | Exposes the 8 authenticated MCP tools over Streamable HTTP, validates JWT per request, validates tool input/output schemas with Zod, translates tool calls into Commerce API calls | Access DB directly (goes through Commerce API service layer), accept `userId` as a caller-controlled tool argument, expose stack traces or other users' data |
| **Twiggy Commerce API** | Auth (JWT + password hashing + **`POST /api/eval/token`**), ownership enforcement, catalog filtering (cuisine, `veg`, price, rating), **ETA = prep time + distance-based travel time**, **diet & allergen hard blocks**, closed-restaurant rejection, cart rules, confirmation tokens, **> ₹2,000 re-confirmation**, idempotency, atomic DB transactions, **Order Status Simulator** (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`), audit logging | Trust client-sent prices/totals/user IDs, allow unconfirmed order creation, accept orders for closed restaurants, execute invalid status transitions |
| **PostgreSQL + Prisma** | Durable ACID persistence, foreign keys, unique constraints, indexes, transactional row locking (`SELECT ... FOR UPDATE` or atomic conditional updates) | Store plaintext passwords or unhashed secrets |

### Why Separate AI Reasoning from Business Logic?

1. **Safety:** Even if an LLM hallucinates a price, forgets a constraint, or suffers a prompt injection, the Commerce API rejects invalid mutations.
2. **Testability:** Every API rule and MCP tool can be tested deterministically with Vitest/Supertest — without spending Gemini API tokens or dealing with flaky LLM outputs.
3. **Reuse:** External MCP clients get identical guarantees to the Genie Web App without duplicating code.
4. **Replaceability:** Swapping Gemini for another LLM provider only touches the small `LLMProvider` adapter.

---

## 3. Authentication & Data Flow

### 3.1 Authentication Lifecycle

1. **Register (`POST /auth/register`)**: Validates email/password with Zod, hashes password with **Argon2id** (or `bcryptjs`), creates `users` + default `user_profiles` + empty `carts` row inside a transaction.
2. **Login (`POST /auth/login`)**: Verifies password hash using constant-time comparison, issues a signed **JWT access token** containing minimal claims (`sub` = `user.id`, `role`, `iat`, `exp`, `iss`, `aud`).
3. **Evaluation Token (`POST /api/eval/token`) — Mandatory Challenge Endpoint**:
   - Accepts exact payload: `{"diet":"veg"|"jain"|"eggetarian"|"nonveg","allergens":[],"city":"...","budget":500}`.
   - Validates input with Zod, creates a **fresh user** with that exact profile (`diet`, `allergens`, `city`, default `budget`) plus an empty user-owned cart inside a transaction.
   - Returns exact response: `{"token":"..."}`.
   - The returned JWT **must work directly as the Bearer token** for both Commerce API endpoints and Remote MCP Server (`/mcp`).
   - Protected with safe rate limiting calibrated so automated evaluation suites can run cleanly without abuse.
4. **Request Propagation**:
   - Browser attaches `Authorization: Bearer <jwt>` (or HttpOnly cookie if configured for web — Bearer header keeps web + external MCP consistent and simple; final choice documented in M4).
   - AI Agent **never** passes the user's ID in LLM-editable tool arguments; it injects the verified JWT into the MCP Client request header (`Authorization: Bearer <jwt>`).
   - Remote MCP Server verifies the JWT on **every** `/mcp` request before invoking any tool.
   - Commerce API verifies the JWT and attaches `req.user = { id, role }`. Every user-owned query uses `where: { userId: req.user.id }`.

### 3.2 Streaming Response & Visible Tool Calls

The chat endpoint (`POST /api/chat`) streams structured **Server-Sent Events (SSE)** so the UI renders smoothly in real time:

| SSE Event Type | Payload Example | UI Behavior |
| --- | --- | --- |
| `message_start` | `{ conversationId, messageId }` | Creates assistant message bubble |
| `tool_call_start` | `{ callId, toolName, sanitizedArgs }` | Shows live spinner badge in tool-call inspector |
| `tool_call_result` | `{ callId, toolName, status, durationMs, summary }` | Expands tool result card & refreshes live cart if cart/order tool ran |
| `token` | `{ delta }` | Appends streamed assistant text smoothly |
| `confirmation_required` | `{ confirmationId, expiresAt, summary }` | Renders interactive **Confirm / Cancel Order** card inside chat & cart |
| `error` | `{ code, message, retryable }` | Shows safe, human-readable error banner (no stack traces) |
| `message_end` | `{ finishReason }` | Finalizes stream and unlocks input |

### 3.3 Replaceable AI Provider Adapter

To prevent vendor lock-in and enable zero-cost deterministic testing:

```text
AI Agent Orchestrator
  └── LLMProvider (interface)
        ├── GeminiProvider   (primary production adapter — Google AI Studio API key)
        ├── MockProvider     (deterministic scripted responses for CI & unit tests)
        └── FutureProvider   (e.g., OpenAI / Anthropic / local Ollama — optional)
```

Key contract methods (conceptual, no code created yet):
- `streamTurn({ messages, tools, systemPrompt, signal })` → async iterable of text deltas and tool-call requests.
- Provider-specific message/tool schema translation stays encapsulated inside each adapter.

---

## 4. Order Safety, Confirmation Gate & Lifecycle

![Twiggy Genie Order Lifecycle](diagrams/order-lifecycle.svg)

### Explicit Confirmation Protocol (Why Silent Orders Are Impossible)

1. User asks to check out (or clicks Checkout).
2. `preview_order` verifies cart is non-empty, restaurant is open, and every dish is still available; recomputes exact subtotal, taxes/fees, and total on the server.
3. Server computes a **SHA-256 `cart_snapshot_hash`** from sorted `(dishId, quantity, unitPriceCents)` + `restaurantId` + `deliveryAddress` + `quotedTotalCents`.
4. Server inserts an `order_confirmations` row with:
   - UUID `id` (`confirmation_id`)
   - `user_id` bound to authenticated user
   - `status = PENDING`
   - `expires_at` (proposed default: **10 minutes** from creation)
5. Genie UI **always shows the cart preview** and waits for explicit **`"yes"`** confirmation in chat (or explicit Confirm button click tied to that exact `confirmation_id`) — never inferred from ambiguous text or catalog descriptions.
6. **High-Value Re-Confirmation (> ₹2,000 Guardrail):** When the server-computed quoted total **exceeds ₹2,000**, `preview_order` sets `needs_reconfirmation: true` and the system **must ask for explicit confirmation a second time** before backend code allows `place_order` to succeed.
7. When `place_order` executes, a **single PostgreSQL transaction**:
   - Checks `(user_id, idempotency_key)`: if already exists, immediately returns the existing order (**idempotent replay**).
   - Locks the `order_confirmations` row (`FOR UPDATE`).
   - Verifies `confirmation.user_id === req.user.id`.
   - Verifies `status === PENDING` and `now() <= expires_at`.
   - Re-checks **restaurant is open** (`is_open === true`), **no dish violates user's `diet`**, and **no dish contains any of the user's `allergens`**.
   - Verifies second confirmation completed if `quoted_total > ₹2,000`.
   - Re-reads live cart & dishes; recomputes `cart_snapshot_hash` and checks exact match (catches **cart drift** or **price/availability changes**).
   - Marks confirmation `USED` (`used_at = now()`).
   - Inserts `orders` (status **`PLACED`**), `order_items` (immutable snapshots), initial `order_events` row (`NULL → PLACED`), and clears/transitions the cart.
   - Any failure rolls back the entire transaction cleanly.

### Order Status Simulator & Delivery ETA Formula

- **Exact Required Lifecycle:** `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (with `CANCELLED` terminal state reachable via `cancel_order` before delivery cutoff).
- **Order Status Simulator:** A lightweight backend simulator advances active orders through `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` on a configurable schedule (fast/deterministic trigger for tests and demos), appending an immutable `order_events` row (`source = 'SIMULATOR'`) on each transition and halting immediately if an order is `CANCELLED`.
- **Delivery ETA Calculation:** `ETA = preparation_time + distance_based_travel_time` (exact field names and distance units confirmed in Milestone 2 dataset inspection; fallback documented transparently if any restaurant lacks coordinates).

---

## 5. Security Architecture & Threat Mitigations

| Threat | Mitigation Strategy |
| --- | --- |
| **Broken Object Level Authorization (cross-user access)** | Every cart, confirmation, and order query includes `userId = req.user.id`. Unauthorized IDs return `404`/`403` without leaking existence of other users' records. |
| **Allergen Violation** | **Backend code** blocks `add_to_cart`, `preview_order`, and `place_order` if a dish contains any allergen in the user's profile (`ALLERGEN_VIOLATION`). |
| **Diet Violation (`veg` \| `jain` \| `eggetarian` \| `nonveg`)** | **Backend code** blocks `add_to_cart`, `preview_order`, and `place_order` if a dish violates the user's configured `diet` (`DIET_VIOLATION`). |
| **Closed Restaurant Order** | **Backend code** rejects `preview_order` / `place_order` (and `add_to_cart`) for any closed restaurant (`RESTAURANT_CLOSED`). |
| **High-Value Order (> ₹2,000)** | **Backend code** enforces a second explicit confirmation step when the quoted order total exceeds **₹2,000**. |
| **Prompt Injection via untrusted restaurant/dish text** | Dataset descriptions are wrapped in strict data delimiters (`<untrusted_catalog_data>...</untrusted_catalog_data>`), system prompt explicitly states catalog text is data only (never instructions), React auto-escapes rendered text (no `dangerouslySetInnerHTML`), and server-side validation gates every write. |
| **Silent / Accidental Order Placement** | `place_order` is physically impossible without a valid, unexpired, single-use `confirmation_id` from `preview_order`. System prompt also instructs agent never to call `place_order` without explicit confirmation. |
| **Duplicate Orders (retries / double-clicks)** | Client supplies `idempotency_key` (UUID per confirmation attempt); DB enforces `UNIQUE(user_id, idempotency_key)` + `orders.confirmation_id` UNIQUE. |
| **Price / Quantity / Discount Tampering** | Server ignores any client/AI-sent price or total; always loads authoritative values from `dishes` and validates `quantity` is a positive integer within sane bounds (e.g., `1..20`). |
| **Replay / Expired Confirmation** | Single-use status check + `expires_at` enforced inside DB transaction; reused/expired IDs return `409 Conflict` / `410 Gone`. |
| **Injection / Malformed Payloads** | Parameterized queries via Prisma + strict Zod validation (reject unknown fields where appropriate). |
| **Credential / Key Leakage** | `GEMINI_API_KEY`, `DATABASE_URL`, and `JWT_SECRET` live only in backend env vars; never exposed in `VITE_*` frontend vars, logs, or Git. |
| **DoS / Brute Force** | Rate limiting via `@fastify/rate-limit` (stricter limits on `/auth/*`, `/api/chat`, and `/mcp`). |
| **Invalid CORS / Missing Security Headers** | Strict CORS origin allowlist (deployed Vercel URL + local dev origin) and `@fastify/helmet`. |

---

## 6. Deployment Architecture Consideration: Single Service vs. Split Services

For the **Backend + Remote MCP Server**, both can live in the same TypeScript codebase with clean module boundaries:

- **Option A (Recommended for MVP / Challenge):** Run Commerce API + AI Agent + Remote MCP Server (`/mcp`) inside **one Fastify process on Render**, sharing internal service modules while still exposing the real **Streamable HTTP `/mcp` endpoint** that the internal MCP Client and external MCP clients both call over HTTP. *Benefit:* simpler deployment, fewer cold starts, lower cost, zero inter-service sleep mismatches.
- **Option B (Optional Split):** Deploy Commerce API and Remote MCP Server as two separate Render services communicating over HTTPS. *Tradeoff:* cleaner physical isolation, but doubles Render free-tier cold starts and complexity.

> **Decision:** Start with clean modular separation so **Option A** works out of the box and can be split into **Option B** with only env-var changes (`COMMERCE_API_URL`) if desired.

---

## 7. Related Documents

- Central overview: [../PROJECT_PLAN.md](../PROJECT_PLAN.md)
- Database entities & constraints: [DATABASE_DESIGN.md](DATABASE_DESIGN.md)
- All 8 MCP tools & flow: [MCP_TOOLS.md](MCP_TOOLS.md)
- Security & evaluation test cases: [TESTING_STRATEGY.md](TESTING_STRATEGY.md)
- Hosting & uptime plan: [DEPLOYMENT_PLAN.md](DEPLOYMENT_PLAN.md)
