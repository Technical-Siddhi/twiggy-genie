import type { PrismaClient } from "../../generated/prisma/client.js";
import type { DietType } from "../../generated/prisma/enums.js";
import { CITY_CENTRE_FALLBACKS } from "../../lib/eta.js";
import { assertAllergenSafe, assertDietAllowed } from "../../lib/guardrails.js";

export type MealPeriod = "breakfast" | "lunch" | "evening_snacks" | "dinner" | "late_night";

export interface TimeContext {
  timezone: "Asia/Kolkata";
  local_time: string;
  local_hour: number;
  meal_period: MealPeriod;
  label: string;
  suggested_keywords: string[];
}

export interface WeatherContext {
  available: boolean;
  source: "Open-Meteo" | "MET Norway" | null;
  attribution: string | null;
  city: string;
  temperature_c: number | null;
  precipitation_mm: number | null;
  weather_code: number | null;
  condition: string | null;
  fetched_at: string | null;
  cached: boolean;
  reason?: string;
}

export interface ContextualDishSuggestion {
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  price: number;
  veg_type: string;
  spice_level: number;
  allergens: string[];
  reason: string;
  is_contextual_suggestion: true;
}

const WEATHER_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes per city to avoid cloud IP rate limits
const MET_NORWAY_USER_AGENT = "TwiggyGenie/1.0 (https://github.com/Technical-Siddhi/twiggy-genie)";
const weatherCache = new Map<string, { data: WeatherContext; expiresAt: number }>();

/**
 * Classifies IST local hour into one of the 5 food meal periods.
 */
export function getTimeContext(now = new Date()): TimeContext {
  const hourStr = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    hour12: false,
  }).format(now);
  const localHour = Number(hourStr) % 24;

  const localTime = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(now);

  if (localHour >= 5 && localHour < 11) {
    return {
      timezone: "Asia/Kolkata",
      local_time: localTime,
      local_hour: localHour,
      meal_period: "breakfast",
      label: "Breakfast",
      suggested_keywords: ["dosa", "idli", "poha", "paratha", "coffee", "south indian"],
    };
  }
  if (localHour >= 11 && localHour < 16) {
    return {
      timezone: "Asia/Kolkata",
      local_time: localTime,
      local_hour: localHour,
      meal_period: "lunch",
      label: "Lunch",
      suggested_keywords: ["thali", "biryani", "dal", "curry", "rice", "north indian"],
    };
  }
  if (localHour >= 16 && localHour < 19) {
    return {
      timezone: "Asia/Kolkata",
      local_time: localTime,
      local_hour: localHour,
      meal_period: "evening_snacks",
      label: "Evening snacks",
      suggested_keywords: ["chaat", "samosa", "pakora", "momos", "dessert", "sweet"],
    };
  }
  if (localHour >= 19 && localHour < 23) {
    return {
      timezone: "Asia/Kolkata",
      local_time: localTime,
      local_hour: localHour,
      meal_period: "dinner",
      label: "Dinner",
      suggested_keywords: ["paneer", "biryani", "noodles", "curry", "tikka", "naan"],
    };
  }
  return {
    timezone: "Asia/Kolkata",
    local_time: localTime,
    local_hour: localHour,
    meal_period: "late_night",
    label: "Late-night bites",
    suggested_keywords: ["roll", "noodles", "fried", "biryani", "dessert", "maggi"],
  };
}

/**
 * WMO weather code mapping (subset used by Open-Meteo current conditions).
 */
export function describeWmoWeatherCode(code: number): string {
  if (code === 0) return "Clear sky";
  if (code >= 1 && code <= 3) return "Partly cloudy";
  if (code === 45 || code === 48) return "Foggy";
  if (code >= 51 && code <= 57) return "Drizzle";
  if (code >= 61 && code <= 67) return "Rain";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 80 && code <= 82) return "Rain showers";
  if (code >= 95) return "Thunderstorm";
  return "Variable conditions";
}

/**
 * Maps MET Norway symbol_code values to human-readable condition + approximate WMO code.
 */
function parseMetNorwaySymbol(symbolCode?: string): { condition: string; code: number } {
  const s = (symbolCode ?? "").toLowerCase();
  if (s.includes("thunder")) return { condition: "Thunderstorm", code: 95 };
  if (s.includes("snow")) return { condition: "Snow", code: 71 };
  if (s.includes("heavyrain") || s.includes("rain")) return { condition: "Rain", code: 61 };
  if (s.includes("drizzle") || s.includes("sleet")) return { condition: "Drizzle", code: 51 };
  if (s.includes("fog")) return { condition: "Foggy", code: 45 };
  if (s.includes("clearsky")) return { condition: "Clear sky", code: 0 };
  if (s.includes("fair") || s.includes("partlycloudy") || s.includes("cloudy")) {
    return { condition: "Partly cloudy", code: 2 };
  }
  return { condition: "Variable conditions", code: 3 };
}

