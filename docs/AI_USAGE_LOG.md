# Twiggy Genie — AI-Assisted Development Log

This log records the verified AI-assisted engineering workflow used to build **Twiggy Genie** between **22 December 2026** and **24 December 2026**, using **Antigravity** as the coding/architecture agent under human review, explicit milestone approvals, and automated verification at every checkpoint.

All commit hashes, counts, and bugs below match the actual Git history and test outputs in this repository.

---

## 1. Workflow & Human Oversight

1. **Plan before code:** Architecture, database design, MCP contracts, testing strategy, and deployment plan were drafted and audited against the official India AI Open Round 2 brief before writing application code.
2. **Dataset-first schema:** The official dataset (`120` restaurants, `3,000` dishes, `40` intents) was downloaded locally and audited completely before creating Prisma migrations — catching `739` duplicate `(restaurant_id, name)` pairs, `spice_level = 0`, `price_band 1..3`, `9` closed restaurants, and `8` prompt-injected descriptions.
3. **Human approval gates:** Every major milestone required explicit human review and approval before committing, pushing, running cloud migrations, creating deployments, or advancing to the next phase.
4. **Evidence-based verification:** No milestone was accepted from prose alone — each checkpoint required passing Vitest/Playwright/MCP checks, TypeScript checks, secret scans, and database row-count verification.
5. **Security & privacy discipline:** Credentials (`.env`, `.env.production`), raw datasets (`data/`), and evaluation transcripts (`data/eval/`) remained strictly gitignored across all commits.

---

## 2. Verified Git Checkpoints (15 Commits on `main`)

| # | Commit | Date | Milestone & Key Outcome |
| :---: | :--- | :--- | :--- |
| 1 | `3aab2b4` | 2026-12-22 | **Planning, Dataset Audit & DB Foundation** — Planning docs, SVG diagrams, redacted `DATASET_REPORT.md`, Prisma schema (`10` core models), initial migration, offline/live DB tests. |
| 2 | `480ce30` | 2026-12-23 | **Commerce API & Order Guardrails** — Fastify 5 API, JWT auth, `POST /api/eval/token`, catalog/menu/ETA, cart, diet/allergen/closed blocks, snapshot confirmation, `>₹2,000` double confirm, idempotency, order simulator. |
| 3 | `0d81816` | 2026-12-23 | **Remote MCP Server (`/mcp`)** — Official TypeScript MCP SDK Streamable HTTP endpoint, all 8 exact tools, Bearer JWT verification, prompt-injection sanitization. |
| 4 | `0d9036f` | 2026-12-23 | **Genie AI Agent** — Replaceable `LLMProvider`, real `GeminiProvider` (`gemini-3.5-flash-lite`), `MockProvider`, internal MCP client, SSE streaming, server-side confirmation state machine. |
| 5 | `a8583c8` | 2026-12-23 | **React Frontend & Agent Reliability** — React 18 + Vite 6 + Tailwind v4 workspace, bounded Gemini retries, historical tool-result compaction. |
| 6 | `892c373` | 2026-12-23 | **Order Tracking & Frontend Bug Fixes** — Fixed `events` vs `timeline` blank-screen crash, added `ErrorBoundary`, monotonic order sync, `PreviewCard` `dish_name` normalization, safe Markdown renderer, UUID stripping, ranked/grouped cards, `egg` allergen, password visibility toggle. |
| 7 | `0f903d0` | 2026-12-23 | **Persistent Conversations & Bonus Features** — PostgreSQL-backed conversations, server-side group-ordering guardrails, IST time & Open-Meteo weather recommendations, ~33% input-token optimization. |
| 8 | `c0dd826` | 2026-12-23 | **Official Intent Evaluations & Shared Safety** — Unified group guardrails across REST/MCP/Agent/UI, reproducible `scripts/eval-intents.ts` (`npm run eval`), `EVAL_REPORT.md` (`36/40` initial → `40/40` resumed, `0` violations). |
| 9 | `32d9981` | 2026-12-24 | **Cloud Seeding Optimization** — Refactored `prisma/seed.ts` to parameterized bulk `INSERT ... ON CONFLICT` to resolve Prisma `P2028` timeouts on Neon Singapore; verified idempotent double seed (`120` / `3,000`). |
| 10 | `5149314` | 2026-12-24 | **Render Backend Readiness** — Added `tsconfig.build.json`, `render.yaml` (free, Singapore, Node `24.24.0`), `build:server`/`start:prod`, production CORS wildcard blocking. |
| 11 | `49dc8a7` | 2026-12-24 | **Vercel Frontend Readiness** — Added `web/vercel.json` SPA rewrites, cold-start error messaging without retrying non-idempotent mutations, JWT preservation on transient `502`/`503`/`504`. |
| 12 | `4d9538e` | 2026-12-24 | **Production SSE CORS, Weather Fallback & Mobile Fixes** — Fixed Fastify `reply.hijack()` dropping `@fastify/cors` headers on `/api/chat` and `/api/orders/:id/events`, added MET Norway fallback for Open-Meteo `HTTP 429`, fixed `360×800` clipping & placeholder truncation. |
| 13 | `63c72bb` | 2026-12-24 | **Final Documentation & Evidence** — Root `README.md`, `ARCHITECTURE.md`, `docs/AI_USAGE_LOG.md`, 9 curated production screenshots, `.env.example` polish; verified live public GitHub rendering. |
| 14 | `ac0a6c5` | 2026-12-24 | **Order Preview & Rate-Limit Resilience** — Diagnosed real manual bug (stale group rule + solo `"under ₹250"` overwriting `maxBudget` → 8-call panic loop + `add_to_cart(replace_cart=true)` attempt + `429`). Added deterministic EN/HI/Hinglish 2-tool preview fast path (`0` Gemini calls, weather skipped), wired Cart Preview/Confirm button directly to Commerce API, added `Group rules active` / `Reset group` UI, preserved `MAX_TOOL_ITERATIONS = 8`, expanded tests to `77/77`. |
| 15 | *(pending)* | 2026-12-24 | **Mandatory Compliance Fixes (K1)** — Declared strict Zod `outputSchema` on all 8 MCP tools in `tools/list`, distinguished soft `defaultBudget` vs. explicit individual `BUDGET_EXCEEDED` vs. `GROUP_BUDGET_EXCEEDED`, added verified paid-equivalent Gemini cost estimates to `eval-intents.ts`/`EVAL_REPORT.md`, corrected doc nits, expanded tests to `79/79`. |

