'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ALLERGENS,
  CITIES,
  DIETS,
  type CartView,
  type OrderPreview,
  type OrderView,
  type UserProfile,
} from '@twiggy/shared';
import {
  AlertTriangle,
  Clock,
  LogOut,
  MessageSquarePlus,
  Minus,
  Plus,
  Radio,
  Send,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  getStoredToken,
  setStoredToken,
  streamChat,
  type ChatMessageItem,
  type ToolCallTrace,
} from '@/api';
import { AuthScreen } from '@/components/AuthScreen';
import { OrderTracker } from '@/components/OrderTracker';
import { ToolTrace } from '@/components/ToolTrace';
import type { PendingConfirmationState } from '@/lib/confirmation-gate';

const QUICK_PROMPTS = [
  'Order something spicy under ₹300 in 30 mins',
  'Show me a light Jain lunch',
  'Something nice',
  'I want prawn curry',
];

export default function HomePage() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [cart, setCart] = useState<CartView | null>(null);
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [activeOrder, setActiveOrder] = useState<OrderView | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmationState | null>(null);
  const [highValueAck, setHighValueAck] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const seenStatusesRef = useRef<Set<string>>(new Set());

  const cancelPendingConfirmation = (notifyChat = false) => {
    setPreview(null);
    setPendingConfirm(null);
    setHighValueAck(false);
    if (notifyChat) {
      setMessages((prev) => [
        ...prev,
        {
          id: `st_cancel_${Date.now()}`,
          role: 'status',
          statusBadge: 'CONFIRMATION CANCELLED',
          content: 'Cart changed — your previous confirmation was cancelled. Preview again before placing the order.',
          toolCalls: [],
        },
      ]);
    }
  };

  const refreshSidebarData = async () => {
    const [c, o] = await Promise.all([api.getCart(), api.listOrders()]);
    setCart(c);
    setOrders(o.orders);
    if (o.orders.length > 0 && !activeOrder) {
      setActiveOrder(o.orders[0] ?? null);
    }
  };

  useEffect(() => {
    const init = async () => {
      if (!getStoredToken()) {
        setBooting(false);
        return;
      }
      try {
        const res = await api.getProfile();
        setUser(res.user);
        await refreshSidebarData();
      } catch {
        setStoredToken(null);
      } finally {
        setBooting(false);
      }
    };
    void init();
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  // SSE: push live order status updates directly into the Genie chat AND OrderTracker.
  useEffect(() => {
    if (
      !activeOrder ||
      activeOrder.status === 'DELIVERED' ||
      activeOrder.status === 'CANCELLED'
    ) {
      return;
    }
    const token = getStoredToken();
    if (!token) return;

    const controller = new AbortController();
    const connect = async () => {
      try {
        const res = await fetch(`/api/orders/${activeOrder.id}/stream`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';

          for (const block of blocks) {
            const line = block.split('\n').find((l) => l.startsWith('data: '));
            if (!line) continue;
            const payload = JSON.parse(line.slice(6)) as {
              type: string;
              order?: OrderView;
              event?: { status: OrderView['status']; message: string; created_at: string };
            };

            if (payload.type === 'snapshot' && payload.order) {
              setActiveOrder(payload.order);
            } else if (payload.type === 'update' && payload.event) {
              const ev = payload.event;
              const dedupKey = `${activeOrder.id}:${ev.status}`;
              setActiveOrder((prev) =>
                prev
                  ? {
                      ...prev,
                      status: ev.status,
                      updated_at: ev.created_at,
                      events: [...(prev.events ?? []), ev],
                    }
                  : prev,
              );
              setOrders((prev) =>
                prev.map((o) => (o.id === activeOrder.id ? { ...o, status: ev.status } : o)),
              );

              if (!seenStatusesRef.current.has(dedupKey)) {
                seenStatusesRef.current.add(dedupKey);
                setMessages((prev) => [
                  ...prev,
                  {
                    id: `sse_${Date.now()}_${ev.status}`,
                    role: 'status',
                    statusBadge: ev.status,
                    content: `Order update (${activeOrder.restaurant_name}): ${ev.message}`,
                    toolCalls: [],
                  },
                ]);
              }
            }
          }
        }
      } catch {
        // Ignore abort on unmount or order change
      }
    };
    void connect();
    return () => controller.abort();
  }, [activeOrder?.id, activeOrder?.status === 'DELIVERED', activeOrder?.status === 'CANCELLED']);

  const handleAuthenticated = async (u: UserProfile) => {
    setUser(u);
    await refreshSidebarData();
  };

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setStoredToken(null);
    setUser(null);
    setCart(null);
    setOrders([]);
    setActiveOrder(null);
    setMessages([]);
    cancelPendingConfirmation(false);
    seenStatusesRef.current.clear();
  };

  const startNewChat = () => {
    setMessages([]);
    cancelPendingConfirmation(false);
    setError(null);
  };

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;
    setError(null);
    setInput('');
    setSending(true);

    const historyForModel = [
      ...messages
        .filter((m): m is ChatMessageItem & { role: 'user' | 'assistant' } =>
          m.role === 'user' || m.role === 'assistant',
        )
        .map((m) => ({ role: m.role, content: m.content })),
      { role: 'user' as const, content: text },
    ];

    const userMsg: ChatMessageItem = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: text,
      toolCalls: [],
    };
    const assistantId = `a_${Date.now()}`;
    const assistantMsg: ChatMessageItem = {
      id: assistantId,
      role: 'assistant',
      content: '',
      toolCalls: [],
      streaming: true,
    };
    setMessages((prev) => [...prev, userMsg, assistantMsg]);

    try {
      await streamChat(historyForModel, pendingConfirm, {
        onTextDelta: (delta) => {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + delta } : m)),
          );
        },
        onToolCall: (tc: ToolCallTrace) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, toolCalls: [...m.toolCalls, tc] } : m,
            ),
          );
        },
        onToolResult: (res) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    toolCalls: m.toolCalls.map((tc) =>
                      tc.toolCallId === res.toolCallId
                        ? { ...tc, result: res.result, isError: res.isError }
                        : tc,
                    ),
                  }
                : m,
            ),
          );
          if (res.toolName === 'preview_order' && !res.isError && res.result) {
            setPreview(res.result as OrderPreview);
            setHighValueAck(false);
          }
          if (res.toolName === 'place_order' && !res.isError && res.result) {
            const placed = res.result as OrderView;
            seenStatusesRef.current.add(`${placed.id}:PLACED`);
            setActiveOrder(placed);
            setPreview(null);
            setPendingConfirm(null);
            setHighValueAck(false);
          }
          if (['add_to_cart', 'view_cart', 'place_order'].includes(res.toolName)) {
            void api.getCart().then(setCart);
          }
          if (['place_order', 'cancel_order'].includes(res.toolName)) {
            void api.listOrders().then((r) => setOrders(r.orders));
          }
        },
        onConfirmationState: ({ pendingConfirmation, cancelled }) => {
          setPendingConfirm(pendingConfirmation);
          if (cancelled) {
            setPreview(null);
            setHighValueAck(false);
          }
        },
        onError: (msg) => setError(msg),
        onDone: () => {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, streaming: false } : m)),
          );
        },
      });
      await refreshSidebarData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reach Genie');
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, streaming: false } : m)),
      );
    } finally {
      setSending(false);
    }
  };

  const handlePreview = async () => {
    setError(null);
    try {
      const p = await api.previewOrder();
      setPreview(p);
      setPendingConfirm({
        confirmationId: p.confirmation_id,
        total: p.total,
        requiresHighValueConfirm: p.requires_high_value_confirm,
        yesCount: 0,
      });
      setHighValueAck(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not preview order');
    }
  };

  const handlePlaceOrder = async () => {
    if (!preview) return;
    if (preview.requires_high_value_confirm && !highValueAck) {
      setHighValueAck(true);
      return;
    }
    setError(null);
    try {
      const placed = await api.placeOrder(
        preview.confirmation_id,
        preview.requires_high_value_confirm && highValueAck,
      );
      seenStatusesRef.current.add(`${placed.id}:PLACED`);
      setActiveOrder(placed);
      cancelPendingConfirmation(false);
      setMessages((prev) => [
        ...prev,
        {
          id: `sse_placed_${Date.now()}`,
          role: 'status',
          statusBadge: 'PLACED',
          content: `Order placed at ${placed.restaurant_name} (₹${placed.total}). Tracking live updates here...`,
          toolCalls: [],
        },
      ]);
      await refreshSidebarData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not place order');
    }
  };

  const handleQty = async (dishId: string, nextQty: number) => {
    setError(null);
    try {
      const hadPending = Boolean(preview || pendingConfirm);
      const c = await api.updateCartItem(dishId, nextQty);
      setCart(c);
      cancelPendingConfirmation(hadPending);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update cart');
    }
  };

  const handleClearCart = async () => {
    const hadPending = Boolean(preview || pendingConfirm);
    const c = await api.clearCart();
    setCart(c);
    cancelPendingConfirmation(hadPending);
  };

  const handleCancelOrder = async (orderId: string) => {
    setError(null);
    try {
      const updated = await api.cancelOrder(orderId, 'Cancelled from Twiggy web app');
      setActiveOrder(updated);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel order');
    }
  };

  const handleAdvanceOrder = async (orderId: string) => {
    try {
      const updated = await api.advanceOrder(orderId);
      setActiveOrder(updated);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not advance order');
    }
  };

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center text-stone-500 text-sm">
        Loading Twiggy Genie...
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={(u) => void handleAuthenticated(u)} />;
  }

  return (
    <div className="h-screen flex flex-col bg-[#FAF8F5] text-stone-900 overflow-hidden">
      <header className="h-14 shrink-0 bg-white border-b border-stone-200 px-4 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-[#E65100] text-white flex items-center justify-center">
            <Sparkles className="w-4 h-4" />
          </div>
          <span className="font-bold tracking-tight text-stone-900">Twiggy Genie</span>
          <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
            <ShieldCheck className="w-3 h-3" /> {user.diet}
          </span>
          {user.allergens.length > 0 && (
            <span className="hidden md:inline-flex text-[11px] font-medium px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200">
              No {user.allergens.join(', ')}
            </span>
          )}
          <span className="hidden md:inline text-xs text-stone-500">
            {user.city} · Budget ₹{user.budget}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowProfile(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-stone-200 text-xs font-medium hover:bg-stone-50 cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" /> Profile
          </button>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-stone-200 text-xs font-medium text-stone-600 hover:bg-stone-50 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" /> Log out
          </button>
        </div>
      </header>

      <div className="flex-1 flex min-h-0">
        {/* Left Sidebar */}
        <aside className="hidden lg:flex w-60 shrink-0 flex-col border-r border-stone-200 bg-white">
          <div className="p-3 border-b border-stone-100">
            <button
              type="button"
              onClick={startNewChat}
              className="w-full flex items-center justify-center gap-1.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white py-2 text-xs font-medium cursor-pointer"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" /> New Chat
            </button>
          </div>
          <div className="flex-1 overflow-y-auto scrollbar-thin p-2 space-y-2">
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-stone-400">
              Recent Orders
            </div>
            {orders.length === 0 ? (
              <div className="px-2 py-2 text-xs text-stone-400">No orders yet</div>
            ) : (
              orders.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => setActiveOrder(o)}
                  className={`w-full text-left px-2.5 py-2 rounded-lg text-xs cursor-pointer ${
                    activeOrder?.id === o.id
                      ? 'bg-orange-50 text-orange-900'
                      : 'text-stone-600 hover:bg-stone-50'
                  }`}
                >
                  <div className="font-medium truncate">{o.restaurant_name}</div>
                  <div className="text-[11px] text-stone-400 flex justify-between">
                    <span>{o.status}</span>
                    <span>₹{o.total}</span>
                  </div>
                </button>
              ))
            )}
          </div>
        </aside>

        {/* Center Chat */}
        <main className="flex-1 flex flex-col min-w-0">
          {error && (
            <div className="mx-4 mt-3 rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-xs text-rose-700 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                {error}
              </span>
              <button type="button" onClick={() => setError(null)} className="cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto scrollbar-thin px-4 py-6">
            <div className="max-w-2xl mx-auto space-y-4">
              {messages.length === 0 && (
                <div className="text-center py-10 space-y-4">
                  <div className="w-14 h-14 mx-auto rounded-2xl bg-orange-100 text-[#E65100] flex items-center justify-center">
                    <Sparkles className="w-7 h-7" />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-stone-900">
                      What are you craving in {user.city}?
                    </h2>
                    <p className="text-sm text-stone-500 mt-1">
                      Genie uses MCP tools exclusively, shows a preview, and waits for your explicit &ldquo;yes&rdquo; before placing orders.
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-2 pt-2">
                    {QUICK_PROMPTS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => void sendMessage(q)}
                        className="px-3.5 py-2 rounded-full bg-white border border-stone-200 hover:border-orange-300 hover:bg-orange-50 text-xs font-medium text-stone-700 transition cursor-pointer"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((m) =>
                m.role === 'status' ? (
                  <div key={m.id} className="flex justify-center">
                    <div className="inline-flex items-center gap-2 rounded-full bg-white border border-emerald-200 px-3.5 py-1.5 text-xs text-stone-700 shadow-sm">
                      <Radio className="w-3.5 h-3.5 text-emerald-600" />
                      {m.statusBadge && (
                        <span className="font-semibold text-emerald-700">{m.statusBadge}</span>
                      )}
                      <span>{m.content}</span>
                    </div>
                  </div>
                ) : (
                  <div
                    key={m.id}
                    className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                        m.role === 'user'
                          ? 'bg-[#E65100] text-white'
                          : 'bg-white border border-stone-200 shadow-sm text-stone-800'
                      }`}
                    >
                      <div className="whitespace-pre-wrap">
                        {m.content || (m.streaming ? 'Thinking...' : '')}
                      </div>
                      {m.role === 'assistant' && <ToolTrace toolCalls={m.toolCalls} />}
                    </div>
                  </div>
                ),
              )}
              <div ref={endRef} />
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage();
            }}
            className="shrink-0 bg-white border-t border-stone-200 p-3"
          >
            <div className="max-w-2xl mx-auto flex gap-2">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  pendingConfirm
                    ? 'Reply "yes" to confirm order, or ask to edit cart...'
                    : 'Ask Genie... e.g. "spicy veg under ₹300, make it two"'
                }
                disabled={sending}
                className="flex-1 rounded-xl border border-stone-200 bg-stone-50 px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400 focus:bg-white"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="px-4 py-2.5 rounded-xl bg-[#E65100] hover:bg-[#cc4700] disabled:opacity-50 text-white font-medium text-sm flex items-center gap-1.5 cursor-pointer"
              >
                <Send className="w-4 h-4" />
                <span className="hidden sm:inline">Send</span>
              </button>
            </div>
          </form>
        </main>

        {/* Right Panel: Live Cart + Tracker */}
        <aside className="hidden md:flex w-80 shrink-0 flex-col border-l border-stone-200 bg-[#FAF8F5] overflow-y-auto scrollbar-thin p-4 space-y-4">
          <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm flex items-center gap-1.5">
                <ShoppingBag className="w-4 h-4 text-[#E65100]" />
                Live Cart
              </h3>
              {cart && cart.items.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearCart()}
                  className="text-xs text-stone-400 hover:text-rose-600 flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Clear
                </button>
              )}
            </div>

            {!cart || cart.items.length === 0 ? (
              <div className="py-6 text-center text-xs text-stone-400">
                Your cart is empty. Ask Genie to find something safe &amp; tasty!
              </div>
            ) : (
              <>
                {cart.restaurant && (
                  <div className="text-xs text-stone-600 pb-2 border-b border-stone-100">
                    <div className="font-semibold text-stone-900">{cart.restaurant.name}</div>
                    <div className="flex items-center gap-1 text-stone-500 mt-0.5">
                      <Clock className="w-3 h-3" /> ETA ~{cart.restaurant.eta_minutes} min
                    </div>
                  </div>
                )}

                <div className="space-y-2.5">
                  {cart.items.map((item) => (
                    <div key={item.dish_id} className="flex items-start justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-stone-800 truncate">{item.name}</div>
                        <div className="text-[11px] text-stone-400">
                          ₹{item.unit_price} · {item.veg_type}
                          {item.jain_friendly ? ' · jain' : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleQty(item.dish_id, item.quantity - 1)}
                          className="w-6 h-6 rounded-lg border border-stone-200 flex items-center justify-center hover:bg-stone-50 cursor-pointer"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="w-5 text-center font-medium">{item.quantity}</span>
                        <button
                          type="button"
                          onClick={() => void handleQty(item.dish_id, item.quantity + 1)}
                          className="w-6 h-6 rounded-lg border border-stone-200 flex items-center justify-center hover:bg-stone-50 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="border-t border-stone-100 pt-2.5 space-y-1 text-xs">
                  <div className="flex justify-between text-stone-500">
                    <span>Subtotal</span>
                    <span>₹{cart.subtotal}</span>
                  </div>
                  <div className="flex justify-between text-stone-500">
                    <span>Delivery</span>
                    <span>₹{cart.delivery_fee}</span>
                  </div>
                  <div className="flex justify-between font-bold text-stone-900 text-sm pt-1">
                    <span>Total</span>
                    <span>₹{cart.total}</span>
                  </div>
                </div>

                {cart.over_budget && (
                  <div className="rounded-xl bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-800">
                    Above your ₹{user.budget} default budget.
                  </div>
                )}

                {cart.requires_high_value_confirm && (
                  <div className="rounded-xl bg-orange-50 border border-orange-200 px-2.5 py-1.5 text-[11px] text-orange-800 font-medium">
                    Above ₹2,000 — requires two separate &ldquo;yes&rdquo; confirmations.
                  </div>
                )}

                {!preview ? (
                  <button
                    type="button"
                    onClick={() => void handlePreview()}
                    className="w-full rounded-xl bg-stone-900 hover:bg-stone-800 text-white py-2 text-xs font-semibold cursor-pointer"
                  >
                    Preview Order
                  </button>
                ) : (
                  <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 space-y-2">
                    <div className="text-[11px] font-semibold text-emerald-900">
                      Preview Active · {preview.confirmation_id.slice(0, 8)}...
                    </div>
                    <div className="text-[11px] text-emerald-800">
                      Deliver to: {preview.delivery_address}
                    </div>
                    {preview.requires_high_value_confirm && !highValueAck ? (
                      <button
                        type="button"
                        onClick={() => setHighValueAck(true)}
                        className="w-full rounded-xl bg-amber-600 hover:bg-amber-700 text-white py-2 text-xs font-semibold cursor-pointer"
                      >
                        Acknowledge ₹{preview.total} (&gt; ₹2,000)
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handlePlaceOrder()}
                        className="w-full rounded-xl bg-[#E65100] hover:bg-[#cc4700] text-white py-2 text-xs font-semibold cursor-pointer"
                      >
                        {preview.requires_high_value_confirm
                          ? `Confirm Again & Place (₹${preview.total})`
                          : `Confirm & Place Order (₹${preview.total})`}
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {activeOrder && (
            <OrderTracker
              order={activeOrder}
              onCancel={(id) => void handleCancelOrder(id)}
              onAdvance={(id) => void handleAdvanceOrder(id)}
            />
          )}
        </aside>
      </div>

      {showProfile && (
        <ProfileModal
          user={user}
          onClose={() => setShowProfile(false)}
          onSaved={(u) => {
            setUser(u);
            setShowProfile(false);
          }}
        />
      )}
    </div>
  );
}

function ProfileModal({
  user,
  onClose,
  onSaved,
}: {
  user: UserProfile;
  onClose: () => void;
  onSaved: (u: UserProfile) => void;
}) {
  const [city, setCity] = useState(user.city);
  const [address, setAddress] = useState(user.address);
  const [diet, setDiet] = useState(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(user.budget);
  const [saving, setSaving] = useState(false);

  const toggle = (a: string) =>
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a],
    );

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api.updateProfile({
        city,
        address,
        diet,
        allergens: allergens as UserProfile['allergens'],
        budget,
      });
      onSaved(res.user);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <form
        onSubmit={(e) => void save(e)}
        className="w-full max-w-md bg-white rounded-2xl shadow-xl p-6 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="font-bold text-lg">Your Guardrail Profile</h2>
          <button type="button" onClick={onClose} className="cursor-pointer">
            <X className="w-5 h-5 text-stone-400" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-stone-600 mb-1">City</label>
            <select
              value={city}
              onChange={(e) => setCity(e.target.value as UserProfile['city'])}
              className="w-full rounded-xl border border-stone-200 px-3 py-2 text-sm bg-white"
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-stone-600 mb-1">Diet</label>
            <select
              value={diet}
              onChange={(e) => setDiet(e.target.value as UserProfile['diet'])}
              className="w-full rounded-xl border border-stone-200 px-3 py-2 text-sm bg-white"
            >
              {DIETS.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-stone-600 mb-1">Delivery Address</label>
          <input
            type="text"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className="w-full rounded-xl border border-stone-200 px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-stone-600 mb-1.5">Blocked Allergens</label>
          <div className="flex flex-wrap gap-1.5">
            {ALLERGENS.map((a) => (
              <button
                key={a}
                type="button"
                onClick={() => toggle(a)}
                className={`px-2.5 py-1 rounded-full text-xs font-medium border cursor-pointer ${
                  allergens.includes(a)
                    ? 'bg-rose-50 border-rose-300 text-rose-700'
                    : 'bg-stone-50 border-stone-200 text-stone-600'
                }`}
              >
                {a.replace('_', ' ')}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-stone-600 mb-1">Default Budget (₹)</label>
          <input
            type="number"
            min={50}
            value={budget}
            onChange={(e) => setBudget(Number(e.target.value) || 500)}
            className="w-full rounded-xl border border-stone-200 px-3 py-2 text-sm"
          />
        </div>

        <button
          type="submit"
          disabled={saving}
          className="w-full rounded-xl bg-[#E65100] hover:bg-[#cc4700] text-white py-2.5 text-sm font-semibold cursor-pointer"
        >
          {saving ? 'Saving...' : 'Save Profile'}
        </button>
      </form>
    </div>
  );
}
