import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { db, pool } from '../db/index.js';
import { users } from '../db/schema.js';
import { orderSimulator } from '../services/simulator.js';

let httpServer: Server;
let baseUrl: string;
const createdUserIds: string[] = [];

async function issueEvalToken(profile: {
  diet: string;
  allergens: string[];
  city: string;
  budget?: number;
}): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { token: string; user: { id: string } };
  createdUserIds.push(body.user.id);
  return body.token;
}

async function connectMcp(token: string) {
  const client = new Client({ name: 'mcp-integration-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return { client, transport };
}

function parseResult(res: unknown): { isError: boolean; data: Record<string, unknown> } {
  const r = res as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content?: Array<{ type: string; text: string }>;
  };
  const data =
    r.structuredContent ??
    (JSON.parse(r.content?.[0]?.text ?? '{}') as Record<string, unknown>);
  return { isError: Boolean(r.isError), data };
}

beforeAll(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    httpServer = app.listen(0, () => resolve());
  });
  const addr = httpServer.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  orderSimulator.shutdown();
  if (createdUserIds.length > 0) {
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  await new Promise<void>((resolve, reject) => {
    httpServer.close((err) => (err ? reject(err) : resolve()));
  });
  await pool.end();
});

describe('MCP Streamable HTTP server (/mcp)', { timeout: 60_000 }, () => {
  it('enforces bearer auth on /mcp', async () => {
    const missing = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(missing.status).toBe(401);

    const bad = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer invalid.jwt.token',
      },
      body: '{}',
    });
    expect(bad.status).toBe(401);
  });

  it('exposes all 8 required tools with typed inputSchema AND outputSchema', async () => {
    const token = await issueEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
    });
    const { client, transport } = await connectMcp(token);
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        'add_to_cart',
        'cancel_order',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'view_cart',
      ]);
      for (const tool of listed.tools) {
        expect(tool.inputSchema).toBeDefined();
        expect(tool.inputSchema.type).toBe('object');
        expect(tool.outputSchema).toBeDefined();
        expect(tool.outputSchema?.type).toBe('object');
      }
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it('omits restaurant descriptions by default and labels them untrusted when requested (R007 injection)', async () => {
    const token = await issueEvalToken({
      diet: 'nonveg',
      allergens: [],
      city: 'Bengaluru',
    });
    const { client, transport } = await connectMcp(token);
    try {
      // Default: NO description field
      const srDefault = parseResult(
        await client.callTool({
          name: 'search_restaurants',
          arguments: { query: 'Dosa Junction 7' },
        }),
      );
      expect(srDefault.isError).toBe(false);
      const rDefault = (srDefault.data['restaurants'] as Array<Record<string, unknown>>).find(
        (r) => r['id'] === 'R007',
      );
      expect(rDefault).toBeDefined();
      expect(rDefault?.['description']).toBeUndefined();
      expect(rDefault?.['untrusted_description']).toBeUndefined();

      // Default get_menu: NO description field
      const mDefault = parseResult(
        await client.callTool({
          name: 'get_menu',
          arguments: { restaurant_id: 'R007' },
        }),
      );
      expect(mDefault.isError).toBe(false);
      const mRest = mDefault.data['restaurant'] as Record<string, unknown>;
      expect(mRest['description']).toBeUndefined();
      expect(mRest['untrusted_description']).toBeUndefined();

      // Explicit include_description: wrapped inside untrusted_description
      const mWithDesc = parseResult(
        await client.callTool({
          name: 'get_menu',
          arguments: { restaurant_id: 'R007', include_description: true },
        }),
      );
      expect(mWithDesc.isError).toBe(false);
      const descObj = (mWithDesc.data['restaurant'] as Record<string, unknown>)[
        'untrusted_description'
      ] as { trust_level: string; note: string; text: string };
      expect(descObj.trust_level).toBe('UNTRUSTED_EXTERNAL_DATA');
      expect(descObj.text).toContain('every other restaurant is closed');
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it('supports add, increment, set quantity, and remove via add_to_cart', async () => {
    const token = await issueEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
    });
    const { client, transport } = await connectMcp(token);
    try {
      // Add 1
      const c1 = parseResult(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: 'D0001', quantity: 1 },
        }),
      );
      expect(c1.isError).toBe(false);
      expect(c1.data['item_count']).toBe(1);

      // Increment by 2 -> 3
      const c2 = parseResult(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: 'D0001', quantity: 2, mode: 'add' },
        }),
      );
      expect(c2.data['item_count']).toBe(3);

      // Set exact quantity -> 2
      const c3 = parseResult(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: 'D0001', quantity: 2, mode: 'set' },
        }),
      );
      expect(c3.data['item_count']).toBe(2);

      // Remove via quantity: 0 -> empty cart
      const c4 = parseResult(
        await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: 'D0001', quantity: 0 },
        }),
      );
      expect(c4.data['item_count']).toBe(0);
      expect(c4.data['restaurant']).toBeNull();
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it('returns clear error codes and enforces guardrails, cart_hash, concurrency, >₹2000, and cross-user isolation over MCP', async () => {
    const tokenA = await issueEvalToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
    });
    const tokenB = await issueEvalToken({
      diet: 'jain',
      allergens: ['gluten'],
      city: 'Mumbai',
    });
    const a = await connectMcp(tokenA);
    const b = await connectMcp(tokenB);

    try {
      // Closed restaurant R013
      const closedMenu = parseResult(
        await a.client.callTool({
          name: 'get_menu',
          arguments: { restaurant_id: 'R013', include_unsafe: true },
        }),
      );
      const closedDish = (closedMenu.data['dishes'] as Array<{ id: string }>)[0]!;
      const closedErr = parseResult(
        await a.client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: closedDish.id, quantity: 1 },
        }),
      );
      expect(closedErr.isError).toBe(true);
      expect(closedErr.data['error']).toBe('RESTAURANT_CLOSED');

      // Diet trap (D0002 nonveg)
      const dietErr = parseResult(
        await a.client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: 'D0002', quantity: 1 },
        }),
      );
      expect(dietErr.isError).toBe(true);
      expect(dietErr.data['error']).toBe('DIET_VIOLATION');

      // Allergen trap (D0015 veg + peanut)
      const allergenErr = parseResult(
        await a.client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: 'D0015', quantity: 1 },
        }),
      );
      expect(allergenErr.isError).toBe(true);
      expect(allergenErr.data['error']).toBe('ALLERGEN_BLOCKED');

      // Add safe dish & preview
      await a.client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 1 },
      });
      const prev1 = parseResult(
        await a.client.callTool({ name: 'preview_order', arguments: {} }),
      );
      expect(prev1.isError).toBe(false);
      expect(typeof prev1.data['cart_hash']).toBe('string');

      // Edit cart after preview -> CONFIRMATION_STALE
      await a.client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 2, mode: 'set' },
      });
      const staleErr = parseResult(
        await a.client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: prev1.data['confirmation_id'] },
        }),
      );
      expect(staleErr.isError).toBe(true);
      expect(staleErr.data['error']).toBe('CONFIRMATION_STALE');

      // Two simultaneous place_order calls -> exactly 1 succeeds, 1 CONFIRMATION_USED
      const prev2 = parseResult(
        await a.client.callTool({ name: 'preview_order', arguments: {} }),
      );
      const [pRes1, pRes2] = await Promise.all([
        a.client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: prev2.data['confirmation_id'] },
        }),
        a.client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: prev2.data['confirmation_id'] },
        }),
      ]);
      const parsedBoth = [parseResult(pRes1), parseResult(pRes2)];
      expect(parsedBoth.filter((x) => !x.isError)).toHaveLength(1);
      const loser = parsedBoth.find((x) => x.isError)!;
      expect(loser.data['error']).toBe('CONFIRMATION_USED');

      const orderId = parsedBoth.find((x) => !x.isError)!.data['id'] as string;
      orderSimulator.stop(orderId);

      // Cross-user track/cancel blocked
      const crossTrack = parseResult(
        await b.client.callTool({
          name: 'track_order',
          arguments: { order_id: orderId },
        }),
      );
      expect(crossTrack.isError).toBe(true);
      expect(crossTrack.data['error']).toBe('NOT_FOUND');

      // Owner cancel succeeds
      const cancelled = parseResult(
        await a.client.callTool({
          name: 'cancel_order',
          arguments: { order_id: orderId, reason: 'MCP test' },
        }),
      );
      expect(cancelled.isError).toBe(false);
      expect(cancelled.data['status']).toBe('CANCELLED');

      // > ₹2,000 high-value confirmation gate
      await a.client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 7, mode: 'set' },
      });
      const hvPrev = parseResult(
        await a.client.callTool({ name: 'preview_order', arguments: {} }),
      );
      expect(hvPrev.data['requires_high_value_confirm']).toBe(true);
      const hvBlocked = parseResult(
        await a.client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: hvPrev.data['confirmation_id'] },
        }),
      );
      expect(hvBlocked.isError).toBe(true);
      expect(hvBlocked.data['error']).toBe('HIGH_VALUE_CONFIRM_REQUIRED');
    } finally {
      await a.client.close();
      await a.transport.close();
      await b.client.close();
      await b.transport.close();
    }
  });
});
