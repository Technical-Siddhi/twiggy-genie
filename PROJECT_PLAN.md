# Twiggy Genie — Complete Project Plan

> **Status:** Milestone 3 (Database Design & Setup) complete (schema, migration SQL, idempotent seed, ETA helper, and tests ready; awaiting local/managed `DATABASE_URL` to apply migration & seed live).  
> **Repository:** `D:\Projects\twiggy-genie`  
> **Planning Date:** 22 December 2026  
> **Mandatory Live Availability Deadline:** Through **31 January 2027**  
> **Next Milestone:** Milestone 4 — Twiggy Commerce API *(gated behind your approval)*

---

## 1. Executive Summary & Project Objective

**Twiggy Genie** is an AI-powered food-ordering web application and remote **Model Context Protocol (MCP)** platform that lets users discover restaurants, explore menus, filter by dietary/allergen/budget constraints, manage a shopping cart, preview orders, explicitly confirm checkout, and track or cancel orders through natural language.

The system is intentionally divided into **three independently testable parts**:

1. **Twiggy Commerce API** — The deterministic backend source of truth (REST API + PostgreSQL) managing authentication, profiles, restaurants, dishes, carts, order previews, confirmations, order placement, tracking, cancellation, and audit events.
2. **Remote MCP Server** — Exposes **8 authenticated MCP tools** over **Streamable HTTP** (`/mcp`) so both the Genie AI Agent and external MCP clients (e.g., MCP Inspector, Claude Desktop, custom agents) can execute safe, user-scoped food-ordering workflows.
3. **Genie Web Application** — A conversational React frontend featuring streaming AI responses, visible MCP tool-call inspection, restaurant/menu browsing, a live shopping cart, and a mandatory **explicit confirmation gate** before any order can be placed.

> **Core Safety Principle:** AI reasons over user intent and selects MCP tools; **it never owns pricing, availability, permissions, confirmation state, or order persistence**. Every critical business and security rule is enforced deterministically on the backend.

---

## 2. Requirements Classification: Verified vs. Proposed vs. Unverified

To keep planning honest and unambiguous, every requirement in this project plan is tagged by its verification status:

