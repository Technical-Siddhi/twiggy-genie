export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";

export type VegType = "veg" | "egg" | "nonveg";

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export type ConfirmationStage =
  | "NONE"
  | "AWAIT_FIRST_CONFIRM"
  | "AWAIT_SECOND_CONFIRM"
  | "READY_TO_PLACE";

export const EXACT_ORDER_STEPS: readonly OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

export const SUPPORTED_CITIES = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
] as const;

export const COMMON_ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export interface UserProfile {
  address: string | null;
  city: string;
  diet: DietType;
  allergens: string[];
  default_budget: number | null;
  lat: number | null;
  lng: number | null;
  updated_at: string;
}

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  role: string;
  is_active: boolean;
  created_at: string;
  profile: UserProfile | null;
}

export interface CartRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description?: string;
  is_open: boolean;
  open_hours?: string;
  rating: number;
}

export interface CartItem {
  item_id: string;
  dish_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
  quantity: number;
  unit_price: number;
  line_total: number;
  notes: string | null;
}

export interface CartView {
  cart_id: string | null;
  restaurant: CartRestaurant | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  total: number;
  currency: string;
  eta_minutes: number | null;
  warnings: string[];
}

export interface OrderPreview {
  confirmation_id: string;
  cart_id?: string;
  restaurant: { id: string; name: string; city: string; cuisine?: string };
  items: Array<{
    dish_id: string;
    name: string;
    dish_name?: string;
    quantity: number;
    unit_price: number;
    line_total: number;
    veg_type?: string;
    allergens?: string[];
  }>;
  subtotal: number;
  total: number;
  currency: string;
  eta_minutes: number | null;
  delivery_address: string;
  expires_at: string;
  requires_high_value_reconfirmation: boolean;
  reconfirmation_threshold?: number;
  reconfirmed_at?: string | null;
  next_step?: string;
}

export interface OrderEventEntry {
  id?: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  source: string;
  reason: string | null;
  created_at: string;
}

export interface OrderSummary {
  order_id: string;
  order_number: string;
  status: OrderStatus;
  can_cancel: boolean;
  restaurant: { id: string; name: string; city?: string; cuisine?: string };
  item_count: number;
  subtotal: number;
  total: number;
  currency: string;
  eta_minutes: number | null;
  delivery_address: string;
  placed_at: string;
  updated_at: string;
  items: Array<{
    dish_id: string | null;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
  events: OrderEventEntry[];
}

export interface OrderTrackView {
  order_id: string;
  order_number: string;
  status: OrderStatus;
  can_cancel: boolean;
  restaurant: { id: string; name: string; city?: string; cuisine?: string };
  delivery_address: string;
  item_count: number;
  subtotal: number;
  total: number;
  currency: string;
  eta_minutes: number | null;
  items: Array<{
    dish_id: string | null;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
  events: OrderEventEntry[];
  placed_at: string;
  updated_at: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  message_count: number;
  turn_count: number;
  confirmation_stage: string;
  updated_at: string;
}

export interface ContextualRecommendations {
  city: string;
  time: {
    timezone: string;
    local_time: string;
    local_hour: number;
    meal_period: string;
    label: string;
  };
  weather: {
    available: boolean;
    source: string | null;
    attribution: string | null;
    city: string;
    temperature_c: number | null;
    condition: string | null;
    fetched_at: string | null;
    cached: boolean;
    reason?: string;
  };
  weather_mood: string | null;
  suggestions: Array<{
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
  }>;
  note: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number | null;
}

export type AgentSseEvent =
  | {
      type: "message_start";
      conversation_id: string;
      message_id: string;
      provider: string;
      model: string;
    }
  | { type: "text_delta"; delta: string }
  | {
      type: "tool_call_started";
      call_id: string;
      tool_name: string;
      args: Record<string, unknown>;
    }
  | {
      type: "tool_call_completed";
      call_id: string;
      tool_name: string;
      duration_ms: number;
      summary: Record<string, unknown>;
    }
  | {
      type: "tool_call_error";
      call_id: string;
      tool_name: string;
      duration_ms: number;
      code: string;
      message: string;
    }
  | { type: "cart_updated"; cart: Record<string, unknown> }
  | { type: "order_preview"; preview: Record<string, unknown> }
  | {
      type: "confirmation_required";
      confirmation_id: string;
      expires_at: string;
      total: number;
      stage: "first";
      message: string;
    }
  | {
      type: "high_value_reconfirmation_required";
      confirmation_id: string;
      expires_at: string;
      total: number;
      threshold: number;
      stage: "second";
      message: string;
    }
  | { type: "order_placed"; order: Record<string, unknown> }
  | {
      type: "error";
      code: string;
      message: string;
      retryable: boolean;
    }
  | {
      type: "done";
      conversation_id: string;
      message_id: string;
      text: string;
      tool_call_count: number;
      latency_ms: number;
      usage: TokenUsage;
      confirmation_stage: ConfirmationStage;
    };

export interface ToolTraceItem {
  call_id: string;
  tool_name: string;
  args: Record<string, unknown>;
  status: "running" | "completed" | "error";
  duration_ms?: number;
  summary?: Record<string, unknown>;
  error_code?: string;
  error_message?: string;
}

export interface ChatRestaurantCard {
  rank?: number;
  id: string;
  name: string;
  city?: string;
  cuisine: string;
  rating: number;
  is_open: boolean;
  eta_minutes?: number;
  price_band?: number;
  avg_price?: number;
  min_price?: number;
}

export interface ChatDishCard {
  id: string;
  name: string;
  price: number;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes?: number;
  rating?: number;
  restaurant_id?: string;
  restaurant_name?: string;
}

export interface UiChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  userPrompt?: string;
  timestamp: string;
  streaming?: boolean;
  provider?: string;
  model?: string;
  latency_ms?: number;
  usage?: TokenUsage;
  toolTraces: ToolTraceItem[];
  restaurants: ChatRestaurantCard[];
  dishes: ChatDishCard[];
  preview?: OrderPreview;
  confirmationPrompt?: {
    confirmation_id: string;
    expires_at: string;
    total: number;
    stage: "first" | "second";
    threshold?: number;
    message: string;
    /** True when preview originated from the direct Cart button (works without Gemini). */
    direct?: boolean;
  };
  placedOrder?: Record<string, unknown>;
  error?: { code: string; message: string; retryable?: boolean };
}
