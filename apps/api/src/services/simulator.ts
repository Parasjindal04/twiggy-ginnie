import { EventEmitter } from 'node:events';
import { eq } from 'drizzle-orm';
import { ACTIVE_ORDER_FLOW, type OrderStatus } from '@twiggy/shared';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { orderEvents, orders } from '../db/schema.js';

export interface OrderUpdateEvent {
  order_id: string;
  status: OrderStatus;
  message: string;
  created_at: string;
}

const STATUS_MESSAGES: Record<OrderStatus, string> = {
  PLACED: 'Order placed and sent to the restaurant.',
  ACCEPTED: 'Restaurant accepted your order.',
  PREPARING: 'Chef is preparing your food.',
  OUT_FOR_DELIVERY: 'Delivery partner has picked up your order and is on the way.',
  DELIVERED: 'Order delivered. Enjoy your meal!',
  CANCELLED: 'Order cancelled.',
};

class OrderSimulator {
  private readonly emitter = new EventEmitter();
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor() {
    this.emitter.setMaxListeners(200);
  }

  subscribe(orderId: string, listener: (event: OrderUpdateEvent) => void): () => void {
    const channel = `order:${orderId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  emit(event: OrderUpdateEvent): void {
    this.emitter.emit(`order:${event.order_id}`, event);
  }

  stop(orderId: string): void {
    const existing = this.timers.get(orderId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(orderId);
    }
  }

  scheduleNext(orderId: string, currentStatus: OrderStatus): void {
    this.stop(orderId);
    const idx = ACTIVE_ORDER_FLOW.indexOf(
      currentStatus as (typeof ACTIVE_ORDER_FLOW)[number],
    );
    if (idx === -1 || idx >= ACTIVE_ORDER_FLOW.length - 1) return;

    const nextStatus = ACTIVE_ORDER_FLOW[idx + 1];
    if (!nextStatus) return;

    const timer = setTimeout(() => {
      void this.advance(orderId, nextStatus);
    }, config.orderStepMs);
    timer.unref();
    this.timers.set(orderId, timer);
  }

  async advance(orderId: string, targetStatus?: OrderStatus): Promise<OrderUpdateEvent | null> {
    this.stop(orderId);
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order || order.status === 'CANCELLED' || order.status === 'DELIVERED') {
      return null;
    }

    const idx = ACTIVE_ORDER_FLOW.indexOf(
      order.status as (typeof ACTIVE_ORDER_FLOW)[number],
    );
    const nextStatus =
      targetStatus ?? (idx >= 0 ? ACTIVE_ORDER_FLOW[idx + 1] : undefined);
    if (!nextStatus) return null;

    const message = STATUS_MESSAGES[nextStatus];
    const now = new Date();

    await db.transaction(async (tx) => {
      await tx
        .update(orders)
        .set({ status: nextStatus, updated_at: now })
        .where(eq(orders.id, orderId));
      await tx.insert(orderEvents).values({
        order_id: orderId,
        status: nextStatus,
        message,
        created_at: now,
      });
    });

    const event: OrderUpdateEvent = {
      order_id: orderId,
      status: nextStatus,
      message,
      created_at: now.toISOString(),
    };
    this.emit(event);
    this.scheduleNext(orderId, nextStatus);
    return event;
  }

  shutdown(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }
}

export const orderSimulator = new OrderSimulator();
