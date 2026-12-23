import { randomBytes } from "node:crypto";
import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import type { OrderEventSource } from "../../generated/prisma/enums.js";
import type { AppConfig } from "../../lib/config.js";
import { AppError } from "../../lib/errors.js";
import { calculateDeliveryEta, CITY_CENTRE_FALLBACKS, resolveUserCoordinates } from "../../lib/eta.js";
import {
  assertAllergenSafe,
  assertDietAllowed,
  assertValidOrderTransition,
  computeCartSnapshotHash,
  type CartSnapshotItem,
} from "../../lib/guardrails.js";
import { assertActiveGroupAllowsOrder } from "../agent/group-guardrails.js";
import type { CancelOrderInput, PlaceOrderInput, PreviewOrderInput } from "./schemas.js";
import type { OrderStatusSimulator } from "./simulator.js";

function generateOrderNumber(): string {
  const year = new Date().getUTCFullYear();
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return `TG-${year}-${suffix}`;
}

export class OrderService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: AppConfig,
    private readonly simulator: OrderStatusSimulator,
  ) {}

  private buildSnapshot(
    items: Array<{
      dish: {
        id: string;
        name: string;
        price: number;
        vegType: CartSnapshotItem["veg_type"];
        jainFriendly: boolean;
        allergens: string[];
        prepMinutes: number;
      };
      quantity: number;
      notes: string | null;
    }>,
  ): { snapshotItems: CartSnapshotItem[]; subtotal: number; maxPrepMinutes: number } {
    const snapshotItems: CartSnapshotItem[] = items.map((item) => ({
      dish_id: item.dish.id,
      dish_name: item.dish.name,
      quantity: item.quantity,
      unit_price: item.dish.price,
      line_total: item.dish.price * item.quantity,
      veg_type: item.dish.vegType,
      jain_friendly: item.dish.jainFriendly,
      allergens: item.dish.allergens,
      notes: item.notes,
    }));
    const subtotal = snapshotItems.reduce((sum, i) => sum + i.line_total, 0);
    const maxPrepMinutes = Math.max(...items.map((i) => i.dish.prepMinutes));
    return { snapshotItems, subtotal, maxPrepMinutes };
  }

  private formatOrder(order: {
    id: string;
    orderNumber: string;
    userId: string;
    restaurantId: string;
    confirmationId: string;
    status: string;
    subtotal: number;
    total: number;
    deliveryAddress: string;
    deliveryLat: number | null;
    deliveryLng: number | null;
    etaMinutes: number | null;
    placedAt: Date;
    updatedAt: Date;
    restaurant: { id: string; name: string; city: string; cuisine: string };
    items: Array<{
      id: string;
      dishId: string | null;
      dishNameSnapshot: string;
      unitPriceSnapshot: number;
      quantity: number;
      lineTotal: number;
      vegTypeSnapshot: string;
      jainFriendlySnapshot: boolean;
      allergensSnapshot: string[];
      notes: string | null;
    }>;
    events: Array<{
      id: string;
      fromStatus: string | null;
      toStatus: string;
      source: string;
      reason: string | null;
      createdAt: Date;
    }>;
  }) {
    return {
      order_id: order.id,
      order_number: order.orderNumber,
      status: order.status,
      restaurant: order.restaurant,
      items: order.items.map((item) => ({
        dish_id: item.dishId,
        name: item.dishNameSnapshot,
        unit_price: item.unitPriceSnapshot,
        quantity: item.quantity,
        line_total: item.lineTotal,
        veg_type: item.vegTypeSnapshot,
        jain_friendly: item.jainFriendlySnapshot,
        allergens: item.allergensSnapshot,
        notes: item.notes,
      })),
      item_count: order.items.reduce((sum, item) => sum + item.quantity, 0),
      can_cancel: order.status === "PLACED" || order.status === "ACCEPTED",
      subtotal: order.subtotal,
      total: order.total,
      currency: "INR",
      delivery_address: order.deliveryAddress,
      eta_minutes: order.etaMinutes,
      placed_at: order.placedAt.toISOString(),
      updated_at: order.updatedAt.toISOString(),
      events: order.events.map((e) => ({
        id: e.id,
        from_status: e.fromStatus,
        to_status: e.toStatus,
        source: e.source,
        reason: e.reason,
        created_at: e.createdAt.toISOString(),
      })),
    };
  }

  async previewOrder(userId: string, input: PreviewOrderInput = {}) {
    const profile = await this.prisma.userProfile.findUnique({ where: { userId } });
    if (!profile) {
      throw new AppError(404, "NOT_FOUND", "User profile not found.");
    }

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
      throw new AppError(409, "CART_EMPTY", "Your cart is empty. Add items before previewing an order.");
    }

    if (!cart.restaurant.isOpen) {
      throw new AppError(
        409,
        "RESTAURANT_CLOSED",
        `Restaurant "${cart.restaurant.name}" (${cart.restaurant.id}) is closed and cannot accept orders.`,
      );
    }

    const deliveryAddress = (input.delivery_address ?? profile.address ?? "").trim();
    if (!deliveryAddress) {
      throw new AppError(
        400,
        "DELIVERY_ADDRESS_REQUIRED",
        "A delivery address is required before previewing an order.",
      );
    }

    // Re-validate diet & allergen guardrails on every cart item
    for (const item of cart.items) {
      assertDietAllowed(profile.diet, item.dish);
      assertAllergenSafe(profile.allergens, item.dish);
    }
    // Re-validate active server-side group constraints (REST + MCP + UI)
    await assertActiveGroupAllowsOrder(this.prisma, userId);

    const { snapshotItems, subtotal, maxPrepMinutes } = this.buildSnapshot(cart.items);
    const total = subtotal; // No invented tax or delivery fee

    const coords =
      (() => {
        try {
          return resolveUserCoordinates({
            lat: input.lat ?? profile.lat,
            lng: input.lng ?? profile.lng,
            city: profile.city ?? cart.restaurant.city,
          }).coords;
        } catch {
          return CITY_CENTRE_FALLBACKS[cart.restaurant.city.toLowerCase()];
        }
      })() ?? null;

    const eta = coords
      ? calculateDeliveryEta({
          prepMinutes: maxPrepMinutes,
          restaurant: { lat: cart.restaurant.lat, lng: cart.restaurant.lng },
          user: coords,
        })
      : null;

    const snapshotHash = computeCartSnapshotHash({
      userId,
      restaurantId: cart.restaurant.id,
      deliveryAddress,
      items: snapshotItems,
      quotedTotal: total,
    });

    const needsReconfirmHighValue = total > this.config.highValueReconfirmThreshold;
    const expiresAt = new Date(Date.now() + this.config.confirmationTtlMinutes * 60 * 1000);

    const confirmation = await this.prisma.$transaction(async (tx) => {
      // Invalidate any previous pending confirmations for this cart
      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: "PENDING" },
        data: { status: "INVALIDATED" },
      });

      return tx.orderConfirmation.create({
        data: {
          userId,
          cartId: cart.id,
          restaurantId: cart.restaurant!.id,
          cartSnapshotJson: snapshotItems as unknown as Prisma.InputJsonValue,
          cartSnapshotHash: snapshotHash,
          quotedTotal: total,
          deliveryAddress,
          needsReconfirmHighValue,
          status: "PENDING",
          expiresAt,
        },
      });
    });

    return {
      confirmation_id: confirmation.id,
      status: confirmation.status,
      expires_at: confirmation.expiresAt.toISOString(),
      restaurant: {
        id: cart.restaurant.id,
        name: cart.restaurant.name,
        city: cart.restaurant.city,
        cuisine: cart.restaurant.cuisine,
        is_open: cart.restaurant.isOpen,
      },
      items: snapshotItems,
      subtotal,
      total,
      currency: "INR",
      delivery_address: deliveryAddress,
      eta_minutes: eta?.etaMinutes ?? null,
      requires_explicit_confirmation: true,
      requires_high_value_reconfirmation: needsReconfirmHighValue,
      high_value_threshold: this.config.highValueReconfirmThreshold,
    };
  }

  /**
   * Explicit second confirmation required ONLY when quoted_total > ₹2,000.
   */
  async reconfirmHighValueOrder(userId: string, confirmationId: string) {
    const confirmation = await this.prisma.orderConfirmation.findFirst({
      where: { id: confirmationId, userId },
    });

    if (!confirmation) {
      throw new AppError(404, "CONFIRMATION_INVALID", "Order confirmation not found.");
    }
    if (confirmation.status === "USED") {
      throw new AppError(409, "CONFIRMATION_ALREADY_USED", "This confirmation has already been used.");
    }
    if (confirmation.status !== "PENDING") {
      throw new AppError(
        409,
        "CONFIRMATION_INVALID",
        `Confirmation cannot be reconfirmed while status is ${confirmation.status}.`,
      );
    }
    if (Date.now() > confirmation.expiresAt.getTime()) {
      await this.prisma.orderConfirmation.update({
        where: { id: confirmation.id },
        data: { status: "EXPIRED" },
      });
      throw new AppError(
        410,
        "CONFIRMATION_EXPIRED",
        "Order confirmation has expired. Please run preview_order again.",
      );
    }

    const updated = await this.prisma.orderConfirmation.update({
      where: { id: confirmation.id },
      data: { reconfirmedAt: new Date() },
    });

    return {
      confirmation_id: updated.id,
      status: updated.status,
      quoted_total: updated.quotedTotal,
      reconfirmed_at: updated.reconfirmedAt!.toISOString(),
      expires_at: updated.expiresAt.toISOString(),
      ready_to_place: true,
    };
  }

  /**
   * Transactional, idempotent, concurrency-safe order placement.
   * Rejects missing/invalid/expired/reused/wrong-user/drifted confirmations,
   * missing >₹2,000 re-confirmation, closed restaurants, diet violations, and allergens.
   */
  async placeOrder(
    userId: string,
    input: PlaceOrderInput,
    source: OrderEventSource = "USER",
  ) {
    const createdOrExisting = await this.prisma.$transaction(async (tx) => {
      // 1. Idempotency replay check (fast path before consuming confirmation)
      const existingByKey = await tx.order.findUnique({
        where: {
          userId_idempotencyKey: { userId, idempotencyKey: input.idempotency_key },
        },
        include: {
          restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
          items: true,
          events: { orderBy: { createdAt: "asc" } },
        },
      });
      if (existingByKey) {
        return { order: existingByKey, idempotentReplay: true };
      }

      // 2. Row-level FOR UPDATE lock prevents concurrent double-placement race conditions
      const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM order_confirmations
        WHERE id = ${input.confirmation_id}::uuid
        FOR UPDATE
      `;
      if (lockedRows.length === 0) {
        throw new AppError(404, "CONFIRMATION_INVALID", "Order confirmation not found.");
      }

      const confirmation = await tx.orderConfirmation.findUniqueOrThrow({
        where: { id: input.confirmation_id },
      });

      // Strict per-user isolation (do not leak other users' confirmations)
      if (confirmation.userId !== userId) {
        throw new AppError(404, "CONFIRMATION_INVALID", "Order confirmation not found.");
      }

      if (confirmation.status === "USED") {
        throw new AppError(
          409,
          "CONFIRMATION_ALREADY_USED",
          "This confirmation ID has already been used. Please create a new preview.",
        );
      }

      if (confirmation.status === "EXPIRED") {
        throw new AppError(
          410,
          "CONFIRMATION_EXPIRED",
          "This confirmation ID has expired. Please create a new preview.",
        );
      }

      if (confirmation.status !== "PENDING") {
        throw new AppError(
          409,
          "CONFIRMATION_INVALID",
          `This confirmation ID is no longer valid (status: ${confirmation.status}). Please preview your order again.`,
        );
      }

      if (Date.now() > confirmation.expiresAt.getTime()) {
        await tx.orderConfirmation.update({
          where: { id: confirmation.id },
          data: { status: "EXPIRED" },
        });
        throw new AppError(
          410,
          "CONFIRMATION_EXPIRED",
          "This confirmation ID has expired. Please preview your order again.",
        );
      }

      // 3. High-value > ₹2,000 re-confirmation guardrail (enforced in backend code!)
      if (confirmation.needsReconfirmHighValue && !confirmation.reconfirmedAt) {
        throw new AppError(
          409,
          "HIGH_VALUE_RECONFIRM_REQUIRED",
          `Order total (₹${confirmation.quotedTotal}) exceeds ₹${this.config.highValueReconfirmThreshold}. Explicit second confirmation is required before placing this order.`,
          {
            confirmation_id: confirmation.id,
            quoted_total: confirmation.quotedTotal,
            threshold: this.config.highValueReconfirmThreshold,
          },
        );
      }

      // 4. Re-load live profile, cart, restaurant & dishes
      const profile = await tx.userProfile.findUnique({ where: { userId } });
      if (!profile) {
        throw new AppError(404, "NOT_FOUND", "User profile not found.");
      }

      const cart = await tx.cart.findUnique({
        where: { id: confirmation.cartId },
        include: {
          restaurant: true,
          items: {
            include: { dish: true },
            orderBy: { createdAt: "asc" },
          },
        },
      });

      if (!cart || cart.userId !== userId || cart.items.length === 0 || !cart.restaurant) {
        throw new AppError(409, "CART_CHANGED_SINCE_PREVIEW", "Your cart changed since preview. Please preview again.");
      }

      if (cart.restaurant.id !== confirmation.restaurantId) {
        throw new AppError(409, "CART_CHANGED_SINCE_PREVIEW", "Your cart restaurant changed since preview. Please preview again.");
      }

      if (!cart.restaurant.isOpen) {
        throw new AppError(
          409,
          "RESTAURANT_CLOSED",
          `Restaurant "${cart.restaurant.name}" (${cart.restaurant.id}) is closed and cannot accept orders.`,
        );
      }

      // Re-validate diet & allergen guardrails inside the transaction
      for (const item of cart.items) {
        assertDietAllowed(profile.diet, item.dish);
        assertAllergenSafe(profile.allergens, item.dish);
      }
      // Re-validate active group constraints inside the transaction
      await assertActiveGroupAllowsOrder(tx, userId);

      const { snapshotItems, subtotal, maxPrepMinutes } = this.buildSnapshot(cart.items);
      const total = subtotal;

      // 5. Verify cart snapshot hash has not drifted
      const liveHash = computeCartSnapshotHash({
        userId,
        restaurantId: cart.restaurant.id,
        deliveryAddress: confirmation.deliveryAddress,
        items: snapshotItems,
        quotedTotal: total,
      });

      if (liveHash !== confirmation.cartSnapshotHash || total !== confirmation.quotedTotal) {
        await tx.orderConfirmation.update({
          where: { id: confirmation.id },
          data: { status: "INVALIDATED" },
        });
        throw new AppError(
          409,
          "CART_CHANGED_SINCE_PREVIEW",
          "Your cart or prices changed since preview. Please run preview_order again.",
        );
      }

      const coords =
        (() => {
          try {
            return resolveUserCoordinates({
              lat: profile.lat,
              lng: profile.lng,
              city: profile.city ?? cart.restaurant.city,
            }).coords;
          } catch {
            return CITY_CENTRE_FALLBACKS[cart.restaurant.city.toLowerCase()];
          }
        })() ?? null;

      const etaMinutes = coords
        ? calculateDeliveryEta({
            prepMinutes: maxPrepMinutes,
            restaurant: { lat: cart.restaurant.lat, lng: cart.restaurant.lng },
            user: coords,
          }).etaMinutes
        : null;

      // 6. Atomically consume confirmation, create order + snapshots + initial event, clear cart
      await tx.orderConfirmation.update({
        where: { id: confirmation.id },
        data: { status: "USED", usedAt: new Date() },
      });

      const order = await tx.order.create({
        data: {
          orderNumber: generateOrderNumber(),
          userId,
          restaurantId: cart.restaurant.id,
          confirmationId: confirmation.id,
          idempotencyKey: input.idempotency_key,
          status: "PLACED",
          subtotal,
          total,
          deliveryAddress: confirmation.deliveryAddress,
          deliveryLat: coords?.lat ?? null,
          deliveryLng: coords?.lng ?? null,
          etaMinutes,
          items: {
            create: snapshotItems.map((item) => ({
              dishId: item.dish_id,
              dishNameSnapshot: item.dish_name,
              unitPriceSnapshot: item.unit_price,
              quantity: item.quantity,
              lineTotal: item.line_total,
              vegTypeSnapshot: item.veg_type,
              jainFriendlySnapshot: item.jain_friendly,
              allergensSnapshot: item.allergens,
              notes: item.notes,
            })),
          },
          events: {
            create: {
              actorUserId: userId,
              fromStatus: null,
              toStatus: "PLACED",
              source,
              reason: "Order placed after explicit confirmation",
            },
          },
        },
        include: {
          restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
          items: true,
          events: { orderBy: { createdAt: "asc" } },
        },
      });

      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({ where: { id: cart.id }, data: { restaurantId: null } });

      return { order, idempotentReplay: false };
    });

    if (!createdOrExisting.idempotentReplay) {
      this.simulator.emitTransition({
        order_id: createdOrExisting.order.id,
        order_number: createdOrExisting.order.orderNumber,
        user_id: userId,
        from_status: null,
        to_status: "PLACED",
        source,
        reason: "Order placed after explicit confirmation",
        created_at: createdOrExisting.order.placedAt.toISOString(),
      });
    }

    return {
      ...this.formatOrder(createdOrExisting.order),
      idempotent_replay: createdOrExisting.idempotentReplay,
    };
  }

  async listOrders(userId: string) {
    const orders = await this.prisma.order.findMany({
      where: { userId },
      include: {
        restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
        items: true,
        events: { orderBy: { createdAt: "asc" } },
      },
      orderBy: { placedAt: "desc" },
    });
    return {
      total: orders.length,
      orders: orders.map((o) => this.formatOrder(o)),
    };
  }

  async trackOrder(userId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: {
        restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
        items: true,
        events: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!order) {
      throw new AppError(404, "NOT_FOUND", "Order not found.");
    }
    return this.formatOrder(order);
  }

  async cancelOrder(
    userId: string,
    orderId: string,
    input: CancelOrderInput = {},
    source: OrderEventSource = "USER",
  ) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({ where: { id: orderId, userId } });
      if (!order) {
        throw new AppError(404, "NOT_FOUND", "Order not found.");
      }

      // Enforces exact rule: cancellation allowed ONLY in PLACED or ACCEPTED.
      assertValidOrderTransition(order.status, "CANCELLED");

      const cond = await tx.order.updateMany({
        where: { id: order.id, userId, status: order.status },
        data: { status: "CANCELLED" },
      });
      if (cond.count === 0) {
        throw new AppError(
          409,
          "INVALID_ORDER_TRANSITION",
          "Order status changed concurrently and could not be cancelled.",
        );
      }

      await tx.orderEvent.create({
        data: {
          orderId: order.id,
          actorUserId: userId,
          fromStatus: order.status,
          toStatus: "CANCELLED",
          source,
          reason: input.reason ?? "Cancelled by user",
        },
      });

      const full = await tx.order.findUniqueOrThrow({
        where: { id: order.id },
        include: {
          restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
          items: true,
          events: { orderBy: { createdAt: "asc" } },
        },
      });
      return { full, previousStatus: order.status };
    });

    this.simulator.emitTransition({
      order_id: updated.full.id,
      order_number: updated.full.orderNumber,
      user_id: userId,
      from_status: updated.previousStatus,
      to_status: "CANCELLED",
      source,
      reason: input.reason ?? "Cancelled by user",
      created_at: new Date().toISOString(),
    });

    return {
      ...this.formatOrder(updated.full),
      previous_status: updated.previousStatus,
    };
  }
}
