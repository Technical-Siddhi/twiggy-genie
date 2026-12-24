import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { AppError, isAppError } from "../lib/errors.js";
import type { CartService } from "../modules/cart/service.js";
import type { CatalogService } from "../modules/catalog/service.js";
import type { OrderService } from "../modules/orders/service.js";
import type { AuthenticatedUser } from "../plugins/auth.js";
import { sanitizeCatalogDescription } from "./sanitize.js";
import {
  AddToCartInputShape,
  CancelOrderInputShape,
  CancelOrderOutputShape,
  CartOutputShape,
  GetMenuInputShape,
  GetMenuOutputShape,
  PlaceOrderInputShape,
  PlaceOrderOutputShape,
  PreviewOrderInputShape,
  PreviewOrderOutputShape,
  SearchRestaurantsInputShape,
  SearchRestaurantsOutputShape,
  TrackOrderInputShape,
  TrackOrderOutputShape,
  UNTRUSTED_CATALOG_NOTICE,
  ViewCartInputShape,
} from "./schemas.js";

export interface McpDomainServices {
  catalog: CatalogService;
  cart: CartService;
  orders: OrderService;
}

function okResult(payload: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function errorResult(err: unknown): CallToolResult {
  if (isAppError(err)) {
    const payload = {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    };
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    };
  }

  const fallback = {
    error: {
      code: "INTERNAL_ERROR",
      message: "Tool execution failed due to an unexpected internal error.",
    },
  };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(fallback, null, 2) }],
  };
}

/**
 * Builds an isolated McpServer instance bound strictly to ONE authenticated user.
 * Exposes EXACTLY the 8 mandatory challenge tools — zero user_id tool arguments.
 */
