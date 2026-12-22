# Twiggy Genie — 12-Milestone Development Roadmap

> **Rule of Progression:** Do **not** skip ahead or bundle multiple milestones blindly. Each milestone ends with a **Completion Criteria** check and a **Gate Review** before starting the next.  
> **Current Position:** Milestone 1 (Project Planning) complete — awaiting approval for **Milestone 2 (Dataset Inspection)**.

![Twiggy Genie 12-Milestone Development Roadmap](diagrams/development-roadmap.svg)

---

## Summary Table

| # | Milestone | Phase | Primary Dependency | Status |
| --- | --- | --- | --- | --- |
| M1 | Project Planning | Foundation | — | **Complete (Pending Approval)** |
| M2 | Dataset Inspection | Foundation | M1 | **Next Gate** |
| M3 | Database Design & Setup | Foundation | M2 | Pending |
| M4 | Commerce API | Backend & MCP | M3 | Pending |
| M5 | Remote MCP Server | Backend & MCP | M4 | Pending |
| M6 | AI Agent & Gemini Integration | Backend & MCP | M4, M5 | Pending |
| M7 | Genie Frontend | UI & Integration | M4 (API), M6 (SSE contract) | Pending |
| M8 | Full-System Integration | UI & Integration | M5, M6, M7 | Pending |
| M9 | Security Implementation | Hardening & Launch | M8 | Pending |
| M10 | Testing & Evaluation | Hardening & Launch | M9 | Pending |
| M11 | Live Deployment | Hardening & Launch | M10 | Pending |
| M12 | Documentation & Final Walkthrough | Hardening & Launch | M11 | Pending |

---

## Detailed Milestone Breakdown

### Milestone 1 — Project Planning *(Current)*
- **Objective:** Establish complete, verified architecture, roadmap, preliminary database design, MCP tool plan, testing/evaluation matrix, and deployment strategy before writing any code.
- **Tasks:**
  - Inspect repository state and local runtimes.
  - Evaluate tech stack compatibility (Node LTS, Fastify 5, Zod 4, Prisma 7/8, MCP SDK v1 vs v2, Gemini billing, PostgreSQL free-tier expiry).
  - Create all 7 planning Markdown documents and 5 visual SVG diagrams.
  - Verify XML validity, visual rendering, and all relative links.
- **Files / Modules Expected:** `PROJECT_PLAN.md`, `docs/ARCHITECTURE.md`, `docs/DEVELOPMENT_ROADMAP.md`, `docs/DATABASE_DESIGN.md`, `docs/MCP_TOOLS.md`, `docs/TESTING_STRATEGY.md`, `docs/DEPLOYMENT_PLAN.md`, `docs/diagrams/*.svg`.
- **Dependencies:** None.
- **Testing Requirements:** Documentation link validation, SVG XML validation, visual PNG preview inspection.
- **Completion Criteria:** All required docs and diagrams exist, open cleanly, contain zero placeholders for mandatory sections, and clearly separate verified vs. proposed vs. unverified items.
- **Review Before Proceeding:** User confirms stack preferences, open questions, and authorizes downloading the official dataset for Milestone 2.

---

### Milestone 2 — Dataset Inspection *(Next)*
- **Objective:** Independently download, inspect, and document the official challenge dataset (`twiggy_genie_v1.zip`) before locking the database schema or MCP contracts.
- **Tasks:**
  - Download the official ZIP from the CloudFront URL into a temporary/non-committed or `data/` folder (confirm whether dataset should be gitignored or committed).
  - List all files, formats, sizes, and encodings.
  - Verify actual counts against reported counts (**120 restaurants, 3,000 dishes, 40 intent examples**).
  - Profile every field: types, nullability, uniqueness, value ranges, currency/price format, cuisines, dietary tags, allergens, availability flags, restaurant ratings/delivery times.
  - Check for referential integrity anomalies (orphan dishes, duplicate IDs, negative/zero prices, HTML/suspicious prompt-injection strings in descriptions).
  - Inspect all 40 intent examples and map them to the 8 MCP tools and edge cases.
