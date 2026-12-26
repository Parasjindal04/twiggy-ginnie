import type {
  CartView,
  OrderPreview,
  OrderView,
  UserProfile,
} from '@twiggy/shared';
import type { PendingConfirmationState } from './lib/confirmation-gate';

export interface ToolCallTrace {
  toolCallId: string;
  toolName: string;
  args: unknown;
  result?: unknown;
  isError?: boolean;
}

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant' | 'status';
  content: string;
  toolCalls: ToolCallTrace[];
  statusBadge?: string;
  streaming?: boolean;
}

const TOKEN_KEY = 'twiggy_bearer_token';

export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const authToken = token ?? getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }

  const res = await fetch(path, { ...options, headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg =
      typeof data['message'] === 'string'
        ? data['message']
        : `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export const api = {
  signup: (payload: {
    email: string;
    password: string;
    name: string;
    city: string;
    diet: string;
    allergens: string[];
    budget: number;
    address?: string;
  }) =>
    apiFetch<{ token: string; user: UserProfile }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (email: string, password: string) =>
    apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  createDemoToken: (payload: {
    diet: string;
    allergens: string[];
    city: string;
    budget: number;
    name?: string;
  }) =>
    apiFetch<{ token: string; user: UserProfile }>('/api/eval/token', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getProfile: () => apiFetch<{ user: UserProfile }>('/api/profile'),

  updateProfile: (
    payload: Partial<
      Pick<UserProfile, 'name' | 'city' | 'address' | 'diet' | 'allergens' | 'budget'>
    >,
  ) =>
    apiFetch<{ user: UserProfile }>('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getCart: () => apiFetch<CartView>('/api/cart'),

  updateCartItem: (dishId: string, quantity: number) =>
    apiFetch<CartView>(`/api/cart/items/${dishId}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    }),

  clearCart: () => apiFetch<CartView>('/api/cart', { method: 'DELETE' }),

  previewOrder: () =>
    apiFetch<OrderPreview>('/api/orders/preview', { method: 'POST', body: '{}' }),

  placeOrder: (confirmationId: string, confirmHighValue = false) =>
    apiFetch<OrderView>('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        confirmation_id: confirmationId,
        confirm_high_value: confirmHighValue,
      }),
    }),

  listOrders: () => apiFetch<{ orders: OrderView[] }>('/api/orders'),

  cancelOrder: (orderId: string, reason?: string) =>
    apiFetch<OrderView>(`/api/orders/${orderId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  advanceOrder: (orderId: string) =>
    apiFetch<OrderView>(`/api/orders/${orderId}/advance`, { method: 'POST' }),
};

export interface StreamChatCallbacks {
  onTextDelta: (text: string) => void;
  onToolCall: (tc: ToolCallTrace) => void;
  onToolResult: (res: {
    toolCallId: string;
    toolName: string;
    result: unknown;
    isError: boolean;
  }) => void;
  onConfirmationState: (state: {
    pendingConfirmation: PendingConfirmationState | null;
    cancelled: boolean;
  }) => void;
  onError: (message: string) => void;
  onDone: () => void;
}

export async function streamChat(
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  pendingConfirmation: PendingConfirmationState | null,
  callbacks: StreamChatCallbacks,
): Promise<void> {
  const token = getStoredToken();
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ messages, pendingConfirmation }),
  });

  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(err.message ?? `Chat failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: { type?: string; data?: Record<string, unknown> };
      try {
        parsed = JSON.parse(trimmed) as { type?: string; data?: Record<string, unknown> };
      } catch {
        continue;
      }

      const d = parsed.data ?? {};
      switch (parsed.type) {
        case 'text_delta':
          if (typeof d['text'] === 'string') callbacks.onTextDelta(d['text']);
          break;
        case 'tool_call':
          callbacks.onToolCall({
            toolCallId: String(d['toolCallId'] ?? ''),
            toolName: String(d['toolName'] ?? ''),
            args: d['args'],
          });
          break;
        case 'tool_result':
          callbacks.onToolResult({
            toolCallId: String(d['toolCallId'] ?? ''),
            toolName: String(d['toolName'] ?? ''),
            result: d['result'],
            isError: Boolean(d['isError']),
          });
          break;
        case 'confirmation_state':
          callbacks.onConfirmationState({
            pendingConfirmation:
              (d['pendingConfirmation'] as PendingConfirmationState | null | undefined) ?? null,
            cancelled: Boolean(d['cancelled']),
          });
          break;
        case 'error':
          callbacks.onError(String(d['message'] ?? 'Agent error'));
          break;
        case 'done':
          callbacks.onDone();
          break;
      }
    }
  }
}