/**
 * Fetches live weather for a supported city using Open-Meteo (CC-BY 4.0) with automatic
 * fallback to MET Norway Locationforecast 2.0 (free, no key, CC BY 4.0 / NLOD 2.0, cloud-IP friendly)
 * when Open-Meteo returns HTTP 429 or fails on shared cloud egress IPs.
 * Uses ONLY city-centre coordinates (never asks for precise GPS location).
 * Caches per city for 30 min, enforces 3s timeout per provider, and NEVER fabricates weather data.
 */
export async function getCityWeather(
  city: string,
  fetchFn: typeof fetch = fetch,
): Promise<WeatherContext> {
  const key = city.trim().toLowerCase();
  const cached = weatherCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.data, cached: true };
  }

  const coords = CITY_CENTRE_FALLBACKS[key];
  if (!coords) {
    return {
      available: false,
      source: null,
      attribution: null,
      city,
      temperature_c: null,
      precipitation_mm: null,
      weather_code: null,
      condition: null,
      fetched_at: null,
      cached: false,
      reason: `No city coordinates configured for "${city}".`,
    };
  }

  const errors: string[] = [];

  // Primary provider: Open-Meteo
  const openMeteoUrl = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lng}&current=temperature_2m,precipitation,weather_code&timezone=Asia%2FKolkata`;
  try {
    const res = await fetchFn(openMeteoUrl, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      current?: {
        temperature_2m?: number;
        precipitation?: number;
        weather_code?: number;
      };
    };
    const temp = typeof json.current?.temperature_2m === "number" ? json.current.temperature_2m : null;
    const precip = typeof json.current?.precipitation === "number" ? json.current.precipitation : null;
    const code = typeof json.current?.weather_code === "number" ? json.current.weather_code : null;

    if (temp === null || code === null) {
      throw new Error("Incomplete weather payload");
    }

    const data: WeatherContext = {
      available: true,
      source: "Open-Meteo",
      attribution: "Weather data by Open-Meteo.com (CC-BY 4.0)",
      city,
      temperature_c: Math.round(temp * 10) / 10,
      precipitation_mm: precip,
      weather_code: code,
      condition: describeWmoWeatherCode(code),
      fetched_at: new Date().toISOString(),
      cached: false,
    };
    weatherCache.set(key, { data, expiresAt: Date.now() + WEATHER_CACHE_TTL_MS });
    return data;
  } catch (err) {
    errors.push(`Open-Meteo: ${err instanceof Error ? err.message : "failed"}`);
  }

  // Fallback provider: MET Norway Locationforecast 2.0 (free, no key, requires User-Agent)
  const metUrl = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${coords.lat.toFixed(4)}&lon=${coords.lng.toFixed(4)}`;
  try {
    const res = await fetchFn(metUrl, {
      headers: { "User-Agent": MET_NORWAY_USER_AGENT },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      properties?: {
        timeseries?: Array<{
          data?: {
            instant?: { details?: { air_temperature?: number } };
            next_1_hours?: {
              summary?: { symbol_code?: string };
              details?: { precipitation_amount?: number };
            };
          };
        }>;
      };
    };
    const first = json.properties?.timeseries?.[0]?.data;
    const temp = typeof first?.instant?.details?.air_temperature === "number"
      ? first.instant.details.air_temperature
      : null;
    if (temp === null) {
      throw new Error("Incomplete MET Norway payload");
    }
    const precip = typeof first?.next_1_hours?.details?.precipitation_amount === "number"
      ? first.next_1_hours.details.precipitation_amount
      : null;
    const { condition, code } = parseMetNorwaySymbol(first?.next_1_hours?.summary?.symbol_code);

    const data: WeatherContext = {
      available: true,
      source: "MET Norway",
      attribution: "Weather data by MET Norway (CC BY 4.0 / NLOD 2.0)",
      city,
      temperature_c: Math.round(temp * 10) / 10,
      precipitation_mm: precip,
      weather_code: code,
      condition,
      fetched_at: new Date().toISOString(),
      cached: false,
    };
    weatherCache.set(key, { data, expiresAt: Date.now() + WEATHER_CACHE_TTL_MS });
    return data;
  } catch (err) {
    errors.push(`MET Norway: ${err instanceof Error ? err.message : "failed"}`);
  }

  return {
    available: false,
    source: null,
    attribution: null,
    city,
    temperature_c: null,
    precipitation_mm: null,
    weather_code: null,
    condition: null,
    fetched_at: null,
    cached: false,
    reason: `Weather unavailable (${errors.join("; ")})`,
  };
}