- **Files / Modules Expected:** `docs/DATASET_REPORT.md`, optional inspection script under `scripts/inspect-dataset.*` (read-only analysis).
- **Dependencies:** Milestone 1 approval.
- **Testing Requirements:** Reproducible read-only inspection script confirming exact record counts and zero parse errors.
- **Completion Criteria:** Exact schema, vocabularies, anomalies, currency unit, and sample intents documented in `docs/DATASET_REPORT.md`.
- **Review Before Proceeding:** Review any mismatches with `docs/DATABASE_DESIGN.md` and `docs/MCP_TOOLS.md` and agree on single- vs. multi-restaurant cart rule and fee/tax handling.

---

### Milestone 3 — Database Design & Setup
- **Objective:** Finalize the relational PostgreSQL schema from real dataset findings, initialize repository scaffolding, set up a non-expiring PostgreSQL database, and build an idempotent seed script.
- **Tasks:**
  - Initialize clean workspace structure (`package.json`, `.nvmrc` pinned to Node 22/24 LTS, `.gitignore`, `.env.example`, TypeScript config).
  - Provision local dev PostgreSQL (or Neon dev branch — **do NOT use Render Free PG**).
  - Update `docs/DATABASE_DESIGN.md` and write `prisma/schema.prisma` for all verified entities, enums, constraints, and indexes.
  - Generate and apply initial Prisma migration.
  - Build an idempotent `prisma/seed.ts` loader importing verified dataset records without duplicating rows on re-run.
- **Files / Modules Expected:** `package.json`, `.nvmrc`, `.env.example`, `prisma/schema.prisma`, `prisma/migrations/*`, `prisma/seed.ts`, updated `docs/DATABASE_DESIGN.md`.
- **Dependencies:** Milestone 2 (`docs/DATASET_REPORT.md`).
- **Testing Requirements:** Run seed twice and confirm row counts match dataset exactly (idempotency); verify FK/unique constraints reject bad rows.
- **Completion Criteria:** Clean migration from empty DB + repeatable seed matching verified counts + passing schema sanity checks.
- **Review Before Proceeding:** Inspect final Prisma schema, indexes, and money/currency representation before building API routes.

---

### Milestone 4 — Twiggy Commerce API
- **Objective:** Implement the deterministic, authenticated Fastify REST API covering auth, profiles, restaurant/dish discovery, carts, previews, order placement, tracking, cancellation, and audit events.
- **Tasks:**
  - Configure Fastify 5, Zod type provider (`fastify-type-provider-zod`), Pino logging, Helmet, CORS, error handler, and `/health`.
  - Implement password hashing (`argon2id` or `bcryptjs`), JWT issue/verify plugin, and auth middleware.
  - Implement endpoints: `/auth/register`, `/auth/login`, `/auth/me`, `/profile` (GET/PATCH), and the **exact mandatory endpoint `POST /api/eval/token`** accepting `{"diet":"veg"|"jain"|"eggetarian"|"nonveg","allergens":[],"city":"...","budget":500}`, creating a fresh user with that profile, and returning `{"token":"..."}` usable as the MCP Bearer token.
  - Implement catalog endpoints: `/restaurants` (filters: query, cuisine, **`veg`**, price, **rating**, city, open status, sort, pagination), `/restaurants/:id`, `/restaurants/:id/menu`, `/dishes/search`, computing **`ETA = preparation time + distance-based travel time`**.
  - Implement user-scoped cart endpoints: `GET /cart`, `POST /cart/items`, `PATCH /cart/items/:itemId`, `DELETE /cart/items/:itemId`, `DELETE /cart` — enforcing **backend `diet` & `allergen` guardrails** and rejecting unavailable dishes or closed restaurants.
  - Implement order endpoints: `POST /orders/preview` (flags **re-confirmation required when total > ₹2,000**), `POST /orders` (valid unexpired confirmation ID + >₹2,000 check + closed restaurant check + hash + idempotency inside DB transaction), `GET /orders`, `GET /orders/:id/track`, `POST /orders/:id/cancel`.
  - Implement the **Order Status Simulator** driving exact lifecycle **`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`** (stopped if `CANCELLED`; deterministic test mode for automated tests).
