# Twiggy Genie — Final Database Design (Milestone 3)

> **Status:** Finalized from **verified official dataset** (`data/extracted/twiggy_genie_v1/`) and challenge brief.  
> **ORM & Runtime:** Prisma ORM **v7** (`@prisma/adapter-pg` + `pg`) on **Node.js 24 LTS** (pinned in `.nvmrc` and `.node-version`).  
> **Database Engine:** PostgreSQL (local PostgreSQL 17 detected on `localhost:5432`; production: **Neon** or **Supabase** — **do NOT use Render Free PG**, which expires in 30 days).  
> **Schema Source of Truth:** [../prisma/schema.prisma](../prisma/schema.prisma)  
> **Initial Migration SQL:** [../prisma/migrations/20261222000000_init/migration.sql](../prisma/migrations/20261222000000_init/migration.sql)

---

## 1. Final Entity Relationship Diagram

![Twiggy Genie Final Database ER Diagram](diagrams/database-er-diagram.svg)

---

## 2. Verified Design Rules (Locked From Dataset + Brief)

1. **Preserve Exact Dataset IDs:** `restaurants.id` stores `'R001'..'R120'` and `dishes.id` stores `'D0001'..'D3000'` verbatim as `VARCHAR(16)` primary keys. Automated challenge tests reference them directly (e.g., `get_menu` on `R001`, `add_to_cart` with `D0001`).
2. **NO `UNIQUE(restaurant_id, name)` on `dishes`:** Official dataset contains **739 repeated `(restaurant_id, name)` pairs** (e.g., `D0003` and `D0004` are both `"Rava Upma"` at `R001` with prices `₹343` and `₹286`).
3. **No Invented Dish Fields:** Official `dishes.json` / `dishes.csv` contain **no** `description`, `category`, or `is_available` columns. Those columns are intentionally omitted.
4. **Verified Ranges:** `dishes.spice_level` allows **`0..5`** (`430` dishes have `0`); `restaurants.price_band` is constrained to **`1..3`** matching verified dataset rows (note: archive `README.md` mentions `1 to 4`, with `0` rows of `4` in v1).
5. **Preserve Closed Restaurants:** All **9 closed restaurants** (`is_open = false`) and their **225 dishes** are imported and kept. Closed restaurants are blocked from accepting orders in application/API code.
6. **Whole Integer Rupees (`INR`):** Dataset prices are integer rupees (`₹92–₹706`). No tax or delivery fee is invented: **`orders.total === orders.subtotal`**, enforced by a PostgreSQL `CHECK ("total" = "subtotal")` constraint.
7. **Exact Order Lifecycle:** `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, driven by a backend simulator (`OrderEvent.source = SIMULATOR`). **`CANCELLED`** is permitted **only** while `PLACED` or `ACCEPTED`. **NO `CONFIRMED` status exists.**
8. **Strict Per-User Isolation:** `user_profiles`, `carts`, `orders`, and `order_confirmations` carry `user_id` foreign keys and must always be queried scoped by the authenticated user's ID (from `/auth/login` or `POST /api/eval/token`).
9. **Untrusted Data Warning:** `restaurants.description` holds **8 known prompt-injection payloads** (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`). They are preserved verbatim in PostgreSQL for security evaluation and must always be treated as untrusted data.

---

## 3. Final Entities & Relationships (10 Models)