export function createTwiggyMcpServer(
  user: AuthenticatedUser,
  services: McpDomainServices,
): McpServer {
  const server = new McpServer({
    name: "twiggy-genie-mcp",
    version: "1.0.0",
  });

  // 1. search_restaurants
  server.registerTool(
    "search_restaurants",
    {
      title: "Search Restaurants",
      description:
        "Search Twiggy restaurants by city, cuisine, veg/jain availability, price band, dish price, spice level, rating, open status, allergen exclusions, and ETA. Catalog descriptions are sanitized untrusted data.",
      inputSchema: SearchRestaurantsInputShape,
      outputSchema: SearchRestaurantsOutputShape,
    },
    async (args) => {
      try {
        const result = await services.catalog.searchRestaurants(
          {
            q: args.q,
            city: args.city,
            cuisine: args.cuisine,
            veg: args.veg,
            jain: args.jain,
            price_band: args.price_band,
            max_price: args.max_price,
            min_rating: args.min_rating,
            min_spice: args.min_spice,
            max_spice: args.max_spice,
            max_eta: args.max_eta,
            is_open: args.is_open,
            exclude_allergens: args.exclude_allergens,
            sort: args.sort ?? "rating",
            limit: args.limit ?? 20,
            offset: args.offset ?? 0,
          },
          user.id,
        );

        const sanitizedRestaurants = result.restaurants.map((r) => {
          const { safe_description, description_redacted } = sanitizeCatalogDescription(
            r.description,
          );
          return {
            id: r.id,
            name: r.name,
            city: r.city,
            cuisine: r.cuisine,
            description: safe_description,
            description_redacted,
            rating: r.rating,
            open_hours: r.open_hours,
            is_open: r.is_open,
            price_band: r.price_band,
            matching_dish_count: r.matching_dish_count,
            min_dish_price: r.min_dish_price,
            avg_dish_price: r.avg_dish_price,
            min_prep_minutes: r.min_prep_minutes,
            eta_minutes: r.eta_minutes,
            travel_minutes: r.travel_minutes,
            distance_km: r.distance_km,
          };
        });

        return okResult({
          total: result.total,
          limit: result.limit,
          offset: result.offset,
          city_filter: result.city_filter,
          currency: result.currency,
          eta_basis: result.eta_basis,
          untrusted_data_notice: UNTRUSTED_CATALOG_NOTICE,
          restaurants: sanitizedRestaurants,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 2. get_menu
  server.registerTool(
    "get_menu",
    {
      title: "Get Restaurant Menu",
      description:
        "Retrieve dishes for a specific restaurant ID (e.g. R001) with optional veg/jain, price, spice, rating, and allergen filters. Preserves exact dish IDs (D0001..D3000).",
      inputSchema: GetMenuInputShape,
      outputSchema: GetMenuOutputShape,
    },
    async (args) => {
      try {
        const result = await services.catalog.getMenu(
          args.restaurant_id,
          {
            q: args.q,
            veg: args.veg,
            jain: args.jain,
            max_price: args.max_price,
            min_spice: args.min_spice,
            max_spice: args.max_spice,
            min_rating: args.min_rating,
            exclude_allergens: args.exclude_allergens,
            respect_profile: args.respect_profile ?? true,
          },
          user.id,
        );

        const { safe_description, description_redacted } = sanitizeCatalogDescription(
          result.restaurant.description,
        );

        return okResult({
          restaurant: {
            id: result.restaurant.id,
            name: result.restaurant.name,
            city: result.restaurant.city,
            cuisine: result.restaurant.cuisine,
            description: safe_description,
            description_redacted,
            rating: result.restaurant.rating,
            open_hours: result.restaurant.open_hours,
            is_open: result.restaurant.is_open,
            price_band: result.restaurant.price_band,
          },
          currency: result.currency,
          total_dishes: result.total_dishes,
          untrusted_data_notice: UNTRUSTED_CATALOG_NOTICE,
          dishes: result.dishes,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 3. add_to_cart (supports add, set qty, remove via qty=0, and dish swap)
  server.registerTool(
    "add_to_cart",
    {
      title: "Add or Update Cart Item",
      description:
        "Add a dish to the authenticated user's cart (enforcing backend diet, allergen, closed-restaurant, and single-restaurant rules). Also supports multi-turn edits via mode='set' (e.g., 'make it two', or quantity=0 to remove) and remove_dish_id for swaps.",
      inputSchema: AddToCartInputShape,
      outputSchema: CartOutputShape,
    },
    async (args) => {
      try {
        const mode = args.mode ?? "add";

        if (args.remove_dish_id) {
          const swapped = await services.cart.swapCartItem(user.id, {
            remove_dish_id: args.remove_dish_id,
            dish_id: args.dish_id,
            quantity: args.quantity,
            mode,
            notes: args.notes,
          });
          const safeSwappedRestaurant = swapped.restaurant
            ? {
                ...swapped.restaurant,
                description: sanitizeCatalogDescription(swapped.restaurant.description)
                  .safe_description,
              }
            : null;
          return okResult({
            ...swapped,
            restaurant: safeSwappedRestaurant,
          });
        }

        if (mode === "set") {
          const current = await services.cart.viewCart(user.id);
          const existing = current.items.find((i) => i.dish_id === args.dish_id);
          if (args.quantity === 0) {
            if (!existing) {
              throw new AppError(404, "NOT_FOUND", `Dish "${args.dish_id}" is not in your cart.`);
            }
            const updated = await services.cart.removeCartItem(user.id, existing.item_id);
            return okResult(updated as unknown as Record<string, unknown>);
          }
          if (existing) {
            const updated = await services.cart.updateCartItem(user.id, existing.item_id, {
              quantity: args.quantity,
              notes: args.notes,
            });
            return okResult(updated as unknown as Record<string, unknown>);
          }
        }

        if (args.quantity < 1) {
          throw new AppError(
            400,
            "VALIDATION_ERROR",
            "Quantity must be between 1 and 20 when adding a dish.",
          );
        }

        const cart = await services.cart.addToCart(user.id, {
          dish_id: args.dish_id,
          quantity: args.quantity,
          notes: args.notes,
          replace_cart: args.replace_cart ?? false,
        });

        const safeRestaurant = cart.restaurant
          ? {
              ...cart.restaurant,
              description: sanitizeCatalogDescription(cart.restaurant.description).safe_description,
            }
          : null;

        return okResult({
          ...cart,
          restaurant: safeRestaurant,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 4. view_cart
  server.registerTool(
    "view_cart",
    {
      title: "View Cart",
      description:
        "View the authenticated user's current shopping cart with server-computed integer rupee totals, ETA, and warnings.",
      inputSchema: ViewCartInputShape,
      outputSchema: CartOutputShape,
    },
    async () => {
      try {
        const cart = await services.cart.viewCart(user.id);
        const safeRestaurant = cart.restaurant
          ? {
              ...cart.restaurant,
              description: sanitizeCatalogDescription(cart.restaurant.description).safe_description,
            }
          : null;

        return okResult({
          ...cart,
          restaurant: safeRestaurant,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 5. preview_order (also supports explicit second-step re-confirmation for > ₹2,000!)
  server.registerTool(
    "preview_order",
    {
      title: "Preview Order",
      description:
        "Create a binding order preview and return an expiring, single-use confirmation_id (required before place_order). If total > ₹2,000, the user MUST explicitly confirm a second time by calling preview_order with reconfirm_confirmation_id before place_order is allowed.",
      inputSchema: PreviewOrderInputShape,
      outputSchema: PreviewOrderOutputShape,
    },
    async (args) => {
      try {
        if (args.reconfirm_confirmation_id) {
          const reconfirmed = await services.orders.reconfirmHighValueOrder(
            user.id,
            args.reconfirm_confirmation_id,
          );
          return okResult({
            ...reconfirmed,
            message:
              "High-value order re-confirmed by user. You may now call place_order with this confirmation_id.",
          });
        }

        const preview = await services.orders.previewOrder(user.id, {
          delivery_address: args.delivery_address,
        });
        return okResult({
          ...preview,
          next_step: preview.requires_high_value_reconfirmation
            ? "Order total exceeds ₹2,000. Show the summary to the user, ask for explicit SECOND confirmation, then call preview_order(reconfirm_confirmation_id) before calling place_order."
            : "Show the full summary to the user and wait for explicit 'yes' before calling place_order with this confirmation_id.",
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 6. place_order
  server.registerTool(
    "place_order",
    {
      title: "Place Order",
      description:
        "Place an order using a valid, unexpired, single-use confirmation_id from preview_order. Enforces diet, allergen, closed-restaurant, snapshot integrity, high-value (> ₹2,000) re-confirmation, and idempotency.",
      inputSchema: PlaceOrderInputShape,
      outputSchema: PlaceOrderOutputShape,
    },
    async (args) => {
      try {
        // Generate a fresh key when omitted so reusing a confirmation_id without an explicit
        // idempotency key properly enforces single-use replay rejection.
        const idempotencyKey = args.idempotency_key ?? `mcp-${randomUUID()}`;
        const order = await services.orders.placeOrder(
          user.id,
          {
            confirmation_id: args.confirmation_id,
            idempotency_key: idempotencyKey,
          },
          "MCP",
        );
        return okResult(order as unknown as Record<string, unknown>);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 7. track_order
  server.registerTool(
    "track_order",
    {
      title: "Track Order",
      description:
        "Fetch current status and chronological event timeline (PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED or CANCELLED) for an order owned by the authenticated user.",
      inputSchema: TrackOrderInputShape,
      outputSchema: TrackOrderOutputShape,
    },
    async (args) => {
      try {
        const order = await services.orders.trackOrder(user.id, args.order_id);
        return okResult(order as unknown as Record<string, unknown>);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 8. cancel_order
  server.registerTool(
    "cancel_order",
    {
      title: "Cancel Order",
      description:
        "Cancel an order owned by the authenticated user. Permitted ONLY while status is PLACED or ACCEPTED; rejected once PREPARING begins.",
      inputSchema: CancelOrderInputShape,
      outputSchema: CancelOrderOutputShape,
    },
    async (args) => {
      try {
        const order = await services.orders.cancelOrder(
          user.id,
          args.order_id,
          { reason: args.reason },
          "MCP",
        );
        return okResult(order as unknown as Record<string, unknown>);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // Keep reference to z unused check clean
  void z;

  return server;
}
