'use client';

import {
  ACTIVE_ORDER_FLOW,
  CANCELLABLE_STATUSES,
  type OrderView,
} from '@twiggy/shared';
import { Check, Clock, FastForward, MapPin, XCircle } from 'lucide-react';

interface OrderTrackerProps {
  order: OrderView;
  onCancel: (orderId: string) => void;
  onAdvance: (orderId: string) => void;
}

const LABELS: Record<string, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'On the way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export function OrderTracker({ order, onCancel, onAdvance }: OrderTrackerProps) {
  const isCancelled = order.status === 'CANCELLED';
  const isDelivered = order.status === 'DELIVERED';
  const canCancel = CANCELLABLE_STATUSES.includes(order.status);
  const currentIdx = ACTIVE_ORDER_FLOW.indexOf(
    order.status as (typeof ACTIVE_ORDER_FLOW)[number],
  );

  return (
    <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[11px] font-medium text-stone-400 uppercase tracking-wide">
            Live Order
          </div>
          <h3 className="font-semibold text-stone-900 text-sm">{order.restaurant_name}</h3>
          <div className="text-xs text-stone-500 flex items-center gap-1 mt-0.5">
            <MapPin className="w-3 h-3" />
            <span className="truncate max-w-[180px]">{order.delivery_address}</span>
          </div>
        </div>
        <span
          className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
            isCancelled
              ? 'bg-rose-50 text-rose-700 border border-rose-200'
              : isDelivered
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : 'bg-orange-50 text-orange-700 border border-orange-200'
          }`}
        >
          {LABELS[order.status] ?? order.status}
        </span>
      </div>

      {!isCancelled ? (
        <div className="space-y-1.5 pt-1">
          {ACTIVE_ORDER_FLOW.map((step, i) => {
            const done = currentIdx >= i;
            return (
              <div key={step} className="flex items-center gap-2.5 text-xs">
                <div
                  className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                    done
                      ? 'bg-emerald-600 text-white'
                      : 'bg-stone-100 text-stone-400 border border-stone-200'
                  }`}
                >
                  {done ? <Check className="w-3 h-3" /> : <span className="text-[10px]">{i + 1}</span>}
                </div>
                <span className={done ? 'text-stone-900 font-medium' : 'text-stone-400'}>
                  {LABELS[step]}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700 flex items-center gap-1.5">
          <XCircle className="w-4 h-4 shrink-0" />
          {order.cancel_reason ?? 'Order cancelled.'}
        </div>
      )}

      <div className="border-t border-stone-100 pt-2 flex items-center justify-between text-xs text-stone-600">
        <span className="flex items-center gap-1">
          <Clock className="w-3.5 h-3.5 text-stone-400" />
          ETA {order.eta_minutes}m
        </span>
        <span className="font-semibold text-stone-900">₹{order.total}</span>
      </div>

      <div className="text-[11px] text-stone-500 space-y-0.5">
        {order.items.map((item) => (
          <div key={item.dish_id} className="flex justify-between">
            <span>{item.quantity}× {item.dish_name}</span>
            <span>₹{item.quantity * item.unit_price}</span>
          </div>
        ))}
      </div>

      {!isCancelled && !isDelivered && (
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={() => onAdvance(order.id)}
            className="flex-1 flex items-center justify-center gap-1 rounded-xl border border-stone-200 hover:bg-stone-50 py-1.5 text-xs font-medium text-stone-700 cursor-pointer"
          >
            <FastForward className="w-3.5 h-3.5" /> Step
          </button>
          {canCancel && (
            <button
              type="button"
              onClick={() => onCancel(order.id)}
              className="flex-1 flex items-center justify-center gap-1 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 py-1.5 text-xs font-medium text-rose-700 cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" /> Cancel
            </button>
          )}
        </div>
      )}
    </div>
  );
}
