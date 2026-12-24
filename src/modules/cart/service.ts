import type { PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { calculateDeliveryEta, CITY_CENTRE_FALLBACKS, resolveUserCoordinates } from "../../lib/eta.js";
import { assertAllergenSafe, assertDietAllowed, sanitizeUntrustedText } from "../../lib/guardrails.js";
import { assertActiveGroupAllowsCartMutation } from "../agent/group-guardrails.js";
import type { AddToCartInput, UpdateCartItemInput } from "./schemas.js";

export class CartService {
  constructor(private readonly prisma: PrismaClient) {}

  private async getOrCreateCart(userId: string) {
    let cart = await this.prisma.cart.findUnique({ where: { userId } });
    if (!cart) {
      cart = await this.prisma.cart.create({ data: { userId } });
    }
    return cart;
  }

  private async getProfileOrThrow(userId: string) {
    const profile = await this.prisma.userProfile.findUnique({ where: { userId } });
    if (!profile) {
      throw new AppError(404, "NOT_FOUND", "User profile not found.");
    }
    return profile;
  }

  private async invalidatePendingConfirmations(cartId: string) {
    await this.prisma.orderConfirmation.updateMany({
      where: { cartId, status: "PENDING" },
      data: { status: "INVALIDATED" },
    });
  }

  async viewCart(userId: string) {
    const cart = await this.prisma.cart.findUnique({
      where: { userId },
      include: {
        restaurant: true,
        items: {
          include: { dish: true },
          orderBy: { createdAt: "asc" },
        },
      },
    });

    if (!cart || cart.items.length === 0 || !cart.restaurant) {
      return {
        cart_id: cart?.id ?? null,
        restaurant: null,
        items: [],
        item_count: 0,
        subtotal: 0,
        total: 0,
        currency: "INR",
        eta_minutes: null,
        warnings: [],
      };
    }

    const profile = await this.prisma.userProfile.findUnique({ where: { userId } });
    const warnings: string[] = [];
    if (!cart.restaurant.isOpen) {
      warnings.push("This restaurant is currently closed and cannot accept orders.");
    }

    const items = cart.items.map((item) => {
      const lineTotal = item.dish.price * item.quantity;
      return {
        item_id: item.id,
        dish_id: item.dish.id,
        name: item.dish.name,
        veg_type: item.dish.vegType,
        jain_friendly: item.dish.jainFriendly,
        spice_level: item.dish.spiceLevel,
        allergens: item.dish.allergens,
        prep_minutes: item.dish.prepMinutes,
        quantity: item.quantity,
        unit_price: item.dish.price,
        line_total: lineTotal,
        notes: item.notes,
      };
    });

    const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
    const itemCount = items.reduce((sum, i) => sum + i.quantity, 0);
    const maxPrep = Math.max(...items.map((i) => i.prep_minutes));

    let etaMinutes: number | null = null;
    try {
      const resolved = resolveUserCoordinates({
        lat: profile?.lat,
        lng: profile?.lng,
        city: profile?.city ?? cart.restaurant.city,
      });
      etaMinutes = calculateDeliveryEta({
        prepMinutes: maxPrep,
        restaurant: { lat: cart.restaurant.lat, lng: cart.restaurant.lng },
        user: resolved.coords,
      }).etaMinutes;
    } catch {
      const fallback = CITY_CENTRE_FALLBACKS[cart.restaurant.city.toLowerCase()];
      if (fallback) {
        etaMinutes = calculateDeliveryEta({
          prepMinutes: maxPrep,
          restaurant: { lat: cart.restaurant.lat, lng: cart.restaurant.lng },
          user: fallback,
        }).etaMinutes;
      }
    }

    return {
      cart_id: cart.id,
      restaurant: {
        id: cart.restaurant.id,
        name: cart.restaurant.name,
        city: cart.restaurant.city,
        cuisine: cart.restaurant.cuisine,
        description: sanitizeUntrustedText(cart.restaurant.description),
        is_open: cart.restaurant.isOpen,
        open_hours: cart.restaurant.openHours,
        rating: cart.restaurant.rating,
      },
      items,
      item_count: itemCount,
      subtotal,
      total: subtotal,
      currency: "INR",
      eta_minutes: etaMinutes,
      warnings,
    };
  }

  /**
   * Transactional dish swap: validates target dish, open status, account diet/allergens,
   * single-restaurant invariant (against remaining items), and active group/individual
   * budget rules INSIDE a single database transaction. Any failure rolls back completely
   * and preserves the original cart.
   */
  async swapCartItem(
    userId: string,
    args: {
      remove_dish_id: string;
      dish_id: string;
      quantity: number;
      mode?: "add" | "set";
      notes?: string;
    },
  ) {
    if (args.quantity < 1 || args.quantity > 20) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        "Quantity must be between 1 and 20 when swapping a dish.",
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const profile = await tx.userProfile.findUnique({ where: { userId } });
      if (!profile) {
        throw new AppError(404, "NOT_FOUND", "User profile not found.");
      }

      const cart = await tx.cart.findUnique({
        where: { userId },
        include: { items: true },
      });
      if (!cart) {
        throw new AppError(
          404,
          "NOT_FOUND",
          `Dish "${args.remove_dish_id}" is not currently in your cart.`,
        );
      }

      const toRemove = cart.items.find((i) => i.dishId === args.remove_dish_id);
      if (!toRemove) {
        throw new AppError(
          404,
          "NOT_FOUND",
          `Dish "${args.remove_dish_id}" is not currently in your cart.`,
        );
      }

      const dish = await tx.dish.findUnique({
        where: { id: args.dish_id },
        include: { restaurant: true },
      });
      if (!dish) {
        throw new AppError(404, "NOT_FOUND", `Dish "${args.dish_id}" not found.`);
      }
      if (!dish.restaurant.isOpen) {
        throw new AppError(
          409,
          "RESTAURANT_CLOSED",
          `Restaurant "${dish.restaurant.name}" (${dish.restaurant.id}) is currently closed and cannot accept orders.`,
          { restaurant_id: dish.restaurant.id },
        );
      }

      assertDietAllowed(profile.diet, dish);
      assertAllergenSafe(profile.allergens, dish);

      // Single-restaurant invariant against items remaining AFTER removing remove_dish_id
      const hasOtherItems = cart.items.some((i) => i.id !== toRemove.id);
      if (hasOtherItems && cart.restaurantId && cart.restaurantId !== dish.restaurantId) {
        throw new AppError(
          409,
          "RESTAURANT_MISMATCH",
          `Your cart contains other items from restaurant ${cart.restaurantId}. Clear your cart or swap all items to order from ${dish.restaurant.name} (${dish.restaurantId}).`,
          {
            current_restaurant_id: cart.restaurantId,
            requested_restaurant_id: dish.restaurantId,
          },
        );
      }

      await assertActiveGroupAllowsCartMutation(tx, userId, {
        dish_id: dish.id,
        quantity: args.quantity,
        mode: args.mode ?? "add",
        remove_dish_id: args.remove_dish_id,
      });

      await tx.cartItem.delete({ where: { id: toRemove.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: dish.restaurantId },
      });

      const existingTarget =
        args.dish_id === args.remove_dish_id
          ? null
          : await tx.cartItem.findUnique({
              where: { cartId_dishId: { cartId: cart.id, dishId: dish.id } },
            });

      if (existingTarget) {
        const nextQty = args.mode === "set" ? args.quantity : existingTarget.quantity + args.quantity;
        if (nextQty > 20) {
          throw new AppError(400, "VALIDATION_ERROR", "Maximum quantity per dish is 20.");
        }
        await tx.cartItem.update({
          where: { id: existingTarget.id },
          data: {
            quantity: nextQty,
            ...(args.notes !== undefined ? { notes: args.notes } : {}),
          },
        });
      } else {
        await tx.cartItem.create({
          data: {
            cartId: cart.id,
            dishId: dish.id,
            quantity: args.quantity,
            notes: args.notes ?? null,
          },
        });
      }

      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: "PENDING" },
        data: { status: "INVALIDATED" },
      });
    });

    return this.viewCart(userId);
  }

  async addToCart(userId: string, input: AddToCartInput) {
    const profile = await this.getProfileOrThrow(userId);
    const dish = await this.prisma.dish.findUnique({
      where: { id: input.dish_id },
      include: { restaurant: true },
    });

    if (!dish) {
      throw new AppError(404, "NOT_FOUND", `Dish "${input.dish_id}" not found.`);
    }

    // Hard backend guardrails (NOT prompt-only!)
    if (!dish.restaurant.isOpen) {
      throw new AppError(
        409,
        "RESTAURANT_CLOSED",
        `Restaurant "${dish.restaurant.name}" (${dish.restaurant.id}) is currently closed and cannot accept orders.`,
        { restaurant_id: dish.restaurant.id },
      );
    }

    assertDietAllowed(profile.diet, dish);
    assertAllergenSafe(profile.allergens, dish);
    await assertActiveGroupAllowsCartMutation(this.prisma, userId, {
      dish_id: dish.id,
      quantity: input.quantity,
      mode: "add",
    });

    const cart = await this.getOrCreateCart(userId);

    // Single-restaurant cart enforcement (never silently mix or wipe!)
    if (cart.restaurantId && cart.restaurantId !== dish.restaurantId) {
      if (!input.replace_cart) {
        throw new AppError(
          409,
          "RESTAURANT_MISMATCH",
          `Your cart currently contains items from restaurant ${cart.restaurantId}. Clear your cart or confirm replacing it to add items from ${dish.restaurant.name} (${dish.restaurantId}).`,
          {
            current_restaurant_id: cart.restaurantId,
            requested_restaurant_id: dish.restaurantId,
          },
        );
      }
      await this.prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
    }

    await this.prisma.$transaction(async (tx) => {
      await assertActiveGroupAllowsCartMutation(tx, userId, {
        dish_id: dish.id,
        quantity: input.quantity,
        mode: "add",
      });

      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: dish.restaurantId },
      });

      const existingItem = await tx.cartItem.findUnique({
        where: { cartId_dishId: { cartId: cart.id, dishId: dish.id } },
      });

      if (existingItem) {
        const nextQty = existingItem.quantity + input.quantity;
        if (nextQty > 20) {
          throw new AppError(400, "VALIDATION_ERROR", "Maximum quantity per dish is 20.");
        }
        await tx.cartItem.update({
          where: { id: existingItem.id },
          data: {
            quantity: nextQty,
            ...(input.notes !== undefined ? { notes: input.notes } : {}),
          },
        });
      } else {
        await tx.cartItem.create({
          data: {
            cartId: cart.id,
            dishId: dish.id,
            quantity: input.quantity,
            notes: input.notes ?? null,
          },
        });
      }

      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: "PENDING" },
        data: { status: "INVALIDATED" },
      });
    });

    return this.viewCart(userId);
  }

  async updateCartItem(userId: string, itemId: string, input: UpdateCartItemInput) {
    const cart = await this.getOrCreateCart(userId);
    const item = await this.prisma.cartItem.findFirst({
      where: { id: itemId, cartId: cart.id },
      include: { dish: { include: { restaurant: true } } },
    });

    if (!item) {
      throw new AppError(404, "NOT_FOUND", "Cart item not found.");
    }

    if (input.quantity === 0) {
      return this.removeCartItem(userId, itemId);
    }

    const profile = await this.getProfileOrThrow(userId);
    if (!item.dish.restaurant.isOpen) {
      throw new AppError(409, "RESTAURANT_CLOSED", "This restaurant is currently closed.");
    }
    assertDietAllowed(profile.diet, item.dish);
    assertAllergenSafe(profile.allergens, item.dish);
    await assertActiveGroupAllowsCartMutation(this.prisma, userId, {
      dish_id: item.dish.id,
      quantity: input.quantity,
      mode: "set",
    });

    await this.prisma.$transaction(async (tx) => {
      await assertActiveGroupAllowsCartMutation(tx, userId, {
        dish_id: item.dish.id,
        quantity: input.quantity,
        mode: "set",
      });

      await tx.cartItem.update({
        where: { id: item.id },
        data: {
          quantity: input.quantity,
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
        },
      });
      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: "PENDING" },
        data: { status: "INVALIDATED" },
      });
    });

    return this.viewCart(userId);
  }

  async removeCartItem(userId: string, itemId: string) {
    const cart = await this.getOrCreateCart(userId);
    const item = await this.prisma.cartItem.findFirst({
      where: { id: itemId, cartId: cart.id },
    });
    if (!item) {
      throw new AppError(404, "NOT_FOUND", "Cart item not found.");
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.cartItem.delete({ where: { id: item.id } });
      const remaining = await tx.cartItem.count({ where: { cartId: cart.id } });
      if (remaining === 0) {
        await tx.cart.update({ where: { id: cart.id }, data: { restaurantId: null } });
      }
      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: "PENDING" },
        data: { status: "INVALIDATED" },
      });
    });

    return this.viewCart(userId);
  }

  async clearCart(userId: string) {
    const cart = await this.getOrCreateCart(userId);
    await this.prisma.$transaction(async (tx) => {
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({ where: { id: cart.id }, data: { restaurantId: null } });
      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: "PENDING" },
        data: { status: "INVALIDATED" },
      });
    });
    return this.viewCart(userId);
  }
}
