# Twiggy Genie

**AI-powered food ordering platform built with the Model Context Protocol (MCP), server-enforced dietary & allergen guardrails, streaming Gemini tool calls, and live simulated order tracking.**

Built for the **India AI Open Round 2 — Twiggy Genie AI Engineer Challenge**.

[![Live App](https://img.shields.io/badge/Live%20App-Vercel-000000?logo=vercel)](https://twiggy-genie-chi-sage.vercel.app)
[![Backend API](https://img.shields.io/badge/API%20%26%20MCP-Render-46E3B7?logo=render&logoColor=000)](https://twiggy-genie-api-qlj9.onrender.com/health)
[![Tests](https://img.shields.io/badge/Automated%20Tests-79%2F79%20Passing-15803D)](#testing--verification)
[![Intent Eval](https://img.shields.io/badge/Intent%20Eval-40%2F40%20Resumed-E85D04)](#intent-evaluation-results)
[![MCP Tools](https://img.shields.io/badge/MCP%20Tools-8%2F8%20Verified-1C1917)](#mcp-tools-reference)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=fff)](#technology-stack)
[![React](https://img.shields.io/badge/React-18%20%2B%20Vite%206-61DAFB?logo=react&logoColor=000)](#technology-stack)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon%20%2B%20Prisma%207-4169E1?logo=postgresql&logoColor=fff)](#technology-stack)

---

## Live Links

| Resource | URL |
| :--- | :--- |
| **Genie Web App (Frontend)** | https://twiggy-genie-chi-sage.vercel.app |
| **Commerce API & Health** | https://twiggy-genie-api-qlj9.onrender.com/health |
| **DB Readiness Check** | https://twiggy-genie-api-qlj9.onrender.com/health/ready |
| **Remote MCP Endpoint (Streamable HTTP)** | https://twiggy-genie-api-qlj9.onrender.com/mcp |
| **GitHub Repository** | https://github.com/Technical-Siddhi/twiggy-genie |

> **Cold-start note:** The backend runs on Render's free tier (Singapore), which spins down after idle periods. The first request after sleep may take ~30–50 seconds; the frontend preserves your login token and displays a retryable wake-up screen without duplicating orders.

---

## Problem & Solution

Food-ordering assistants must do more than chat fluently: a single hallucinated price, missed allergen, bypassed diet rule, prompt injection inside a menu description, or silent checkout breaks user trust.

**Twiggy Genie** separates AI reasoning from authoritative commerce logic:

1. **Twiggy Commerce API (Fastify + Prisma + PostgreSQL)** owns user auth, catalog filtering, ETA calculation, cart state, single-use confirmation snapshots, hard dietary/allergen/closed-restaurant/budget guardrails, and an automatic simulated order-status lifecycle (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).
2. **Remote MCP Server (`/mcp`, Streamable HTTP)** exposes the exact 8 mandatory tools with per-user Bearer JWT authentication and typed Zod schemas — usable equally by external MCP clients (MCP Inspector, Claude Desktop, Cursor, evaluators) and Genie itself.
3. **Genie Web App (React + Vite + Tailwind)** provides a responsive desktop 3-panel workspace and mobile drawers with SSE streaming replies, expandable MCP tool-call traces, live cart updates, explicit confirmation cards, and real-time order tracking.

---

## Screenshots

*All screenshots below were captured directly from the live production deployment (`https://twiggy-genie-chi-sage.vercel.app`) using an isolated temporary test account.*

| Authentication | Main Workspace (IST + Live MET Norway Weather) |
| :---: | :---: |
| ![Sign in screen](docs/screenshots/auth-signin.png) | ![Main Genie workspace](docs/screenshots/workspace-desktop.png) |

| Streaming Dish Recommendations | Expanded MCP Tool-Call Traces |
| :---: | :---: |
| ![Streaming chat dish cards](docs/screenshots/streaming-chat-dishes.png) | ![Expanded MCP tool traces](docs/screenshots/mcp-tool-traces.png) |

| Live Shopping Cart | Order Preview & Explicit Confirmation |
| :---: | :---: |
| ![Live cart panel](docs/screenshots/live-cart.png) | ![Order confirmation card](docs/screenshots/order-confirmation.png) |

| Order Receipt (`TG-2026-CD7117`) | Orders & Live Tracking (`PLACED`, Live SSE Connected) |
| :---: | :---: |
| ![Order receipt](docs/screenshots/order-receipt.png) | ![Orders and live tracking on PLACED with Live SSE](docs/screenshots/live-tracking-placed.png) |

> **Honest screenshot note:** The tracking screenshot above captures the order right after placement on **`PLACED`** with the green **`Live SSE`** indicator connected (and the **`Simulated delivery`** badge). Automated server-side SSE status progression through `PREPARING → OUT_FOR_DELIVERY → DELIVERED` was verified separately on live Render (`TG-2026-14D43F`, ~15 s per step).

<p align="center">
  <img src="docs/screenshots/mobile-360x800.png" alt="Mobile 360x800 responsive view" width="280" />
  <br />
  <em>Mobile responsive layout at 360×800 (zero horizontal overflow)</em>
</p>

---

## Features

### Mandatory Core Features

- [x] User registration, login, logout, and profile management (`city`, `address`, `diet`, `allergens`, `default_budget`)
- [x] Exact evaluation endpoint `POST /api/eval/token` issuing fresh isolated MCP-compatible Bearer JWTs
- [x] Restaurant discovery & menu search across **120 restaurants** and **3,000 dishes** in 6 Indian cities (original IDs `R001`–`R120`, `D0001`–`D3000` preserved)
- [x] Cuisine, `veg`, price, spice, rating, open-status, and allergen exclusion filters
- [x] Deterministic ETA calculation (`max(dish.prep_minutes) + haversine distance travel time`)
- [x] Per-user single-restaurant cart with add, quantity update, remove, and clear
- [x] Closed-restaurant order rejection (`409 RESTAURANT_CLOSED`)
- [x] Exact order lifecycle driven by simulator: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (plus `CANCELLED` only from `PLACED` or `ACCEPTED`)
- [x] Remote Streamable HTTP MCP server at `/mcp` with **8 exact authenticated tools**
- [x] Explicit order confirmation gate via expiring, single-use, user-bound, SHA-256 snapshot-hashed `confirmation_id`
- [x] Separate **second explicit confirmation** when order total exceeds **₹2,000**
- [x] Server-side diet (`veg`, `jain`, `eggetarian`, `nonveg`) and allergen hard blocks (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`)
- [x] Prompt-injection defense treating all restaurant/menu descriptions as untrusted data
- [x] Multi-turn Genie AI agent supporting edits (`"make it two"`, dish swaps), single clarifying questions, SSE streaming, and visible tool traces
- [x] Reproducible intent evaluation runner (`npm run eval`) tested across all **40 official intents**

### Implemented Bonus Features

- [x] **Persistent PostgreSQL conversation history** (restores after refresh/restarts, strict per-user isolation; opaque Gemini thought signatures stored server-side only)
- [x] **Group ordering** with **server-enforced** group diet mix, allergen exclusions, headcount, and total budget across REST, MCP, and Genie chat (visible **`Group rules active` / `Reset group`** control in Live Cart; solo `"under ₹X"` queries no longer overwrite group budgets)
- [x] **Gemini-independent cart preview & checkout** — Both the Live Cart **`Preview order to confirm`** button (direct `POST /api/orders/preview` + `reconfirm`/`placeOrder`) and preview-only chat requests (EN/HI/Hinglish fast path: **`view_cart` + `preview_order` only, `0` Gemini calls, `0` weather wait, `0` cart mutations**) stay functional even during AI `429 RATE_LIMITED` errors
- [x] **IST time-aware recommendations** (Breakfast, Lunch, Evening snacks, Dinner, Late-night bites)
- [x] **Weather-aware recommendations** using **Open-Meteo** with automatic **MET Norway (`api.met.no`)** fallback for cloud-IP `HTTP 429` resilience (30-min cache, attribution, never fabricates weather)
- [x] **English, Hindi (Devanagari), and Hinglish** conversation support
- [x] **Editable browser voice input** (`en-IN` / `hi-IN`) that **never auto-submits or auto-confirms orders**

### Optional Bonus Features Status

| Bonus Feature | Status | Details |
| :--- | :---: | :--- |
| Persistent PostgreSQL conversation history | **Implemented** | Restores across refresh/restarts; strict per-user isolation |
| Conversational group ordering (server-enforced) | **Implemented** | Persisted group diet/Jain/allergen/budget rules + `Reset group` UI |
| IST time-aware recommendations | **Implemented** | 5 meal periods (`Asia/Kolkata`) |
| Weather-aware recommendations | **Implemented** | Open-Meteo primary + **MET Norway (`api.met.no`)** fallback |
| Multilingual English / Hindi / Hinglish | **Implemented** | Verified live against `gemini-3.5-flash-lite` |
| Editable browser voice input (`en-IN` / `hi-IN`) | **Partial** | Works in unit & mocked Playwright tests; physical mic check manual |
| Speech output (TTS / `speechSynthesis`) | **Not implemented** | Optional bonus omitted intentionally |
| Shared-link collaborative group carts | **Not implemented** | Optional bonus omitted intentionally |
| Past-order-based preference mining | **Not implemented** | Optional bonus omitted intentionally |

---

## Technology Stack

| Layer | Technology | Role |
| :--- | :--- | :--- |
| **Frontend** | React 18, Vite 6, TypeScript 5.7, Tailwind CSS v4, Lucide Icons | Responsive SPA, SSE chat/tracking client, live cart, accessible drawers |
| **Backend & API** | Node.js 24 LTS, Fastify 5, Zod 4, `fastify-type-provider-zod` | Commerce API, auth, validation, rate limiting, SSE streaming, simulator |
| **MCP Server** | `@modelcontextprotocol/sdk` (Streamable HTTP) | Authenticated `/mcp` endpoint exposing 8 typed tools |
| **AI Orchestration** | `@google/genai` (`gemini-3.5-flash-lite`) via replaceable `LLMProvider` | Streaming function calling, bounded retries, tool-result compaction |
| **Database** | PostgreSQL (Neon `free_v3` Singapore) + Prisma ORM 7 (`@prisma/adapter-pg`) | 12 normalized tables, ACID transactions, CHECK & UNIQUE constraints |
| **Security** | JWT (`jsonwebtoken`), `bcryptjs`, `@fastify/helmet`, `@fastify/cors`, `@fastify/rate-limit` | Auth, ownership isolation, CSP/security headers, strict CORS allowlist |
| **Testing** | Vitest, React Testing Library, Playwright (isolated E2E), MCP Inspector v2 CLI | Unit, integration, live DB, MCP portability, and browser verification |
| **Deployment** | Vercel (Hobby), Render (Free, Singapore), Neon PostgreSQL (Free, Singapore) | Zero-cost public hosting with no 30-day DB expiry through 31 Jan 2027 |

---

## Architecture Overview

![Twiggy Genie System Architecture](docs/diagrams/system-architecture.svg)

See **[ARCHITECTURE.md](ARCHITECTURE.md)** for full details on trust boundaries, the 12 Prisma models, SSE hijack CORS handling, confirmation lifecycle, >₹2,000 reconfirmation, prompt-injection defense, token optimization, and trade-offs.

---

## Repository Structure

```text
twiggy-genie/
├── prisma/
│   ├── schema.prisma          # 12 PostgreSQL models & enums
│   ├── migrations/            # 3 reproducible Prisma migrations
│   └── seed.ts                # Idempotent cloud-safe bulk upsert seeder
├── src/
│   ├── app.ts                 # Fastify setup, Helmet, CORS, rate limit, routes
│   ├── server.ts              # Entry point (binds 0.0.0.0:PORT)
│   ├── lib/                   # config, db, eta, guardrails, errors, sanitize
│   ├── plugins/               # JWT auth preHandler & Bearer extractor
│   ├── mcp/                   # Streamable HTTP /mcp route & 8 typed MCP tools
│   └── modules/
│       ├── auth/              # register, login, me, profile, /api/eval/token
│       ├── catalog/           # restaurants, menus, dish search
│       ├── cart/              # single-restaurant cart + shared guardrails
│       ├── orders/            # preview, reconfirm, place, track, cancel, simulator
│       └── agent/             # GenieAgent, GeminiProvider, MockProvider, context,
│                              # persistent store, group guardrails, SSE routes
├── web/                       # React + Vite + Tailwind CSS SPA
│   ├── vercel.json            # SPA rewrite config (serves static assets first)
│   ├── .env.example           # VITE_API_BASE_URL template
│   └── src/                   # App, AuthContext, lib/api, components, tests
├── scripts/
│   └── eval-intents.ts        # Reproducible 40-intent evaluation runner (npm run eval)
├── tests/                     # 5 backend/DB/MCP/agent Vitest test suites (59 tests)
├── docs/
│   ├── screenshots/           # 9 genuine production screenshots
│   ├── diagrams/              # SVG architecture, ER, MCP flow & lifecycle diagrams
│   ├── AI_USAGE_LOG.md        # Verified AI-assisted engineering & checkpoint log
│   ├── EVAL_REPORT.md         # Full 36/40 -> 40/40 evaluation metrics
│   ├── DATASET_REPORT.md      # Structural & quality audit of the official dataset
│   └── ...                    # Supporting design, roadmap & deployment docs
├── ARCHITECTURE.md            # Deployed architecture & engineering trade-offs
├── render.yaml                # Render Free Blueprint (Singapore, Node 24)
└── .env.example               # Backend environment variable template
```

---

## Local Setup & Installation

### Prerequisites

- **Node.js 22.12+ or 24 LTS** (`.nvmrc` / `.node-version` pin `24.24.0`; `engines` requires `>=22.12.0 <25`)
- **PostgreSQL 17+** (local or managed Neon)
- **Google AI Studio API key** (`GEMINI_API_KEY`) for real Gemini responses (free tier works; do not assume a consumer Gemini subscription includes API credits)

### 1. Clone & install dependencies

```bash
git clone https://github.com/Technical-Siddhi/twiggy-genie.git
cd twiggy-genie
npm install
npm --prefix web install
```

### 2. Download & extract the official dataset (kept local — not committed)

```bash
mkdir -p data/raw data/extracted
curl -L "https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip" -o data/raw/twiggy_genie_v1.zip
unzip -o data/raw/twiggy_genie_v1.zip -d data/extracted
```

> Dataset redistribution permission is unclear, so `data/` is excluded in `.gitignore`. Keep it locally only. See [docs/DATASET_REPORT.md](docs/DATASET_REPORT.md) for the verified schema audit (`120` restaurants, `3,000` dishes, `40` intents, `9` closed restaurants, `739` duplicate `(restaurant_id, name)` pairs, `8` prompt-injected descriptions).

### 3. Configure environment variables

Copy [.env.example](.env.example) to `.env` and fill in your local PostgreSQL and Gemini values:

```bash
cp .env.example .env
```

For the frontend, copy [web/.env.example](web/.env.example) to `web/.env` (leave `VITE_API_BASE_URL` blank in local dev to use the Vite proxy to `http://127.0.0.1:3000`, or set it to your deployed API URL for production builds).

| Variable | Scope | Required | Notes |
| :--- | :--- | :---: | :--- |
| `DATABASE_URL` | Backend | Yes | Pooled PostgreSQL URL (`sslmode=require` on cloud) |
| `DIRECT_URL` | Backend / CLI | Migrations | Direct non-pooled URL for `prisma migrate deploy` |
| `JWT_SECRET` | Backend | Prod (32+ chars) | CSPRNG secret (`generateValue: true` on Render) |
| `CORS_ORIGIN` | Backend | Yes | Comma-separated allowlist (e.g., `http://localhost:5173`) |
| `LLM_PROVIDER` | Backend | Yes | `gemini` (production) or `mock` (automated tests only) |
| `GEMINI_API_KEY` | Backend | For Gemini | Server-side only — never expose in `VITE_*` |
| `GEMINI_MODEL` | Backend | Optional | Defaults to `gemini-3.5-flash-lite` |
| `VITE_API_BASE_URL` | Frontend | Prod | Public HTTPS backend origin (not secret) |

### 4. Migrate & seed PostgreSQL

```bash
npm run prisma:generate
npm run prisma:migrate:deploy
npm run db:seed
# Idempotent: running seed again keeps exact 120 restaurants & 3,000 dishes
npm run db:seed
```

### 5. Run locally

```bash
# Terminal 1 — Backend API + /mcp (http://127.0.0.1:3000)
npm run dev

# Terminal 2 — Genie Web App (http://127.0.0.1:5173)
npm run dev:web
```

---

## Commerce API Reference

All `/api/*` endpoints except `/api/auth/register`, `/api/auth/login`, and `/api/eval/token` require `Authorization: Bearer <jwt>`.

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/health` | Fast liveness probe (`status`, `uptime_seconds`, `timestamp`) |
| `GET` | `/health/ready` | Database connectivity probe (`SELECT 1`) |
| `POST` | `/api/auth/register` | Create user, profile, and empty cart |
| `POST` | `/api/auth/login` | Authenticate user and return `{ token, user }` |
| `GET` | `/api/auth/me` | Return authenticated user and profile |
| `POST` | `/api/eval/token` | **Challenge endpoint:** `{ diet, allergens, city, budget }` → fresh user + `{ token }` |
| `GET` / `PATCH` | `/api/profile` | Read or update `address`, `city`, `diet`, `allergens`, `default_budget` |
| `GET` | `/api/restaurants` | Filter by `city`, `cuisine`, `veg`, `price_band`, `max_price`, `min_rating`, `is_open`, `eta` |
| `GET` | `/api/restaurants/:id` | Restaurant details (sanitized untrusted description) |
| `GET` | `/api/restaurants/:id/menu` | Dishes with diet, spice, allergen, price, and prep metadata |
| `GET` | `/api/dishes/search` | Cross-restaurant dish search with safety filters |
| `GET` / `DELETE` | `/api/cart` | View or clear user's cart |
| `POST` | `/api/cart/items` | Add dish (enforces closed restaurant, single-restaurant, diet, allergen & group rules) |
| `PATCH` / `DELETE` | `/api/cart/items/:itemId` | Update quantity or remove cart item |
| `POST` | `/api/orders/preview` | Validate cart, compute SHA-256 snapshot hash, issue expiring `confirmation_id` |
| `POST` | `/api/orders/confirmations/:confirmationId/reconfirm` | Second explicit confirmation when total **> ₹2,000** |
| `POST` | `/api/orders` | Atomically place order with `confirmation_id` + `idempotency_key` |
| `GET` | `/api/orders` | List authenticated user's orders |
| `GET` | `/api/orders/:id/track` | Current order status, items, and status event timeline |
| `GET` | `/api/orders/:id/events` | Authenticated **SSE** live status stream (`snapshot` + `status_update`) |
| `POST` | `/api/orders/:id/cancel` | Cancel order (allowed only in `PLACED` or `ACCEPTED`) |
| `POST` | `/api/chat` | Authenticated **SSE** streaming Genie agent turn |
| `GET` | `/api/recommendations/context` | IST meal period + Open-Meteo/MET Norway weather + open catalog picks |
| `GET` | `/api/conversations` | List user's persisted conversations |
| `GET` / `DELETE` | `/api/conversations/:id` | Read or delete an owned conversation |
| `POST` | `/api/conversations/:id/group/reset` | Reset group constraints for one conversation |
| `GET` / `DELETE` | `/api/group-mode` | Inspect or clear active group-ordering constraints |

---

## MCP Tools Reference

**Endpoint:** `https://twiggy-genie-api-qlj9.onrender.com/mcp` (Streamable HTTP, `Authorization: Bearer <jwt>` required on every request).  
No tool accepts a caller-controlled `user_id` — identity is derived exclusively from the verified JWT.

| # | Exact Tool Name | Purpose |
| :---: | :--- | :--- |
| 1 | `search_restaurants` | Filter restaurants by city, cuisine, veg/jain, price band, dish price, spice, rating, open status, allergens, and ETA |
| 2 | `get_menu` | Retrieve a restaurant's menu with sanitized catalog descriptions and dish metadata |
| 3 | `add_to_cart` | Add, set quantity, or remove dishes while enforcing diet, allergen, closed-restaurant, single-restaurant, and group rules |
| 4 | `view_cart` | View the authenticated user's current cart, totals, warnings, and ETA |
| 5 | `preview_order` | Server-validate cart and return an expiring, user-bound, single-use `confirmation_id` (`needs_reconfirmation` if `> ₹2,000`) |
| 6 | `place_order` | Place order inside a DB transaction requiring valid `confirmation_id` (plus second confirmation if `> ₹2,000`) |
| 7 | `track_order` | Fetch order status (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` / `CANCELLED`) and event timeline |
| 8 | `cancel_order` | Cancel an owned order if status is `PLACED` or `ACCEPTED` |

### Connect with Official MCP Inspector

1. Issue a fresh isolated evaluation token:
   ```bash
   curl -sS -X POST https://twiggy-genie-api-qlj9.onrender.com/api/eval/token \
     -H "Content-Type: application/json" \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
   ```
2. Launch MCP Inspector locally:
   ```bash
   npx @modelcontextprotocol/inspector
   ```
3. Choose **Transport:** `Streamable HTTP`, **URL:** `https://twiggy-genie-api-qlj9.onrender.com/mcp`, **Header:** `Authorization: Bearer <TOKEN>`.
4. Click **Connect → List Tools** to inspect and invoke all 8 tools.

### Connect with Claude Desktop / Cursor

Remote MCP clients supporting Streamable HTTP with Bearer headers can register:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://twiggy-genie-api-qlj9.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TWIGGY_GENIE_JWT>"
      }
    }
  }
}
```

*(For clients requiring a stdio bridge, wrap with `mcp-remote` pointing at the same URL and `Authorization` header.)*

---

## Security & Guardrails

Every safety rule is enforced **in backend code** — never solely in the AI prompt:

- **Per-user isolation:** All cart, confirmation, order, and conversation queries scope strictly to the JWT subject (`sub`); cross-user lookups return `404`.
- **Diet & allergen hard blocks:** Adding, previewing, or placing dishes violating `veg`/`jain`/`eggetarian`/`nonveg` or any profile allergen fails with `422 DIET_VIOLATION` / `422 ALLERGEN_VIOLATION`.
- **Group-order guardrails:** Active group constraints (diet mix, allergens, headcount, budget) are persisted in PostgreSQL and enforced consistently across REST, MCP, and agent flows until explicitly reset.
- **Closed-restaurant block:** `409 RESTAURANT_CLOSED`.
- **Order confirmation gate:** Expiring (10 min), single-use, SHA-256 snapshot-hashed `confirmation_id`; cart changes invalidate stale IDs (`409 CONFIRMATION_INVALID`), expired IDs return `410 CONFIRMATION_EXPIRED`, and duplicate `idempotency_key` replays safely return the original order.
- **High-value double confirmation:** Orders exceeding **₹2,000** require a separate second explicit confirmation (`409 HIGH_VALUE_RECONFIRM_REQUIRED`).
- **Prompt-injection defense:** Untrusted restaurant descriptions are sanitized and delimited as data only; all 8 injected dataset restaurants (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are covered by automated regression tests.

---

## Testing & Verification

### Automated Test Suites (`79/79` Passing)

```bash
npm run test:all        # 59 backend/DB/MCP/agent + 20 React frontend tests
npm run typecheck       # Backend TypeScript check
npm --prefix web run typecheck
npm run build           # Prisma generate + server build + frontend prod build
```

### Intent Evaluation Results

Reproducible runner: [scripts/eval-intents.ts](scripts/eval-intents.ts) — full report in [docs/EVAL_REPORT.md](docs/EVAL_REPORT.md).

> *Note: These are self-run benchmark measurements against the 40 public sample intents, **not** an official challenge judging score.*

| Metric | Initial Run | Final Resumed Run |
| :--- | ---: | ---: |
| Model | `gemini-3.5-flash-lite` | `gemini-3.5-flash-lite` |
| Total Official Intents | 40 | 40 |
| **Passed** | **36 (90.0%)** | **40 (100.0%)** |
| Upstream `429 RATE_LIMITED` errors | 4 (`#19`, `#20`, `#29`, `#30`) | **0** |
| Dietary / Allergen / Budget / Unauthorized Order Violations | **0 / 0 / 0 / 0** | **0 / 0 / 0 / 0** |
| Avg MCP Tool Calls / Intent | 4.17 | 4.40 |
| Avg / p95 Latency | 13,595 ms / 40,722 ms | 15,059 ms / 40,722 ms |
| Measured Total Tokens (In / Out) | 435,381 (428,967 / 6,414) | 508,948 (501,901 / 7,047) |
| Estimated Paid-Equivalent Cost *(published rates)* | ~$0.145 USD (`$0.144725`) | ~$0.168 USD (`$0.168188`) |

### Production Verification Summary (`4d9538e`)

- **Vercel frontend & SPA routes:** `/`, `/orders`, `/chat`, `/login` return `HTTP 200`; bundle embeds Render URL with zero localhost/secrets.
- **Render backend & Neon DB:** `/health` `200`, `/health/ready` `200` (`database: "connected"`), `120` restaurants, `3,000` dishes, `0` leftover test accounts.
- **CORS & SSE fix:** Verified allowed Vercel origin passes on both regular REST and hijacked SSE (`/api/chat`, `/api/orders/:id/events`); `https://evil.example.com` is rejected (`null`).
- **Official MCP Inspector v2 CLI (`--cli --strict`):** `8/8` tools listed with zero schema portability errors and all 8 tool calls exited `0` (`PLACED → PLACED → CANCELLED`).
- **Live Playwright E2E (isolated Chromium):** `0` console errors, `0` failed requests; desktop sign-in/register, live MET Norway weather pill (`23.3°C Partly cloudy`), real Gemini streaming (`9,431 ms`), expanded tool traces, cart (`₹286 → ₹572`), preview/confirm/receipt, persistent conversations, `Logout → Login`, and mobile `390×844` / `360×800` (zero horizontal overflow) all passed.
- **Hindi Devanagari & Hinglish:** Both passed live against `gemini-3.5-flash-lite` respecting diet, allergen, budget, and no-unauthorized-order rules.
- **Confirmation expiry:** Live Render returned `HTTP 410 CONFIRMATION_EXPIRED` when tested against an isolated test row whose `expires_at` was accelerated `-2 min`.
- **Server-side SSE simulation:** Verified `TG-2026-14D43F` advancing automatically through `PREPARING → OUT_FOR_DELIVERY → DELIVERED` (~15 s/step).

---

## Try It Yourself

No shared demo credentials are hardcoded for production security. To try the live app:

1. Open **https://twiggy-genie-chi-sage.vercel.app** in an incognito window.
2. Click **Create account**, choose any city, diet, allergens, and budget, and submit.
3. Try prompts such as:
   - *"Find top 2 open vegetarian dishes under ₹300 in Bengaluru without peanuts."*
   - *"Order dinner for 4 under ₹1,200: 2 veg, 1 Jain, 1 peanut allergy."*
   - *"Kuch spicy veg dish suggest karo under ₹250, order mat lagana."*
   - *"make it two"* → preview → click **Yes, place order** → **Track live**.

---

## Known Limitations & Honest Notes

1. **Physical microphone testing:** Voice input (`en-IN` / `hi-IN`, permission-denied notice, editable transcript, never auto-submitting) passed unit and mocked Playwright tests; **physical hardware microphone capture remains pending manual verification**.
2. **Browser live-tracking progression screenshot:** `docs/screenshots/live-tracking-placed.png` shows the order right after placement on **`PLACED`** with **`Live SSE`** connected. The Playwright script exited early because the page subtitle contains the lifecycle text (`PLACED → ACCEPTED → ...`). Full status progression (`PREPARING → OUT_FOR_DELIVERY → DELIVERED`) was verified separately via live SSE API stream (`TG-2026-14D43F`).
3. **Confirmation expiry method:** Live expiry was verified by backdating `expires_at` `-2 min` on a single isolated test row in Neon rather than idling 10 real minutes.
4. **Free-tier constraints:** Render sleeps after idle periods (~30–50 s cold start); Open-Meteo rate-limits Render's shared egress IP (mitigated automatically by **MET Norway** fallback + 30-min cache); Gemini free tier may return `429` under heavy bursts (handled gracefully with bounded retries and `RATE_LIMITED` responses).
5. **Catalog allergens & ETA:** Allergen safety reflects labels present in the dataset only; for severe allergies, confirm directly with the restaurant. Delivery ETA uses deterministic haversine travel estimation (no live traffic claim). Orders are simulated — no real payments or deliveries occur.

---

## Supporting Documentation

- **[ARCHITECTURE.md](ARCHITECTURE.md)** — Deployed system architecture, data model, security & trade-offs
- **[docs/AI_USAGE_LOG.md](docs/AI_USAGE_LOG.md)** — Verified AI-assisted engineering workflow & 12 Git checkpoints
- **[docs/EVAL_REPORT.md](docs/EVAL_REPORT.md)** — Official 40-intent evaluation report
- **[docs/DATASET_REPORT.md](docs/DATASET_REPORT.md)** — Complete dataset audit (`120` restaurants, `3,000` dishes, `40` intents)
- **[docs/MCP_TOOLS.md](docs/MCP_TOOLS.md)** — MCP tool design & flow
- **[docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md)** — Schema & constraint rationale
- **[docs/DEPLOYMENT_PLAN.md](docs/DEPLOYMENT_PLAN.md)** — Hosting & free-tier availability plan through 31 Jan 2027
- **[docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md)** — Automated, guardrail & E2E testing plan