---

## 3. Notable Engineering Problems Solved

1. **Gemini 3.x `thoughtSignature` & Turn Boundaries:** Multi-turn function calling returned `400` errors when opaque `thoughtSignature` fields were omitted or history trimmed mid-turn. Fixed by persisting signatures internally (never exposed via APIs) and trimming strictly on user-turn boundaries.
2. **Dataset Discrepancies:** Official README noted `price_band 1–4` and `spice_level 1–5`, while actual data contained `price_band 1–3`, `spice_level 0–5` (`430` zero-spice dishes), and `739` duplicate `(restaurant_id, name)` pairs. Schema constraints were matched strictly to verified data.
3. **Evaluation Rate-Limit Recovery:** Running all 40 live Gemini intents at `--delay-ms 2500` produced `36/40` passing and `4` upstream `429 RATE_LIMITED` errors (`#19`, `#20`, `#29`, `#30`). Added resumable checkpointing and re-ran only the 4 rate-limited intents at `--delay-ms 8000` → **`40/40` passing**, preserving both initial and final checkpoints honestly in `docs/EVAL_REPORT.md`.
4. **Neon Seeding Timeout (`P2028`):** Row-by-row Prisma upserts timed out over cloud latency when seeding `3,000` dishes into Neon Singapore. Refactored to parameterized bulk SQL upserts (`~3–4 s`, verified idempotent).
5. **Render Free PG Expiry Risk:** Identified during deployment planning that Render Free PostgreSQL expires after 30 days (before 31 Jan 2027). Switched to Neon `free_v3` (no 30-day expiry) in Singapore to co-locate with Render.
6. **Production SSE CORS Bug (`4d9538e`):** Preflight `OPTIONS` passed, REST endpoints passed, and CLI SSE tests passed — **only isolated real-browser Playwright testing** caught that Fastify's `reply.hijack()` + `reply.raw.writeHead()` bypassed `@fastify/cors` headers on `/api/chat` and `/api/orders/:id/events`. Fixed via `buildSseHeaders(reply)` with a real-HTTP regression test.
7. **Open-Meteo `HTTP 429` on Cloud IPs:** Verified Open-Meteo returned `200 OK` from residential IPs but `HTTP 429` from Render Singapore's shared IP. Added free, no-key, CC-BY 4.0/NLOD 2.0 **MET Norway (`api.met.no`)** fallback with 30-min caching and dynamic UI attribution.
8. **Visual QA on `360×800` Mobile:** Inspecting real Playwright screenshots caught vertical top-clipping of the empty-state heading and placeholder wrapping in the narrow composer; fixed cleanly without altering desktop alignment.

---

## 4. Verification Transparency

- **What AI generated vs. human directed:** Antigravity drafted planning docs, implementation code, migrations, tests, scripts, and verification harnesses based on the user's milestone specifications. The user directed priorities, audited results, supplied private cloud/API configurations securely outside chat (Neon, Render, Vercel, Gemini key), approved each Git checkpoint, and verified live UI flows manually.
- **Unverified / manual items disclosed:** Physical hardware microphone capture (mocked tests passed), visual screenshot of `ACCEPTED`/`DELIVERED` inside the browser tracking page (API SSE progression passed separately), and waiting out the full 10-minute confirmation TTL (live Render expiry endpoint verified by accelerating `expires_at` on one isolated temp row).