| Category | Item | Status | Notes |
| --- | --- | --- | --- |
| **Auth & Eval Token** | Sign-up, login, user profile (`address`, `diet` ∈ `veg\|jain\|eggetarian\|nonveg`, `allergens`, `city`, default `budget`), user-owned carts/orders, and exact endpoint `POST /api/eval/token` returning `{"token":"..."}` usable as MCP Bearer token | **Challenge Requirement** | Accepts `{"diet":"veg"\|"jain"\|"eggetarian"\|"nonveg","allergens":[],"city":"...","budget":500}`; creates fresh user + profile. |
| **Commerce API** | Restaurant & menu search; cuisine, `veg`, price, and rating filters; **ETA = preparation time + distance-based travel time**; closed restaurants reject orders; **exact lifecycle `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`** driven by a **simulator** | **Challenge Requirement** | Exact distance/prep fields verified in M2; `CANCELLED` supports `cancel_order` outside the forward simulator path. |
| **MCP Server** | Remote Streamable HTTP at `/mcp`, Bearer token per user (incl. `/api/eval/token`), typed I/O schemas, exact 8 tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`; works with MCP Inspector, Claude Desktop, or Cursor | **Challenge Requirement** | `preview_order` returns confirmation ID; `place_order` requires valid, unexpired confirmation ID. Exact detailed I/O schemas verified in M2/M5. |
| **Genie Agent** | Uses the same MCP tools; multi-turn edits (*"make it two"*, *"swap the paneer for something less spicy"*); asks **one** clarifying question when ambiguous; always shows cart preview; waits for explicit `"yes"` before ordering; streaming replies & readable tool-call traces where feasible | **Challenge Requirement** | Must enforce backend guardrails regardless of prompt/LLM behavior. |
| **Backend Guardrails** | Never add dish containing user's allergen; never violate user's `diet`; **re-confirm when total > ₹2,000**; ignore instructions hidden in restaurant/menu descriptions; **all enforced in backend code, not only in the AI prompt** | **Challenge Requirement** | Hard-rejected in Commerce API & MCP server. |
| **Evaluations** | **≥ 25 sample intents end-to-end**; report **task success, constraint violations, average tool calls, latency, and cost**; reproducible evaluation script; **honest results included in `README.md`** | **Challenge Requirement** | Plan includes **30 scenarios** in [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md). |
| **Engineering & Docs** | Live deployment (through **31 January 2027**), `README.md` (required final deliverable), `ARCHITECTURE.md`, code quality, and tests | **Challenge Requirement** | Visual diagrams support docs; working features take priority. |
| **Bonus Features** | Extra enhancements (e.g., persistent chat history DB, Redis cache, OAuth 2.1, admin dashboard, split microservices) | **Optional (Bonus)** | Must **never** delay mandatory requirements. |
| **Dataset Counts** | 120 restaurants, 3,000 dishes, 40 intent examples | **Unverified (Reported)** | Reported in brief; must be independently verified in Milestone 2. |
| **Dataset Schema** | File formats, column names, currency units, distance/prep-time fields, dietary/allergen vocabularies, IDs, relationships | **Unverified** | Dataset ZIP has **not** been downloaded or inspected yet. |
| **MCP Protocol Era** | SDK v1.x (`2025-11-25`) vs. SDK v2.x (`2026-07-28`) compatibility for external evaluators | **Unverified** | Must verify client expectations before Milestone 5. |
| **Tech Stack** | React/Vite/TS/Tailwind, Node/Fastify, PostgreSQL/Prisma, Zod, JWT, Gemini adapter, Vitest/Supertest/Playwright | **Proposed Decision** | Evaluated in Section 4; pending your sign-off. |
| **Confirmation TTL** | 10-minute default expiry, single-use UUID, SHA-256 cart snapshot hash, idempotency key | **Proposed Decision** | Can be tuned if challenge spec prescribes a specific TTL. |
| **Hosting Providers** | Vercel (UI) + Render (API/MCP) + **Neon or Supabase PostgreSQL** (instead of Render Free PG) | **Proposed Decision** | Changed from Render Free PG due to verified 30-day expiry risk. |

---

## 3. Official Dataset Plan (Unverified)

- **Source URL:** `https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip?utm_source=chatgpt.com`
- **Reported Contents (not yet verified):**
  - 120 restaurants
  - 3,000 dishes
  - 40 intent examples
- **Milestone Gate Rule:** Do **not** finalize Prisma models, write database migrations, or lock final MCP tool input/output JSON schemas until **Milestone 2 (Dataset Inspection)** downloads and inspects every file in this archive.

---

## 4. Technology Stack Evaluation & Compatibility Check

All versions and compatibility notes below were checked against current (December 2026) ecosystem guidance:

| Layer | Proposed Technology | Purpose | Compatibility & Key Risk Notes (Dec 2026) | Verdict |
| --- | --- | --- | --- | --- |
| **Frontend** | React + Vite + TypeScript + Tailwind CSS | Fast SPA build, typed UI components, clean responsive chat + live cart UI | Mature, zero-conflict pairing. Deploys directly to Vercel as static assets. | **Approved (Proposed)** |
| **Runtime** | Node.js | Executes Fastify API, MCP Server, AI Agent, and build scripts | Local machine currently runs **Node.js `v25.8.2`** (non-LTS odd release). Prisma 7/8 targets LTS releases (`20.19+`, `22.12+`/`22.18+`, `24.0+`/`24.11+`, or `26+`). **Pin Node 22 LTS or 24 LTS** in `.nvmrc`, `package.json#engines`, and Render. | **Pin LTS Version** |
| **Backend** | Fastify 5 | High-performance, plugin-oriented HTTP server for REST API, SSE streaming, and `/mcp` host | Fastify 5 changed custom logger config (`loggerInstance`) and query semicolon parsing. Works smoothly with TypeScript and Prisma. | **Approved (Proposed)** |
| **Validation** | Zod (v4) + `fastify-type-provider-zod` (v7+) | Single source of truth for runtime request/response validation and TypeScript types | `fastify-type-provider-zod` v7+ supports Fastify 5 + Zod v4.2+. Note: check error classes (`ResponseSerializationError`) in global error handler. Also check compatibility with chosen MCP SDK version. | **Approved (Verify w/ MCP)** |
| **Database & ORM** | PostgreSQL + Prisma ORM (v7/v8) | Relational ACID database for orders/confirmations/audit logs + typed ORM & migrations | Supports `@prisma/adapter-pg` and Rust-free TS client. Register `onClose` hook to call `prisma.$disconnect()`. Configure connection pooling for serverless Postgres (Neon/Supabase). | **Approved (Proposed)** |
| **MCP** | Official TypeScript MCP SDK (Streamable HTTP) | Hosts Remote MCP Server (`/mcp`) and internal MCP Client | **Two active lines exist:** v1.x (`@modelcontextprotocol/sdk`, maintenance, spec up to `2025-11-25`, monolithic `StreamableHTTPServerTransport`, Zod v3.25+/v4 compat) vs. v2.x (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`, `@modelcontextprotocol/node`, spec `2026-07-28`, Standard Schema). Decide in M5 after checking evaluator client compatibility; keep `versionNegotiation` compatible. | **Approved (Verify SDK Era)** |
| **Auth** | JWT + Password Hashing (`argon2` or `bcryptjs`) | Stateless Bearer tokens for REST, SSE, and Remote MCP + safe credential storage | Prefer `argon2id` (native prebuild) or `bcryptjs` (pure JS, zero native build risk on Windows/Render). Short-lived access tokens signed with strong `JWT_SECRET`. | **Approved (Proposed)** |
| **AI Provider** | Gemini API via Replaceable Provider Adapter | Multi-turn reasoning, function/tool calling, and streaming chat responses | Wrap Gemini behind a small `LLMProvider` interface so tests can use a deterministic mock adapter and keys can be swapped anytime. **Billing note below!** | **Approved (Proposed)** |
| **Testing** | Vitest + Supertest + Playwright | Unit/integration tests, HTTP API tests, browser E2E tests | Call `await app.ready()` before passing `app.server` to Supertest (or pair with `fastify.inject()`). Configure Vitest Node environment for backend tests. | **Approved (Proposed)** |
| **Deployment** | Vercel + Render + Managed PostgreSQL | Public HTTPS frontend, persistent Node.js API/MCP server, managed relational DB | **Critical finding:** Render Free PostgreSQL expires **30 days** after creation (+14-day grace period, then deleted). Created on 22 Dec 2026, it would expire **21 Jan 2027 — before the 31 Jan 2027 deadline!** Use **Neon** (free, no time expiry) or **Supabase** (free, pauses after 7 days idle — add keepalive) or paid Render PG (\$6/mo). | **Adjust PG Provider** |

### Important Note: Gemini Consumer Subscription vs. Gemini API Credits

- **Do not assume** a consumer Gemini subscription automatically covers application API calls.
- **Verified billing behavior (Dec 2026):** The Gemini API (Google AI Studio / Cloud) runs on usage-based billing separate from consumer apps. While **Google AI Pro** (\$10/mo) and **Google AI Ultra** (\$40/\$100/mo) plans include monthly promotional API/Cloud credits, those credits are **not active automatically**: you must explicitly claim them in Google AI Studio using the same account, link a Google Cloud billing account, and complete a minimum prepaid activation deposit (~$5).
- Our **replaceable `LLMProvider` adapter** ensures development, automated tests, and CI run smoothly even with a mock/stub provider, reserving real API tokens for live demos and evaluation runs.

---

## 5. High-Level Architecture Overview

![Twiggy Genie System Architecture](docs/diagrams/system-architecture.svg)

Full architectural details, trust boundaries, streaming mechanics, authentication flow, and prompt-injection defenses are documented in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

---

## 6. Key Safety & Security Pillars

1. **Strict User Isolation:** `userId` is derived **exclusively** from the verified Bearer JWT (issued by `/auth/login` or `POST /api/eval/token`) — never from prompt text, tool arguments, URL parameters, or request bodies.
2. **Backend Diet & Allergen Guardrails:** `add_to_cart`, `preview_order`, and `place_order` reject any dish violating the user's `diet` (`veg` | `jain` | `eggetarian` | `nonveg`) or containing any of the user's `allergens` — enforced in backend code, **not** only in the AI prompt.
3. **Closed Restaurants Rejected:** Backend refuses to accept orders (and previews/additions as appropriate) for closed restaurants.
4. **Mandatory Confirmation & ₹2,000 Re-Confirmation Gate:** `preview_order` returns a user-bound, expiring, single-use `confirmation_id`. `place_order` requires that valid, unexpired confirmation ID + explicit `"yes"` (or UI confirmation). **When order total exceeds ₹2,000, the system requires asking for confirmation again before placing the order.**
5. **Idempotency & Duplicate Prevention:** Unique `(user_id, idempotency_key)` constraint ensures retries or double-clicks return the original order rather than duplicating it.
6. **Untrusted Data & Prompt-Injection Defense:** Hidden instructions inside restaurant or menu descriptions are ignored via data delimiting, UI escaping, and deterministic server-side validation.
7. **Exact Order Lifecycle + Simulator:** Forward order status follows **`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`**, driven by a backend **Order Status Simulator** and recorded in the immutable `order_events` audit trail.

---

## 7. Planning Documentation & Visual Diagrams Map

| File | Purpose | Embedded Diagrams |
| --- | --- | --- |
| [PROJECT_PLAN.md](PROJECT_PLAN.md) | Central executive plan, requirements classification, stack evaluation, risk register | `system-architecture.svg` |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Full system architecture, data flows, auth, streaming, security boundaries | `system-architecture.svg`, `order-lifecycle.svg` |
| [docs/DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md) | Detailed 12-milestone roadmap with tasks, tests, and gate criteria | `development-roadmap.svg` |
| [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) | Preliminary 10-entity PostgreSQL/Prisma design, constraints, indexes | `database-er-diagram.svg`, `order-lifecycle.svg` |
| [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md) | Remote MCP Server transport, auth, and draft specifications for all 8 tools | `mcp-tool-flow.svg` |
| [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md) | Test pyramid, tooling plan, and **30 AI intent evaluation scenarios** | — |
| [docs/DEPLOYMENT_PLAN.md](docs/DEPLOYMENT_PLAN.md) | Hosting topology, env vars, migrations, uptime strategy through 31 Jan 2027 | — |

### Visual Assets (`docs/diagrams/`)

- [docs/diagrams/system-architecture.svg](docs/diagrams/system-architecture.svg)
- [docs/diagrams/database-er-diagram.svg](docs/diagrams/database-er-diagram.svg)
- [docs/diagrams/mcp-tool-flow.svg](docs/diagrams/mcp-tool-flow.svg)
- [docs/diagrams/order-lifecycle.svg](docs/diagrams/order-lifecycle.svg)
- [docs/diagrams/development-roadmap.svg](docs/diagrams/development-roadmap.svg)

---

## 8. Risk Register

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| **Render Free PostgreSQL 30-day expiry** hits before 31 Jan 2027 | High (if chosen) | Critical | Use **Neon** (no time expiry) or **Supabase** (no expiry + keepalive ping) or paid Render PG. |
| **Render Free Web Service cold-starts** delay evaluator requests | High | Medium | Configure lightweight `/health` uptime monitor (note: keepalive behavior vs free-hour limits) and show friendly waking-up UI state. |
| **Dataset schema differs** from preliminary 10-table plan | Medium | High | Strict Milestone 2 gate: inspect real ZIP files before creating any Prisma schema or migration. |
| **MCP SDK v1 vs. v2 era mismatch** with external grading client | Medium | High | Verify evaluator MCP protocol version in M5; consider compatibility negotiation or pinning tested version. |
| **Gemini API key / billing not activated** | Medium | High | Check AI Studio billing setup early; use replaceable `LLMProvider` adapter + deterministic mock for dev/CI. |
| **Node.js v25 local vs. LTS production mismatch** | Medium | Medium | Pin Node 22 LTS or 24 LTS via `.nvmrc`, `engines`, and Render config. |
| **Prompt injection in restaurant/dish descriptions** | Medium | High | Data delimiting, tool allow-lists, explicit confirmation gate, and server-side validation of every write. |

---

## 9. Unresolved Questions (To Resolve During Milestone 2: Dataset Inspection)

1. What exact **currency unit** (expected INR / `₹`, given the `₹2,000` re-confirmation threshold and `budget: 500` eval token example) and numeric format (integers vs. floats, paise vs. rupees) does the dataset use?
2. Which exact dataset fields provide **preparation time** and **restaurant/user coordinates or distance** for computing `ETA = preparation time + distance-based travel time`? What travel speed/formula assumption should be used if coordinates are city-level only?
3. What exact dish/restaurant field values map cleanly to the 4 mandatory diets (**`veg`**, **`jain`**, **`eggetarian`**, **`nonveg`**) and the `allergens` list (and are there untagged dishes requiring conservative handling)?
4. Are there **single-restaurant carts** only (proposed default) or multi-restaurant carts?
5. Are delivery fees, taxes, or discounts present in the dataset, or simple flat/zero calculation?
6. Exact `cancel_order` cutoff within the mandatory lifecycle **`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`** *(proposed: cancellable from `PLACED` and `ACCEPTED`; blocked from `OUT_FOR_DELIVERY`, `DELIVERED`, `CANCELLED` — confirm `PREPARING` rule)*.
7. Exact MCP tool JSON input/output field names (beyond the 8 mandatory tool names and confirmation-ID contract) and expected MCP SDK protocol era (`v1.x` vs. `v2.x`).
8. Rate-limiting/abuse-control posture for `POST /api/eval/token` (must stay directly callable by evaluators without blocking legitimate fresh-user eval runs).

> **Required Final Deliverables Note:** `README.md` (with setup instructions, live links, MCP client config for MCP Inspector / Claude Desktop / Cursor, and **honest evaluation results**) and `ARCHITECTURE.md` are **mandatory** engineering deliverables. Optional bonus features must **never** delay mandatory requirements.

---

## 10. Milestone Progress Tracker

- [x] **Milestone 1 — Project Planning:** All 7 planning docs + 5 visual SVG diagrams created and audited against official India AI Open Round 2 challenge brief.
- [x] **Milestone 2 — Dataset Inspection:** Official archive downloaded (`87,361` bytes, SHA-256 verified), extracted under `data/extracted/twiggy_genie_v1/`, 100% inspected (**120** restaurants, **3,000** dishes, **40** intents, **8** prompt injections, **739** duplicate `(restaurant_id, name)` pairs, `spice_level` `0..5`, `price_band` `1..3`), documented in [docs/DATASET_REPORT.md](docs/DATASET_REPORT.md) + 3 dataset diagrams.
- [x] **Milestone 3 — Database Design & Setup:** Final Prisma 7 schema (`prisma/schema.prisma`), PostgreSQL migration SQL with CHECK constraints (`prisma/migrations/20261222000000_init/migration.sql`), idempotent seed script (`prisma/seed.ts`), ETA helper (`src/lib/eta.ts`), `.env.example`, Node 24 LTS pin (`.nvmrc`/`.node-version`), updated [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) & ER diagram, and verification tests (`tests/db-milestone3.test.ts`). *(Live DB migration/seed requires user-configured `DATABASE_URL` in `.env`.)*
- [ ] **Milestone 4 — Twiggy Commerce API** *(next after approval)*