export function clearWeatherCacheForTests() {
  weatherCache.clear();
}

/**
 * Combines real IST meal period + real Open-Meteo weather (when available) + real open catalog dishes
 * filtered strictly by user diet & allergen guardrails. Never recommends closed restaurants.
 */
export async function buildContextualRecommendations(
  prisma: PrismaClient,
  profile: { city: string; diet: DietType; allergens: string[]; defaultBudget: number | null },
  options: { now?: Date; fetchWeather?: boolean; fetchFn?: typeof fetch } = {},
) {
  const time = getTimeContext(options.now);
  const weather =
    options.fetchWeather === false
      ? {
          available: false,
          source: null,
          attribution: null,
          city: profile.city,
          temperature_c: null,
          precipitation_mm: null,
          weather_code: null,
          condition: null,
          fetched_at: null,
          cached: false,
          reason: "Weather fetch disabled",
        }
      : await getCityWeather(profile.city, options.fetchFn);

  // Weather preference keywords (only applied when live weather is genuinely available!)
  const weatherKeywords: string[] = [];
  let weatherMood: string | null = null;
  if (weather.available && weather.temperature_c !== null) {
    const isRainy =
      (weather.precipitation_mm !== null && weather.precipitation_mm > 0.2) ||
      (weather.weather_code !== null && weather.weather_code >= 51 && weather.weather_code <= 99);
    if (isRainy) {
      weatherKeywords.push("soup", "noodles", "momos", "pakora", "masala", "chai", "curry");
      weatherMood = "Warm comfort dishes for rainy weather";
    } else if (weather.temperature_c <= 22) {
      weatherKeywords.push("soup", "tikka", "paneer", "biryani", "hot", "gulab jamun");
      weatherMood = "Cozy warm picks for cool weather";
    } else if (weather.temperature_c >= 31) {
      weatherKeywords.push("lassi", "rasmalai", "salad", "dosa", "ice", "cool", "dessert");
      weatherMood = "Lighter, cooling picks for warm weather";
    }
  }

  const maxBudget = profile.defaultBudget ?? 600;
  const dishes = await prisma.dish.findMany({
    where: {
      price: { lte: maxBudget },
      restaurant: { is: { city: profile.city, isOpen: true } },
    },
    include: {
      restaurant: { select: { id: true, name: true, cuisine: true, rating: true, isOpen: true } },
    },
    take: 150,
    orderBy: [{ rating: "desc" }, { id: "asc" }],
  });

  const safeDishes = dishes.filter((d) => {
    try {
      assertDietAllowed(profile.diet, d);
      assertAllergenSafe(profile.allergens, d);
      return true;
    } catch {
      return false;
    }
  });

  const scored = safeDishes.map((d) => {
    const hay = `${d.name} ${d.restaurant.cuisine}`.toLowerCase();
    let score = d.rating;
    let matchedTime = false;
    let matchedWeather = false;
    for (const kw of time.suggested_keywords) {
      if (hay.includes(kw)) {
        score += 1.2;
        matchedTime = true;
      }
    }
    for (const kw of weatherKeywords) {
      if (hay.includes(kw)) {
        score += 1.5;
        matchedWeather = true;
      }
    }
    const reason = matchedWeather && weatherMood
      ? `Contextual suggestion · ${weatherMood}`
      : matchedTime
        ? `Contextual suggestion · Fits ${time.label.toLowerCase()} in ${profile.city}`
        : `Open catalog pick · Matches ${profile.diet} & budget`;
    return { dish: d, score, reason };
  });

  scored.sort((a, b) => b.score - a.score);

  const suggestions: ContextualDishSuggestion[] = [];
  const usedRestaurants = new Set<string>();
  for (const item of scored) {
    if (suggestions.length >= 4) break;
    // Prefer variety across open restaurants
    if (usedRestaurants.has(item.dish.restaurant.id) && scored.length > 8) continue;
    usedRestaurants.add(item.dish.restaurant.id);
    suggestions.push({
      dish_id: item.dish.id,
      dish_name: item.dish.name,
      restaurant_id: item.dish.restaurant.id,
      restaurant_name: item.dish.restaurant.name,
      cuisine: item.dish.restaurant.cuisine,
      price: item.dish.price,
      veg_type: item.dish.vegType,
      spice_level: item.dish.spiceLevel,
      allergens: item.dish.allergens,
      reason: item.reason,
      is_contextual_suggestion: true,
    });
  }

  return {
    city: profile.city,
    time,
    weather,
    weather_mood: weatherMood,
    suggestions,
    note: "Suggestions combine live catalog availability (open restaurants only) with IST time and Open-Meteo weather when available. Ordering guardrails are enforced server-side.",
  };
}
