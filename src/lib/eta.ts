// Deterministic Delivery ETA Helper (Milestone 3)
// Formula (official dataset README):
//   ETA = dish preparation time + distance-based travel time
//
// IMPORTANT: Does NOT claim to calculate live traffic.
// Uses Haversine great-circle distance * configurable road factor / configurable speed.

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface EtaConfig {
  /** Average delivery travel speed in km/h (default: 25 km/h) */
  travelSpeedKmh: number;
  /** Multiplier converting straight-line distance to approximate road distance (default: 1.3) */
  roadDistanceFactor: number;
}

export const DEFAULT_ETA_CONFIG: EtaConfig = {
  travelSpeedKmh: Number(process.env.ETA_TRAVEL_SPEED_KMH ?? 25),
  roadDistanceFactor: Number(process.env.ETA_ROAD_DISTANCE_FACTOR ?? 1.3),
};

/**
 * Deterministic city-centre fallback coordinates for the 6 verified dataset cities.
 * Used ONLY when a user profile or address supplies a city name without lat/lng.
 * Each centre sits squarely inside the verified restaurant bounding box for that city
 * (documented in docs/DATASET_REPORT.md Section 10).
 */
export const CITY_CENTRE_FALLBACKS: Record<string, Coordinates> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  pune: { lat: 18.5204, lng: 73.8567 },
};

const EARTH_RADIUS_KM = 6371;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle Haversine distance in kilometers between two lat/lng points.
 */
export function haversineDistanceKm(a: Coordinates, b: Coordinates): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  return EARTH_RADIUS_KM * c;
}

/**
 * Resolves user delivery coordinates from explicit lat/lng or deterministic city-centre fallback.
 */
export function resolveUserCoordinates(input: {
  lat?: number | null;
  lng?: number | null;
  city?: string | null;
}): { coords: Coordinates; source: "explicit" | "city_centre_fallback" } {
  if (
    typeof input.lat === "number" &&
    typeof input.lng === "number" &&
    Number.isFinite(input.lat) &&
    Number.isFinite(input.lng)
  ) {
    return { coords: { lat: input.lat, lng: input.lng }, source: "explicit" };
  }
  const key = (input.city ?? "").trim().toLowerCase();
  const fallback = CITY_CENTRE_FALLBACKS[key];
  if (!fallback) {
    throw new Error(`No coordinates or city-centre fallback configured for city "${input.city ?? ""}"`);
  }
  return { coords: fallback, source: "city_centre_fallback" };
}

/**
 * Computes deterministic delivery ETA in whole minutes:
 *   ETA = prepMinutes + ceil((haversineKm * roadDistanceFactor) / travelSpeedKmh * 60)
 */
export function calculateDeliveryEta(input: {
  prepMinutes: number;
  restaurant: Coordinates;
  user: Coordinates;
  config?: Partial<EtaConfig>;
}): {
  etaMinutes: number;
  prepMinutes: number;
  travelMinutes: number;
  straightLineKm: number;
  estimatedRoadKm: number;
  coordinateBasis: "estimated_distance_no_live_traffic";
} {
  const travelSpeedKmh = input.config?.travelSpeedKmh ?? DEFAULT_ETA_CONFIG.travelSpeedKmh;
  const roadDistanceFactor = input.config?.roadDistanceFactor ?? DEFAULT_ETA_CONFIG.roadDistanceFactor;

  if (input.prepMinutes < 0 || !Number.isFinite(input.prepMinutes)) {
    throw new Error("prepMinutes must be a non-negative finite number");
  }
  if (travelSpeedKmh <= 0 || roadDistanceFactor < 1) {
    throw new Error("Invalid ETA config: travelSpeedKmh must be > 0 and roadDistanceFactor must be >= 1");
  }

  const straightLineKm = haversineDistanceKm(input.restaurant, input.user);
  const estimatedRoadKm = straightLineKm * roadDistanceFactor;
  const travelMinutes = Math.max(1, Math.ceil((estimatedRoadKm / travelSpeedKmh) * 60));
  const prepMinutes = Math.ceil(input.prepMinutes);

  return {
    etaMinutes: prepMinutes + travelMinutes,
    prepMinutes,
    travelMinutes,
    straightLineKm: Number(straightLineKm.toFixed(2)),
    estimatedRoadKm: Number(estimatedRoadKm.toFixed(2)),
    coordinateBasis: "estimated_distance_no_live_traffic",
  };
}