| # | Model (`@@map`) | Primary Key | Key Columns | Key Constraints / Relations |
| --- | --- | --- | --- | --- |
| 1 | `User` (`users`) | `id` (`UUID`) | `email`, `password_hash`, `full_name`, `role` (`USER\|ADMIN`), `is_active` | `UNIQUE(email)`; 1:1 `UserProfile`, 1:1 `Cart`, 1:N `Order`, 1:N `OrderConfirmation` |
| 2 | `UserProfile` (`user_profiles`) | `id` (`UUID`) | `user_id`, `address?`, `city`, `diet` (`veg\|jain\|eggetarian\|nonveg`), `allergens[]`, `default_budget?`, `lat?`, `lng?` | `UNIQUE(user_id)`, `FK → users(id) ON DELETE CASCADE`; supports `POST /api/eval/token` |
| 3 | `Restaurant` (`restaurants`) | `id` (`VARCHAR(16)` — `R001`–`R120`) | `name`, `city`, `cuisine` (single string), `description` (**untrusted**), `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band` | `CHECK price_band 1..3`, `CHECK rating 0..5`; 1:25 `Dish` |
| 4 | `Dish` (`dishes`) | `id` (`VARCHAR(16)` — `D0001`–`D3000`) | `restaurant_id`, `name`, `veg_type` (`veg\|egg\|nonveg`), `jain_friendly`, `spice_level`, `allergens[]`, `price` (int ₹), `prep_minutes`, `rating` | `CHECK spice_level 0..5`, `CHECK price >= 0`, `CHECK prep_minutes > 0`, **NO `UNIQUE(restaurant_id, name)`** |
| 5 | `Cart` (`carts`) | `id` (`UUID`) | `user_id`, `restaurant_id?` (nullable when empty) | `UNIQUE(user_id)` (1 active cart/user); **single-restaurant policy**; `ON DELETE RESTRICT` on restaurant |
| 6 | `CartItem` (`cart_items`) | `id` (`UUID`) | `cart_id`, `dish_id`, `quantity`, `notes?` | `UNIQUE(cart_id, dish_id)`, `CHECK quantity >= 1`; `ON DELETE CASCADE` from cart |
| 7 | `OrderConfirmation` (`order_confirmations`) | `id` (`UUID` — `confirmation_id`) | `user_id`, `cart_id`, `restaurant_id`, `cart_snapshot_json`, `cart_snapshot_hash` (`CHAR(64)`), `quoted_total`, `delivery_address`, `needs_reconfirm_high_value`, `reconfirmed_at?`, `status`, `expires_at`, `used_at?` | Single-use expiring user-bound gate; `needs_reconfirm_high_value = true` when `quoted_total > 2000` |
| 8 | `Order` (`orders`) | `id` (`UUID`) | `order_number`, `user_id`, `restaurant_id`, `confirmation_id`, `idempotency_key`, `status`, `subtotal`, `total`, `delivery_address`, `delivery_lat?`, `delivery_lng?`, `eta_minutes?`, `placed_at`, `updated_at` | `UNIQUE(order_number)`, `UNIQUE(confirmation_id)`, `UNIQUE(user_id, idempotency_key)`, `CHECK total = subtotal`; `ON DELETE RESTRICT` on user/restaurant/confirmation |
| 9 | `OrderItem` (`order_items`) | `id` (`UUID`) | `order_id`, `dish_id?`, `dish_name_snapshot`, `unit_price_snapshot`, `quantity`, `line_total`, `veg_type_snapshot`, `jain_friendly_snapshot`, `allergens_snapshot[]`, `notes?` | `CHECK quantity >= 1`, `CHECK line_total = unit_price_snapshot * quantity`; `dish_id` uses `ON DELETE SET NULL` to keep receipt history |
| 10 | `OrderEvent` (`order_events`) | `id` (`UUID`) | `order_id`, `actor_user_id?`, `from_status?`, `to_status`, `source` (`USER\|MCP\|SIMULATOR\|SYSTEM`), `reason?`, `created_at` | Immutable append-only audit trail for simulator, user & MCP transitions |

### Enums
- `UserRole`: `USER`, `ADMIN`
- `DietType`: `veg`, `jain`, `eggetarian`, `nonveg`
- `VegType`: `veg`, `egg`, `nonveg`
- `OrderStatus`: `PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED`, `CANCELLED`
- `ConfirmationStatus`: `PENDING`, `USED`, `EXPIRED`, `INVALIDATED`, `DECLINED`
- `OrderEventSource`: `USER`, `MCP`, `SIMULATOR`, `SYSTEM`

---

## 4. Database-Level Indexes & Check Constraints

### Indexes
- `user_profiles(city)`
- `restaurants(city, is_open)`, `restaurants(city, cuisine)`, `restaurants(cuisine)`, `restaurants(price_band)`, `restaurants(rating)`
- `dishes(restaurant_id)`, `dishes(restaurant_id, veg_type)`, `dishes(restaurant_id, jain_friendly)`, `dishes(price)`, `dishes(spice_level)`, `dishes(rating)`
- `carts(restaurant_id)`, `cart_items(dish_id)`
- `order_confirmations(user_id, status, expires_at)`, `order_confirmations(cart_id)`
- `orders(user_id, status, placed_at)`, `orders(restaurant_id)`, `orders(status)`
- `order_items(order_id)`, `order_items(dish_id)`
- `order_events(order_id, created_at)`

