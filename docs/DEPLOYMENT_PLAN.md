# Twiggy Genie — Deployment & Operations Plan

> **Mandatory Availability Window:** Live deployment must remain reachable and working smoothly through **31 January 2027**.  
> **Planning Date:** 22 December 2026 (40 days remaining until deadline).

---

## 1. Critical Hosting Verification (December 2026)

| Component | Recommended Provider | Cost Tier | Crucial Constraint / Risk Check |
| --- | --- | --- | --- |
| **Genie Web App (Frontend)** | **Vercel** | Hobby (Free) | Serves static Vite SPA build over global HTTPS CDN. No sleep expiry. Add SPA rewrite rule (`vercel.json`) for client-side routes. |
| **Commerce API + AI Agent + Remote MCP (`/mcp`)** | **Render** Web Service | Free or Starter (\$7/mo) | **Pin Node.js 22 LTS or 24 LTS** (do not deploy Node 25). Note: Render Free Web Services **spin down after inactivity** (~30–60s cold start). Keep `/health` fast and consider an external uptime monitor or Starter tier if zero cold-start latency is desired during judging. |
| **Managed PostgreSQL** | **Neon** *(primary pick)* or **Supabase** *(alt)* — **NOT Render Free PG** | Free (permanent) | **CRITICAL FINDING:** Render Free PostgreSQL **expires exactly 30 days after creation** (+14-day grace period, then permanently deleted). Created on 22 Dec 2026, it would expire on **21 Jan 2027 — 10 days before the 31 Jan 2027 deadline!** Neon has **no time expiry** (scales to zero, ~0.5–1 GB free). Supabase has **no time expiry** (pauses after 7 days zero traffic — mitigated by periodic health ping). Paid Render PG (\$6/mo) is also a safe fallback if preferred. |
| **LLM API** | **Google AI Studio (Gemini API)** | Pay-as-you-go / claimed credits | Consumer Google AI Pro/Ultra subscriptions do **not** automatically activate API billing. Confirm billing/credits are linked in AI Studio and set a **monthly budget alert**. |

---

## 2. Deployment Topology

```text
Internet (HTTPS)
  ├── https://<app>.vercel.app          → Vercel (React/Vite Genie Web App)
  │       │
  │       ├── REST + JWT (HTTPS)        → https://<api>.onrender.com/api/*
  │       └── SSE Chat Stream (HTTPS)   → https://<api>.onrender.com/api/chat
  │
  ├── External MCP Clients (HTTPS)      → https://<api>.onrender.com/mcp
  │       (Streamable HTTP + Bearer JWT)
  │
  └── Render Node.js LTS Service
          ├── PostgreSQL (TLS + Pool)   → Neon / Supabase Managed DB
          └── Gemini API (HTTPS)        → Google AI Studio (server-side key only)
```

---

## 3. Environment Variables Inventory

> **Security Rule:** Commit **only** `.env.example` with empty/placeholder values. Never commit real secrets, API keys, or production `DATABASE_URL` strings. Frontend variables prefixed with `VITE_` are **publicly visible** in the browser bundle.

### Backend (`apps/api` on Render)

| Variable | Required | Example / Format | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | Yes | `production` | Enables secure production defaults & logging |
| `PORT` | Yes | `10000` *(Render-provided)* | HTTP bind port |
| `DATABASE_URL` | Yes | `postgresql://...?sslmode=require` | Pooled Neon/Supabase connection URL |
| `DIRECT_URL` | Recommended | `postgresql://...?sslmode=require` | Direct non-pooled URL for Prisma migrations |
| `JWT_SECRET` | Yes | 64+ char CSPRNG hex string | Signs & verifies JWT Bearer tokens |
| `JWT_EXPIRES_IN` | Yes | `1h` *(or challenge-appropriate)* | Token TTL |
| `CORS_ORIGIN` | Yes | `https://<app>.vercel.app` | Strict comma-separated allowlist |
| `LLM_PROVIDER` | Yes | `gemini` *(or `mock` for CI)* | Selects replaceable adapter |
| `GEMINI_API_KEY` | Yes (if `gemini`) | *(secret from AI Studio)* | Server-side LLM authentication |
| `GEMINI_MODEL` | Yes | *(verified active model ID)* | Configurable model without code changes |
| `CONFIRMATION_TTL_MINUTES` | Yes | `10` | Expiry window for `order_confirmations` |
| `HIGH_VALUE_RECONFIRM_THRESHOLD` | Yes | `2000` | INR threshold requiring second explicit confirmation (`> ₹2,000`) |
| `ORDER_SIMULATOR_INTERVAL_MS` | Optional | `15000` | Step interval for `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` |
| `MCP_PUBLIC_URL` | Optional | `https://<api>.onrender.com/mcp` | Reference URL for internal client & docs |
| `RATE_LIMIT_MAX` | Optional | `60` | Default requests/min baseline |
| `LOG_LEVEL` | Optional | `info` | Pino structured log level |