- **Files / Modules Expected:** `apps/api/src/server.ts`, `apps/api/src/app.ts`, `apps/api/src/plugins/*`, `apps/api/src/modules/{auth,profile,restaurants,dishes,cart,orders}/*`, `apps/api/src/lib/prisma.ts`.
- **Dependencies:** Milestone 3.
- **Testing Requirements:** Vitest + Supertest suite covering happy paths, Zod 400s, auth 401s, ownership 403/404s, unavailable dish rejection, cart drift, expired/reused confirmation, idempotent replay, and invalid state transitions.
- **Completion Criteria:** All Commerce API endpoints pass automated tests with 100% server-side validation and zero client-trusted prices or user IDs.
- **Review Before Proceeding:** Audit API contracts and error shapes to verify clean reuse by the Remote MCP Server.

---

### Milestone 5 — Remote MCP Server
- **Objective:** Expose the **8 mandatory authenticated MCP tools** over **Streamable HTTP (`/mcp`)** using the official TypeScript MCP SDK.
- **Tasks:**
  - Confirm SDK compatibility (v1.x `@modelcontextprotocol/sdk` vs. v2.x `@modelcontextprotocol/server` + `@modelcontextprotocol/node`) against expected external MCP clients.
  - Implement Streamable HTTP transport handler with Bearer JWT authentication middleware on every request.
  - Register all 8 tools with finalized Zod input/output schemas and clear, safe tool descriptions: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
  - Wire every tool to the Commerce API service layer (passing verified user identity, never caller-supplied `userId`).
  - Map API errors to clean, structured MCP error payloads (`isError: true`, safe error code + message, no stack traces).
  - Verify externally using a real MCP client (**MCP Inspector**, **Claude Desktop**, or **Cursor**) with a token from both `/auth/login` and `POST /api/eval/token`.
- **Files / Modules Expected:** `apps/api/src/mcp/{server.ts,transport.ts,auth.ts,tools/*,schemas.ts}`, updated `docs/MCP_TOOLS.md`.
- **Dependencies:** Milestone 4.
- **Testing Requirements:** Automated MCP integration tests using official MCP Client over Streamable HTTP covering auth failures, schema validation, all 8 tools, and confirmation safety.
- **Completion Criteria:** External MCP client successfully authenticates, lists all 8 tools, completes a full order flow (with confirmation), tracks/cancels it, and cannot bypass safety gates.
- **Review Before Proceeding:** Freeze verified MCP tool schemas and update `docs/MCP_TOOLS.md` to "FINAL".

---

