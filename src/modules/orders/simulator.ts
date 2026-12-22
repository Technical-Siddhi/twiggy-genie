import { EventEmitter } from "node:events";
import type { PrismaClient } from "../../generated/prisma/client.js";
import type { OrderEventSource, OrderStatus } from "../../generated/prisma/enums.js";
import { FORWARD_NEXT_STATUS } from "../../lib/guardrails.js";

export interface OrderTransitionPayload {
  order_id: string;
  order_number: string;
  user_id: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  source: OrderEventSource;
  reason: string | null;
  created_at: string;
}

/**
 * Automatic Order Status Simulator driving the EXACT required challenge lifecycle:
 *   PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
 *
 * - Uses atomic conditional updates inside PostgreSQL transactions so it never races
 *   with cancel_order or skips statuses.
 * - Broadcasts every transition via EventEmitter for seamless SSE/WebSocket streaming.
 */
export class OrderStatusSimulator extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly intervalMs: number,
  ) {
    super();
  }

  emitTransition(payload: OrderTransitionPayload) {
    this.emit("order_event", payload);
  }

  start() {
    if (this.timer || this.intervalMs <= 0) return;
    this.timer = setInterval(() => {
      void this.tickOnce().catch(() => {
        // Errors are intentionally ignored on background ticks so the server stays healthy;
        // individual orders retry on the next tick.
      });
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Advances ONE specific order by one legal forward step.
   * Returns null if already terminal (DELIVERED or CANCELLED) or missing.
   */
  async advanceOrderOnce(orderId: string): Promise<OrderTransitionPayload | null> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return null;

    const nextStatus = FORWARD_NEXT_STATUS[order.status];
    if (!nextStatus) return null;

    const event = await this.prisma.$transaction(async (tx) => {
      // Atomic conditional update prevents racing with cancel_order or duplicate ticks.
      const updated = await tx.order.updateMany({
        where: { id: order.id, status: order.status },
        data: { status: nextStatus },
      });
      if (updated.count === 0) return null;

      const created = await tx.orderEvent.create({
        data: {
          orderId: order.id,
          fromStatus: order.status,
          toStatus: nextStatus,
          source: "SIMULATOR",
          reason: `Simulated progression to ${nextStatus}`,
        },
      });
      return created;
    });

    if (!event) return null;

    const payload: OrderTransitionPayload = {
      order_id: order.id,
      order_number: order.orderNumber,
      user_id: order.userId,
      from_status: event.fromStatus,
      to_status: event.toStatus,
      source: event.source,
      reason: event.reason,
      created_at: event.createdAt.toISOString(),
    };
    this.emitTransition(payload);
    return payload;
  }

  /**
   * Advances all currently active (non-terminal) orders by one step.
   */
  async tickOnce(): Promise<OrderTransitionPayload[]> {
    if (this.isTicking) return [];
    this.isTicking = true;
    try {
      const activeOrders = await this.prisma.order.findMany({
        where: {
          status: { in: ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"] },
        },
        select: { id: true },
        take: 100,
      });

      const results: OrderTransitionPayload[] = [];
      for (const o of activeOrders) {
        const res = await this.advanceOrderOnce(o.id);
        if (res) results.push(res);
      }
      return results;
    } finally {
      this.isTicking = false;
    }
  }
}