### Frontend (`apps/web` on Vercel)

| Variable | Required | Example / Format | Purpose |
| --- | --- | --- | --- |
| `VITE_API_BASE_URL` | Yes | `https://<api>.onrender.com` | Backend HTTPS origin (public, NOT secret) |

---

## 4. Database Migrations & Seeding Workflow

1. **Test locally first** on a clean empty database: `prisma migrate deploy` → `seed` → run `seed` a **second time** to prove idempotency.
2. **Production migration command** (executed safely via Render pre-deploy/build hook or controlled release step using `DIRECT_URL`):
   - `prisma generate`
   - `prisma migrate deploy` *(never `prisma migrate dev` or `prisma db push --force-reset` in production!)*
3. **Production seed:** Run idempotent dataset seed script once after initial migration; verify exact row counts match `docs/DATASET_REPORT.md`.
4. **Never overwrite user data** if re-running seed (upsert restaurants/dishes by `external_id`; never truncate `users`, `carts`, or `orders`).

---

## 5. Health Checks, Monitoring & Keepalive Strategy (Through 31 Jan 2027)

- **`GET /health`**: Fast liveness endpoint returning `{ status: "ok", uptime, timestamp }` (checks no LLM tokens).
- **`GET /health/ready`**: Readiness endpoint running a lightweight `SELECT 1` against PostgreSQL (catches DB disconnects/pauses).
- **External Uptime Monitor (Free, e.g., UptimeRobot or Better Stack):**
  - Ping `https://<api>.onrender.com/health` every 5–14 minutes *(prevents Supabase 7-day inactivity pause if Supabase is chosen, and alerts immediately via email on any 5xx/timeout)*.
  - Ping `https://<app>.vercel.app` daily to confirm frontend availability.
- **Structured Logging & Redaction:** Pino logs request ID, route, latency, status, MCP tool name, and safe error code. Explicitly redact `authorization`, `password`, `token`, `cookie`, and `GEMINI_API_KEY`.
- **LLM Spend Protection:** Enable per-user rate limit on `/api/chat` + bounded tool-call loop + Google Cloud billing budget alert.

---

## 6. Post-Deployment Live Verification Checklist (Milestone 11)

- [ ] `https://<app>.vercel.app` loads cleanly over HTTPS with zero console errors or mixed-content warnings.
- [ ] `https://<api>.onrender.com/health` and `/health/ready` both return `200 OK`.
- [ ] Register a fresh test user, log in, update dietary/allergen profile preferences.
- [ ] Browse restaurants & menus with filters; confirm counts match Milestone 2 verified dataset.
- [ ] Chat with Genie: confirm streamed tokens + visible tool-call inspector + live cart updates.
- [ ] Ask Genie to "place order now": confirm it **stops at `preview_order`** and shows Confirmation Card.
- [ ] `POST /api/eval/token` accepts `{"diet":"veg","allergens":[],"city":"...","budget":500}`, creates a fresh user with that profile, and returns `{"token":"..."}` accepted by `/mcp`.
- [ ] Click Confirm: verify order created (`PLACED`), simulator advances **`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`**, and double-click does **not** duplicate.
- [ ] Cancel a `PLACED`/`ACCEPTED` order; confirm status `CANCELLED` + audit event recorded + simulator halted.
- [ ] Verify backend rejects an allergen dish, a diet violation, a closed restaurant order, and enforces second confirmation when total **> ₹2,000**.
- [ ] Connect a real external MCP client (**MCP Inspector**, **Claude Desktop**, or **Cursor**) to `https://<api>.onrender.com/mcp` with Bearer JWT; verify `tools/list` returns exactly 8 tools and unauthorized request returns `401`.
- [ ] Confirm `DATABASE_URL` provider dashboard shows **no expiration date before 31 January 2027**.

---

## 7. Backup & Rollback Plan

- **Code Rollback:** Vercel supports instant 1-click rollback to any previous deployment; Render supports redeploying the previous Git commit.
- **Schema Rollback Safety:** Use forward-only, backward-compatible migrations (add nullable columns first; drop old columns only after deploy succeeds).
- **Data Backups:** Export a logical `pg_dump` snapshot after initial production seed (stored securely outside Git) and confirm Neon branching/history or Supabase backup settings.
- **Emergency AI Fallback:** If Gemini API hits quota or outage, set `LLM_PROVIDER=mock` (or swap key/adapter) while keeping manual UI browsing, cart, checkout, and MCP tools fully operational.