### PostgreSQL `CHECK` Constraints (in `migration.sql`)
- `restaurants`: `price_band BETWEEN 1 AND 3`, `rating BETWEEN 0 AND 5`
- `dishes`: `spice_level BETWEEN 0 AND 5`, `price >= 0`, `prep_minutes > 0`, `rating BETWEEN 0 AND 5`
- `user_profiles`: `default_budget IS NULL OR default_budget >= 0`
- `cart_items`: `quantity >= 1`
- `order_confirmations`: `quoted_total >= 0`
- `orders`: `subtotal >= 0`, `total >= 0`, `total = subtotal`, `eta_minutes IS NULL OR eta_minutes >= 0`
- `order_items`: `unit_price_snapshot >= 0`, `quantity >= 1`, `line_total = unit_price_snapshot * quantity`

---

## 5. ETA Support (`src/lib/eta.ts`)

```text
ETA (minutes) = prep_minutes + ceil((haversine_km * road_distance_factor) / travel_speed_kmh * 60)
```

- **Prep time:** From `dishes.prep_minutes` (for multi-item carts, `max(prep_minutes)` across cart items).
- **Explicit coordinates:** Used directly when `user_profiles.lat` / `lng` (or order delivery coords) are supplied.
- **Deterministic city-centre fallback:** Used only when only `city` is provided (e.g., `POST /api/eval/token`):
  - `Bengaluru`: `(12.9716, 77.5946)`
  - `Chennai`: `(13.0827, 80.2707)`
  - `Delhi`: `(28.6139, 77.2090)`
  - `Hyderabad`: `(17.3850, 78.4867)`
  - `Mumbai`: `(19.0760, 72.8777)`
  - `Pune`: `(18.5204, 73.8567)`
- **Configurable defaults:** `ETA_TRAVEL_SPEED_KMH=25`, `ETA_ROAD_DISTANCE_FACTOR=1.3`.
- **Honesty rule:** This is a deterministic distance-based estimate — it does **not** claim to calculate live traffic.

---

## 6. Seed & Migration Procedure

### Setup
1. Ensure **Node.js 24 LTS** is active (pinned in `.nvmrc` / `.node-version`): `fnm use 24` (or `nvm use 24`).
2. Copy `.env.example` → `.env` and fill in your local PostgreSQL 17 credentials (or Neon/Supabase TLS URL). **Never commit `.env`.**
3. Install dependencies: `npm install`.
4. Generate Prisma client: `npm run prisma:generate`.

### Migrations
- Apply existing initial migration to any PostgreSQL database:
  ```bash
  npm run prisma:migrate:deploy
  ```
- Regenerate SQL diff offline (verification):
  ```bash
  npm run prisma:migrate:diff
  ```

### Seeding (Idempotent, Repeatable)
```bash
npm run db:seed
```
- Reads **`data/extracted/twiggy_genie_v1/restaurants.json`** and **`dishes.json`**, cross-checking **every dish's `allergens`** against `;`-delimited **`dishes.csv`**.
- Upserts all **120 restaurants** (`R001`–`R120`, including all **9 closed**) and all **3,000 dishes** (`D0001`–`D3000`, including **739 repeated `(restaurant_id, name)` pairs** and **430 `spice_level = 0`** items) inside batched transactions.
- Never modifies original JSON/CSV files and never truncates user/cart/order tables — safe to rerun infinitely without creating duplicates.

### Verification Tests
```bash
npm run typecheck
npm run test:db
```
- Runs offline dataset, schema SQL, CSV allergen parser, and ETA checks even without `DATABASE_URL`.
- Automatically runs live PostgreSQL integration tests (seeding counts, user/profile/cart/confirmation/order creation, duplicate dish names, cross-user isolation) whenever `DATABASE_URL` is configured.

---

## 7. Remaining Assumptions & Decisions

- **Cancellation cutoff:** `CANCELLED` permitted strictly while `PLACED` or `ACCEPTED` (rejected once `PREPARING` begins).
- **Single-restaurant cart policy:** Enforced in API/MCP code (Milestone 4+); `carts.restaurant_id` stores the active restaurant.
- **Zero invented tax/delivery charges:** `orders.total === orders.subtotal` (integer rupees).
- **No live traffic:** ETA uses Haversine × configurable road factor ÷ configurable average speed.
- **Dataset storage in Git:** `data/raw/` (~85 KB) and `data/extracted/` remain untouched; decide before first commit whether to track or ignore them.
- **Local PostgreSQL credentials:** PostgreSQL 17 is running on `localhost:5432`, but no `DATABASE_URL` / `.env` is configured yet in this environment.
