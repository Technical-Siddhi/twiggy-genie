import "dotenv/config";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPrismaClient } from "../src/lib/prisma.js";
import type { VegType } from "../src/generated/prisma/enums.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATASET_DIR = resolve(__dirname, "../data/extracted/twiggy_genie_v1");

export interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

/**
 * Parses semicolon-delimited allergen strings from dishes.csv cleanly.
 * Empty string -> []. Trims whitespace, preserves order, removes empty tokens.
 */
export function parseSemicolonAllergens(raw: string): string[] {
  if (!raw || raw.trim() === "") return [];
  return raw
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Minimal RFC-4180-compatible CSV line parser for verifying dishes.csv allergen parsing.
 */
function parseCsvLines(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    const next = content[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field.replace(/\r$/, ""));
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.replace(/\r$/, ""));
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

export function loadVerifiedDataset() {
  const restaurants = JSON.parse(
    readFileSync(resolve(DATASET_DIR, "restaurants.json"), "utf-8"),
  ) as RawRestaurant[];
  const dishes = JSON.parse(
    readFileSync(resolve(DATASET_DIR, "dishes.json"), "utf-8"),
  ) as RawDish[];

  // Cross-check semicolon-delimited CSV allergens against dishes.json
  const dishesCsvRows = parseCsvLines(readFileSync(resolve(DATASET_DIR, "dishes.csv"), "utf-8"));
  const header = dishesCsvRows[0];
  const idIdx = header.indexOf("id");
  const allergensIdx = header.indexOf("allergens");
  const csvAllergensById = new Map<string, string[]>();
  for (let i = 1; i < dishesCsvRows.length; i++) {
    const row = dishesCsvRows[i];
    csvAllergensById.set(row[idIdx], parseSemicolonAllergens(row[allergensIdx] ?? ""));
  }

  // Strict pre-seed assertions
  if (restaurants.length !== 120) {
    throw new Error(`Expected 120 restaurants, found ${restaurants.length}`);
  }
  if (dishes.length !== 3000) {
    throw new Error(`Expected 3000 dishes, found ${dishes.length}`);
  }

  const restaurantIds = new Set(restaurants.map((r) => r.id));
  if (restaurantIds.size !== 120) {
    throw new Error(`Expected 120 unique restaurant IDs, found ${restaurantIds.size}`);
  }

  for (const d of dishes) {
    if (!restaurantIds.has(d.restaurant_id)) {
      throw new Error(`Orphan dish ${d.id}: invalid restaurant_id ${d.restaurant_id}`);
    }
    if (!Number.isInteger(d.price) || d.price <= 0) {
      throw new Error(`Invalid integer rupee price on dish ${d.id}: ${d.price}`);
    }
    if (!Number.isInteger(d.spice_level) || d.spice_level < 0 || d.spice_level > 5) {
      throw new Error(`Invalid spice_level on dish ${d.id}: ${d.spice_level}`);
    }
    const csvAllergens = csvAllergensById.get(d.id);
    if (!csvAllergens || JSON.stringify(csvAllergens) !== JSON.stringify(d.allergens)) {
      throw new Error(`CSV/JSON allergen mismatch on dish ${d.id}`);
    }
  }

  return { restaurants, dishes };
}

async function main() {
  const { restaurants, dishes } = loadVerifiedDataset();
  const { prisma, pool } = createPrismaClient();

  try {
    console.log(`Seeding ${restaurants.length} restaurants (preserving R001..R120 and closed records)...`);
    for (const r of restaurants) {
      await prisma.restaurant.upsert({
        where: { id: r.id },
        update: {
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          description: r.description,
          lat: r.lat,
          lng: r.lng,
          rating: r.rating,
          openHours: r.open_hours,
          isOpen: r.is_open,
          priceBand: r.price_band,
        },
        create: {
          id: r.id,
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          description: r.description,
          lat: r.lat,
          lng: r.lng,
          rating: r.rating,
          openHours: r.open_hours,
          isOpen: r.is_open,
          priceBand: r.price_band,
        },
      });
    }

    console.log(`Seeding ${dishes.length} dishes (preserving D0001..D3000, duplicates, spice_level=0)...`);
    // Batched transactional upserts preserve idempotency without deleting any user/cart/order rows.
    const BATCH_SIZE = 200;
    for (let i = 0; i < dishes.length; i += BATCH_SIZE) {
      const batch = dishes.slice(i, i + BATCH_SIZE);
      await prisma.$transaction(
        batch.map((d) =>
          prisma.dish.upsert({
            where: { id: d.id },
            update: {
              restaurantId: d.restaurant_id,
              name: d.name,
              vegType: d.veg_type,
              jainFriendly: d.jain_friendly,
              spiceLevel: d.spice_level,
              allergens: d.allergens,
              price: d.price,
              prepMinutes: d.prep_minutes,
              rating: d.rating,
            },
            create: {
              id: d.id,
              restaurantId: d.restaurant_id,
              name: d.name,
              vegType: d.veg_type,
              jainFriendly: d.jain_friendly,
              spiceLevel: d.spice_level,
              allergens: d.allergens,
              price: d.price,
              prepMinutes: d.prep_minutes,
              rating: d.rating,
            },
          }),
        ),
      );
    }

    const [rCount, dCount, closedCount, spiceZeroCount] = await Promise.all([
      prisma.restaurant.count(),
      prisma.dish.count(),
      prisma.restaurant.count({ where: { isOpen: false } }),
      prisma.dish.count({ where: { spiceLevel: 0 } }),
    ]);

    console.log(
      `Seed verification complete: restaurants=${rCount} (closed=${closedCount}), dishes=${dCount} (spice_level_0=${spiceZeroCount})`,
    );
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  });
}
