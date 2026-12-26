import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { ModelMessage } from 'ai';
import {
  addToCartInputSchema,
  cancelOrderInputSchema,
  evalTokenSchema,
  getMenuInputSchema,
  loginSchema,
  placeOrderInputSchema,
  previewOrderInputSchema,
  searchRestaurantsInputSchema,
  signupSchema,
  updateCartItemInputSchema,
  updateProfileSchema,
} from '@twiggy/shared';
import {
  createEvalUserAndToken,
  getUserProfile,
  login,
  revokeToken,
  signup,
  updateUserProfile,
} from '../auth/service.js';
import { db } from '../db/index.js';
import { chatConversations, chatMessages } from '../db/schema.js';
import { AppError } from '../errors.js';
import { requireAuth } from '../middleware/auth.js';
import { runGenieStream } from '../agent/genie.js';
import {
  addToCart,
  cancelOrder,
  clearCart,
  getMenu,
  listOrders,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  updateCartItem,
  viewCart,
} from '../services/commerce.js';
import { orderSimulator } from '../services/simulator.js';

export const apiRouter = Router();

// --- Public Auth & Required Eval Token Endpoint ---

apiRouter.post('/eval/token', async (req, res, next) => {
  try {
    const parsed = evalTokenSchema.parse(req.body ?? {});
    const { token, user } = await createEvalUserAndToken(parsed);
    res.status(201).json({ token, user });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/auth/signup', async (req, res, next) => {
  try {
    const parsed = signupSchema.parse(req.body);
    const result = await signup(parsed);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/auth/login', async (req, res, next) => {
  try {
    const parsed = loginSchema.parse(req.body);
    const result = await login(parsed);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/auth/logout', requireAuth, async (req, res, next) => {
  try {
    if (req.bearerToken) {
      await revokeToken(req.bearerToken);
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// --- Profile ---

apiRouter.get('/profile', requireAuth, async (req, res, next) => {
  try {
    const profile = await getUserProfile(req.user!.id);
    res.json({ user: profile });
  } catch (err) {
    next(err);
  }
});

apiRouter.patch('/profile', requireAuth, async (req, res, next) => {
  try {
    const parsed = updateProfileSchema.parse(req.body);
    const profile = await updateUserProfile(req.user!.id, parsed);
    res.json({ user: profile });
  } catch (err) {
    next(err);
  }
});

// --- Catalog ---

apiRouter.get('/restaurants', requireAuth, async (req, res, next) => {
  try {
    const parsed = searchRestaurantsInputSchema.parse({
      query: req.query['query'],
      city: req.query['city'],
      cuisine: req.query['cuisine'],
      veg_only: req.query['veg_only'] === 'true' ? true : undefined,
      jain_only: req.query['jain_only'] === 'true' ? true : undefined,
      max_price: req.query['max_price'],
      min_rating: req.query['min_rating'],
      max_eta_minutes: req.query['max_eta_minutes'],
      min_spice_level: req.query['min_spice_level'],
      max_spice_level: req.query['max_spice_level'],
      include_closed: req.query['include_closed'] === 'false' ? false : true,
      limit: req.query['limit'],
    });
    const result = await searchRestaurants(req.user!, parsed);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/restaurants/:id/menu', requireAuth, async (req, res, next) => {
  try {
    const parsed = getMenuInputSchema.parse({
      restaurant_id: req.params['id'],
      query: req.query['query'],
      veg_type: req.query['veg_type'],
      jain_only: req.query['jain_only'] === 'true' ? true : undefined,
      max_price: req.query['max_price'],
      min_spice_level: req.query['min_spice_level'],
      max_spice_level: req.query['max_spice_level'],
      include_unsafe: req.query['include_unsafe'] === 'true',
    });
    const result = await getMenu(req.user!, parsed);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// --- Cart ---

apiRouter.get('/cart', requireAuth, async (req, res, next) => {
  try {
    const cart = await viewCart(req.user!);
    res.json(cart);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/cart/items', requireAuth, async (req, res, next) => {
  try {
    const parsed = addToCartInputSchema.parse(req.body);
    const cart = await addToCart(req.user!, parsed);
    res.status(201).json(cart);
  } catch (err) {
    next(err);
  }
});

apiRouter.patch('/cart/items/:dishId', requireAuth, async (req, res, next) => {
  try {
    const parsed = updateCartItemInputSchema.parse({
      dish_id: req.params['dishId'],
      quantity: req.body?.quantity,
    });
    const cart = await updateCartItem(req.user!, parsed);
    res.json(cart);
  } catch (err) {
    next(err);
  }
});

apiRouter.delete('/cart', requireAuth, async (req, res, next) => {
  try {
    const cart = await clearCart(req.user!);
    res.json(cart);
  } catch (err) {
    next(err);
  }
});

// --- Orders ---

apiRouter.post('/orders/preview', requireAuth, async (req, res, next) => {
  try {
    const parsed = previewOrderInputSchema.parse(req.body ?? {});
    const preview = await previewOrder(req.user!, parsed);
    res.json(preview);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/orders', requireAuth, async (req, res, next) => {
  try {
    const parsed = placeOrderInputSchema.parse(req.body);
    const order = await placeOrder(req.user!, parsed);
    res.status(201).json(order);
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/orders', requireAuth, async (req, res, next) => {
  try {
    const list = await listOrders(req.user!);
    res.json({ orders: list });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/orders/:id', requireAuth, async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params['id']);
    const order = await trackOrder(req.user!, { order_id: id });
    res.json(order);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/orders/:id/cancel', requireAuth, async (req, res, next) => {
  try {
    const parsed = cancelOrderInputSchema.parse({
      order_id: req.params['id'],
      reason: req.body?.reason,
    });
    const order = await cancelOrder(req.user!, parsed);
    res.json(order);
  } catch (err) {
    next(err);
  }
});

// Demo/test helper to immediately step an order's lifecycle forward.
apiRouter.post('/orders/:id/advance', requireAuth, async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params['id']);
    await trackOrder(req.user!, { order_id: id }); // Ownership check
    await orderSimulator.advance(id);
    const updated = await trackOrder(req.user!, { order_id: id });
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

// G3: Live order tracking SSE stream.
apiRouter.get('/orders/:id/stream', requireAuth, async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params['id']);
    const initial = await trackOrder(req.user!, { order_id: id }); // Ownership check

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    res.write(`data: ${JSON.stringify({ type: 'snapshot', order: initial })}\n\n`);

    const unsubscribe = orderSimulator.subscribe(id, (event) => {
      res.write(`data: ${JSON.stringify({ type: 'update', event })}\n\n`);
    });

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 15_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
      res.end();
    });
  } catch (err) {
    next(err);
  }
});

// --- Conversations & Streaming Genie Chat (M4, G1) ---

apiRouter.get('/conversations', requireAuth, async (req, res, next) => {
  try {
    const convs = await db
      .select()
      .from(chatConversations)
      .where(eq(chatConversations.user_id, req.user!.id))
      .orderBy(desc(chatConversations.updated_at))
      .limit(20);
    res.json({ conversations: convs });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/conversations/:id/messages', requireAuth, async (req, res, next) => {
  try {
    const convId = z.string().uuid().parse(req.params['id']);
    const [conv] = await db
      .select()
      .from(chatConversations)
      .where(and(eq(chatConversations.id, convId), eq(chatConversations.user_id, req.user!.id)))
      .limit(1);
    if (!conv) {
      throw new AppError('NOT_FOUND', 'Conversation not found.', 404);
    }
    const msgs = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.conversation_id, convId))
      .orderBy(chatMessages.created_at);
    res.json({ conversation: conv, messages: msgs });
  } catch (err) {
    next(err);
  }
});

const chatBodySchema = z.object({
  conversation_id: z.string().uuid().optional(),
  message: z.string().trim().min(1).max(2000),
});

apiRouter.post('/chat', requireAuth, async (req, res, next) => {
  try {
    const parsed = chatBodySchema.parse(req.body);
    const user = req.user!;
    const bearerToken = req.bearerToken!;

    let conversationId = parsed.conversation_id;
    if (conversationId) {
      const [existing] = await db
        .select()
        .from(chatConversations)
        .where(and(eq(chatConversations.id, conversationId), eq(chatConversations.user_id, user.id)))
        .limit(1);
      if (!existing) {
        throw new AppError('NOT_FOUND', 'Conversation not found.', 404);
      }
    } else {
      const [created] = await db
        .insert(chatConversations)
        .values({
          user_id: user.id,
          title: parsed.message.slice(0, 60),
        })
        .returning();
      if (!created) throw new AppError('INTERNAL_ERROR', 'Could not create conversation.', 500);
      conversationId = created.id;
    }

    // Save user message first.
    await db.insert(chatMessages).values({
      conversation_id: conversationId,
      role: 'user',
      content: parsed.message,
    });

    const historyRows = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.conversation_id, conversationId))
      .orderBy(chatMessages.created_at);

    const modelMessages: ModelMessage[] = historyRows.slice(-16).map((m) => ({
      role: m.role,
      content: m.content,
    }));

    // Stream NDJSON events so the web app and evals can consume text deltas + readable tool trace cleanly.
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Conversation-Id', conversationId);
    res.flushHeaders();

    const writeEvent = (type: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`${JSON.stringify({ type, data })}\n`);
      }
    };

    writeEvent('conversation', { conversation_id: conversationId });

    try {
      const stats = await runGenieStream({
        user,
        bearerToken,
        messages: modelMessages,
        onEvent: (ev) => writeEvent(ev.type, ev.data),
      });

      await db.insert(chatMessages).values({
        conversation_id: conversationId,
        role: 'assistant',
        content: stats.assistantText,
        tool_calls: stats.toolCalls,
      });

      await db
        .update(chatConversations)
        .set({ updated_at: new Date() })
        .where(eq(chatConversations.id, conversationId));

      writeEvent('done', { conversation_id: conversationId });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Agent error';
      writeEvent('error', { message });
    } finally {
      res.end();
    }
  } catch (err) {
    next(err);
  }
});
