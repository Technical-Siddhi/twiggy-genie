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
  source: "Open-Meteo" | null;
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

const WEATHER_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes per city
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
 * Fetches live weather for a supported city using Open-Meteo (free non-commercial API,
 * no API key or billing required, CC-BY 4.0 attribution).
 * Uses ONLY city-centre coordinates (never asks for precise GPS location).
 * Caches per city for 10 min, enforces 3s timeout, and NEVER fabricates weather data.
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

  const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lng}&current=temperature_2m,precipitation,weather_code&timezone=Asia%2FKolkata`;

  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(3000) });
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
      reason: err instanceof Error ? `Weather unavailable (${err.message})` : "Weather unavailable",
    };
  }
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