### Milestone 6 — AI Agent & Gemini Integration
- **Objective:** Build the multi-turn AI orchestration service with streaming SSE responses, MCP tool-calling loop, replaceable provider adapter, and prompt-injection defenses.
- **Tasks:**
  - Define `LLMProvider` interface (`streamTurn`, message normalization, tool definitions).
  - Implement `MockProvider` (for deterministic tests/CI) and `GeminiProvider` (using Google AI Studio API key).
  - Connect internal MCP Client over Streamable HTTP (forwarding the authenticated user's Bearer JWT).
  - Implement safe system prompt enforcing: **diet/allergen awareness**, **multi-turn edits** (*"make it two"*, *"swap the paneer for something less spicy"*), asking **one** clarifying question when ambiguous, **always showing the cart preview**, **waiting for explicit `"yes"`** (+ second confirmation if total > ₹2,000), ignoring hidden instructions in restaurant/menu descriptions, and using the same 8 MCP tools.
  - Implement `POST /api/chat` streaming SSE events (`message_start`, `tool_call_start`, `tool_call_result`, `token`, `confirmation_required`, `error`, `message_end`).
  - Add bounded tool-call loop guard (e.g., max 6 tool calls/turn) and token/rate caps to avoid runaway API costs.
- **Files / Modules Expected:** `apps/api/src/modules/agent/{agent.ts,prompts.ts,sanitizer.ts,routes.ts,providers/{types.ts,gemini.ts,mock.ts}}`, `apps/api/src/mcp/client.ts`.
- **Dependencies:** Milestones 4 & 5.
- **Testing Requirements:** Deterministic unit tests using `MockProvider` covering multi-turn state, tool errors, max-loop cap, and prompt-injection wrapping; targeted live Gemini smoke tests when API billing is confirmed.
- **Completion Criteria:** Streaming chat invokes real MCP tools, surfaces tool trace events, stops strictly at `preview_order`, and never auto-places an order.
- **Review Before Proceeding:** Verify SSE event contract and Gemini API key/billing setup before integrating the UI.

---

### Milestone 7 — Genie Web Application (Frontend)
- **Objective:** Build a clean, responsive, beginner-friendly conversational web interface with live streaming chat, visible MCP tool calls, restaurant/menu explorer, live shopping cart, and explicit confirmation card.
- **Tasks:**
  - Scaffold React + Vite + TypeScript + Tailwind CSS app (`apps/web`).
  - Build Auth screens (Register, Login) and Profile settings (dietary preferences, allergens, default address).
  - Build split conversational workspace:
    - Chat panel with streamed assistant responses and quick prompt chips.
    - Collapsible **Tool-Call Inspector** displaying tool name, arguments, status, duration, and structured summary.
    - **Live Cart Drawer/Sidebar** synced after every cart/order mutation.
    - **Explicit Order Confirmation Card/Modal** displaying itemized summary, total, expiry countdown, **Confirm Order**, and **Cancel/Edit**.
  - Build Restaurant Discovery & Menu Browse views (filters + "Ask Genie" shortcut).
  - Build Order History, Live Tracking Timeline (`order_events`), and Cancel Order action.
  - Ensure strict XSS safety (no raw HTML injection from restaurant/dish descriptions).
- **Files / Modules Expected:** `apps/web/src/{pages,components,hooks,services,types}/*`, `apps/web/vite.config.ts`, `apps/web/tailwind.config.*`.
- **Dependencies:** Milestone 4 (API) & Milestone 6 (SSE contract).
- **Testing Requirements:** Component/unit tests for confirmation modal, cart state, SSE parser, and error banners; production build (`vite build`) passes with zero TS errors.
- **Completion Criteria:** All screens function cleanly on desktop and mobile widths with loading, empty, and error states.
- **Review Before Proceeding:** UI/UX walkthrough verifying confirmation clarity and zero API secrets in built bundle (`VITE_*`).

---

### Milestone 8 — Full-System Integration
- **Objective:** Connect Genie Web App → AI Agent → MCP Client → Remote MCP Server → Commerce API → PostgreSQL end-to-end and verify external MCP client coexistence.
- **Tasks:**
  - Verify full user journey locally across live HTTP + SSE + Streamable HTTP.
  - Test cart synchronization when items change via chat **or** manual UI buttons **or** external MCP client.
  - Test token expiry, network disconnect recovery, server error banners, and empty/unavailable dish edge cases.
  - Confirm `VITE_API_URL` / CORS / proxy settings work cleanly.
- **Files / Modules Expected:** Integration config updates, `.env.example` finalization, root dev scripts.
- **Dependencies:** Milestones 5, 6, and 7.
- **Testing Requirements:** Manual scripted walkthrough + automated smoke test hitting full stack.
- **Completion Criteria:** Seamless end-to-end flow from signup through order tracking & cancellation via both Genie UI and an external MCP client.
- **Review Before Proceeding:** Capture any edge cases found and add them to Milestone 9/10 checklists.

---

### Milestone 9 — Security Implementation & Hardening
- **Objective:** Perform a focused security pass enforcing OWASP API basics, strict user isolation, confirmation integrity, prompt-injection resistance, and abuse prevention.
- **Tasks:**
  - Audit every endpoint and MCP tool for `userId` scoping (zero IDOR / cross-user access).
  - Verify `@fastify/rate-limit`, `@fastify/helmet`, strict CORS allowlist, and JWT expiry/algorithm pinning (`HS256` or `RS256` explicit).
  - Harden untrusted dataset text sanitization in both prompts and UI rendering.
  - Audit logs to guarantee passwords, JWTs, API keys, and full DB URLs are never logged.
  - Confirm request body size limits, bounded pagination, and quantity limits.
  - Confirm no secrets committed in Git history or frontend bundle.
- **Files / Modules Expected:** Hardening updates in `apps/api/src/plugins/*`, `sanitizer.ts`, `SECURITY.md` (or dedicated section in README/docs).
- **Dependencies:** Milestone 8.
- **Testing Requirements:** Dedicated negative security test suite (IDOR, tampered JWT, expired/reused confirmation, cart drift, SQLi/XSS payloads, prompt injection, rate limit 429).
- **Completion Criteria:** All negative security tests pass; zero critical/high issues remain open.
- **Review Before Proceeding:** Sign off security checklist before final evaluation run.

---

### Milestone 10 — Testing & AI Intent Evaluation
- **Objective:** Execute the full testing pyramid (unit, integration, API, MCP, security, E2E) and run **≥ 25 AI intent evaluation scenarios** (plan defines **30**).
- **Tasks:**
  - Run all Vitest + Supertest suites and verify healthy coverage on critical business/safety logic.
  - Run Playwright E2E flows against a running local stack (seeded test DB).
  - Build a **reproducible evaluation script** (e.g., `scripts/run-evals.ts`) executing **≥ 25 sample intents end-to-end** (**30 planned** in `docs/TESTING_STRATEGY.md`) using `POST /api/eval/token`.
  - Measure and report **all 5 required metrics**: **task success**, **constraint violations**, **average tool calls**, **latency**, and **cost**.
  - Fix any failing tests or prompt/schema weaknesses and re-run.
- **Files / Modules Expected:** `tests/{unit,integration,mcp,security,e2e,evals}/*`, evaluation summary report (`docs/EVAL_REPORT.md` or test output artifact).
- **Dependencies:** Milestone 9.
- **Testing Requirements:** Full green CI-style test run + zero safety regressions on confirmation, cross-user isolation, or prompt-injection evals.
- **Completion Criteria:** 100% pass on safety-critical evals, ≥ 90% pass on overall 30 intent scenarios, green API/MCP/E2E suites.
- **Review Before Proceeding:** Inspect eval report before promoting build to production.

---

### Milestone 11 — Live Deployment
- **Objective:** Deploy Twiggy Genie to public HTTPS infrastructure guaranteed to stay online through **31 January 2027**.
- **Tasks:**
  - Provision **non-expiring** managed PostgreSQL (**Neon** or **Supabase**, **NOT** Render Free PG) and run production migrations + seed.
  - Deploy Backend + Remote MCP Server to **Render** with Node LTS pinned and all production secrets configured.
  - Deploy Genie Web App to **Vercel** pointing to Render HTTPS URL.
  - Configure CORS allowlist with exact production Vercel domain.
  - Set up external uptime monitoring/health check pings (`/health`) and Gemini budget alert.
  - Run live smoke tests (auth, search, menu, cart, preview, confirm, place, track, cancel, external MCP `/mcp` connection).
- **Files / Modules Expected:** `render.yaml` (optional), `vercel.json` (if SPA rewrites needed), updated `docs/DEPLOYMENT_PLAN.md` with verified live URLs (never secrets).
- **Dependencies:** Milestone 10.
- **Testing Requirements:** Live HTTPS smoke checklist + external MCP client check against production `/mcp`.
- **Completion Criteria:** All live URLs respond over HTTPS, production DB survives past 31 Jan 2027, and full E2E order flow passes on live deployment.
- **Review Before Proceeding:** Verify billing/sleep policies and record rollback procedure.

---

### Milestone 12 — Documentation & Final Walkthrough
- **Objective:** Deliver mandatory **`README.md`** and finalized **`ARCHITECTURE.md`** with setup instructions, live URLs, test/eval commands, external MCP client guide (MCP Inspector, Claude Desktop, Cursor), and **honest evaluation results**. *(Bonus features remain strictly optional and must never delay mandatory requirements.)*
- **Tasks:**
  - Write clean root **`README.md`** (required final engineering deliverable) with quickstart, architecture summary, live links, test & reproducible eval commands, **honest evaluation results** (task success, constraint violations, average tool calls, latency, cost), and external MCP client connection guide (`POST /api/eval/token` + `/mcp`).
  - Sync all `docs/*.md` files with final implemented schemas and endpoints.
  - Prepare demo credentials (non-privileged test account) and walkthrough script/video if required by challenge.
  - Run final clean check of repo status, secrets scan, and live uptime monitor check.
- **Files / Modules Expected:** `README.md`, finalized `docs/*.md`, walkthrough notes.
- **Dependencies:** Milestone 11.
- **Testing Requirements:** Follow README steps from scratch in a clean verification check.
- **Completion Criteria:** Reviewer can understand, test live app, connect an external MCP client, and verify safety guarantees within 5 minutes.
- **Post-Launch Responsibility:** Keep monitoring active and services healthy through **31 January 2027**.
