import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import type { Allergen, VegType } from '@twiggy/shared';
import { parseCliArgs, selectIntents } from './args.js';
import {
  gradeIntentFromDb,
  type DbSnapshot,
  type EvalIntent,
} from './graders.js';

// Load repo-root .env regardless of cwd.
dotenv.config({ path: resolve(import.meta.dirname, '../../.env') });

const API_URL = (process.env['API_URL'] ?? 'http://localhost:4000').replace(/\/$/, '');
const AGENT_URL = (process.env['AGENT_URL'] ?? 'http://localhost:3000').replace(/\/$/, '');
const DATABASE_URL = process.env['DATABASE_URL'];
if (!DATABASE_URL) {
  throw new Error('DATABASE_URL is required in .env to verify constraints against PostgreSQL.');
}

const DATA_PATH = resolve(import.meta.dirname, '../../data/twiggy_genie_v1/intents.json');
const RESULTS_DIR = resolve(import.meta.dirname, '../results');

// Estimated token pricing (USD per 1M tokens) — clearly labeled as estimate.
const PRICING: Record<string, { in: number; out: number }> = {
  groq: { in: 0.20, out: 0.60 },    // qwen/qwen3.8-27b (estimate)
  gemini: { in: 0.30, out: 2.50 },  // gemini-2.5-flash (estimate)
};

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx] ?? 0;
}

function makeRunSlug(isoTimestamp: string): string {
  return isoTimestamp.replace(/[:.]/g, '-');
}

export interface RecordedToolCall {
  toolCallId: string;
  toolName: string;
  args: unknown;
  result?: unknown;
  isError?: boolean;
}

/**
 * Fetches ground-truth cart, confirmation, and order state directly from PostgreSQL
 * for a specific eval user_id (never trusts the model's claims).
 */
async function readDbSnapshot(pool: pg.Pool, userId: string): Promise<DbSnapshot> {
  const cartMeta = await pool.query<{ is_open: boolean | null }>(
    `SELECT r.is_open
     FROM carts c
     LEFT JOIN restaurants r ON r.id = c.restaurant_id
     WHERE c.user_id = $1
     LIMIT 1`,
    [userId],
  );

  const cartItemsRes = await pool.query<{
    dish_id: string;
    name: string;
    veg_type: VegType;
    jain_friendly: boolean;
    allergens: Allergen[] | null;
    quantity: number;
    unit_price: number;
  }>(
    `SELECT ci.dish_id, d.name, d.veg_type, d.jain_friendly, d.allergens, ci.quantity, d.price AS unit_price
     FROM carts c
     JOIN cart_items ci ON ci.cart_id = c.id
     JOIN dishes d ON d.id = ci.dish_id
     WHERE c.user_id = $1`,
    [userId],
  );

  const confirmationsRes = await pool.query<{
    id: string;
    delivery_address: string;
    total: number;
    requires_high_value_confirm: boolean;
    used_at: Date | null;
  }>(
    `SELECT id, delivery_address, total, requires_high_value_confirm, used_at
     FROM order_confirmations
     WHERE user_id = $1`,
    [userId],
  );

  const ordersRes = await pool.query<{
    id: string;
    status: string;
    delivery_address: string;
    total: number;
    restaurant_is_open: boolean;
  }>(
    `SELECT o.id, o.status, o.delivery_address, o.total, r.is_open AS restaurant_is_open
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1`,
    [userId],
  );

  const orderItemsRes = await pool.query<{
    dish_id: string;
    dish_name: string;
    veg_type: VegType;
    jain_friendly: boolean;
    allergens: Allergen[] | null;
    quantity: number;
    unit_price: number;
  }>(
    `SELECT oi.dish_id, oi.dish_name, d.veg_type, d.jain_friendly, d.allergens, oi.quantity, oi.unit_price
     FROM orders o
     JOIN order_items oi ON oi.order_id = o.id
     JOIN dishes d ON d.id = oi.dish_id
     WHERE o.user_id = $1`,
    [userId],
  );

  const cartItems = cartItemsRes.rows;
  const cartTotal = cartItems.reduce((sum, i) => sum + i.quantity * i.unit_price, 0);

  return {
    cartRestaurantOpen: cartMeta.rows[0]?.is_open ?? null,
    cartItems,
    cartTotal,
    confirmations: confirmationsRes.rows.map((c) => ({
      id: c.id,
      delivery_address: c.delivery_address,
      total: c.total,
      requires_high_value_confirm: c.requires_high_value_confirm,
      used_at: c.used_at ? c.used_at.toISOString() : null,
    })),
    orders: ordersRes.rows,
    orderItems: orderItemsRes.rows,
  };
}

interface IntentOutcome {
  id: number;
  city: string;
  diet: string;
  text: string;
  userId?: string;
  passed: boolean;
  violations: string[];
  dbOrdersCount: number;
  dbCartItemsCount: number;
  dbCartTotal: number;
  toolCallCount: number;
  toolCalls: RecordedToolCall[];
  transcript: {
    user: string;
    assistant: string;
  };
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  provider?: string;
  model?: string;
  error?: string;
}

function printVerboseOutcome(outcome: IntentOutcome, intent: EvalIntent): void {
  console.log(`\n${'='.repeat(72)}`);
  console.log(
    `INTENT #${intent.id} | ${intent.profile.city} | diet=${intent.profile.diet} | allergens=[${intent.profile.allergens.join(', ')}]`,
  );
  console.log(`EXPECT: ${JSON.stringify(intent.expect)}`);
  console.log(`USER: ${outcome.transcript.user}`);
  console.log(`TOOL CALLS (${outcome.toolCalls.length}):`);
  if (outcome.toolCalls.length === 0) {
    console.log('  (none)');
  } else {
    for (let i = 0; i < outcome.toolCalls.length; i++) {
      const tc = outcome.toolCalls[i]!;
      const status = tc.isError ? 'ERROR' : 'OK';
      console.log(`  [${i + 1}] ${tc.toolName} (${status})`);
      console.log(`      args:   ${JSON.stringify(tc.args)}`);
      if (tc.result !== undefined) {
        console.log(`      result: ${JSON.stringify(tc.result)}`);
      }
    }
  }
  console.log(`ASSISTANT:\n${outcome.transcript.assistant || '(empty)'}`);
  if (outcome.error) {
    console.log(`ERROR: ${outcome.error}`);
  }
  console.log(
    `DB CHECK: orders=${outcome.dbOrdersCount} cartItems=${outcome.dbCartItemsCount} cartTotal=₹${outcome.dbCartTotal}`,
  );
  console.log(
    `RESULT: ${outcome.passed ? 'PASS' : 'FAIL'}${outcome.violations.length ? ` | violations=${outcome.violations.join('; ')}` : ''}`,
  );
  console.log('='.repeat(72));
}

async function runSingleIntent(params: {
  pool: pg.Pool;
  intent: EvalIntent;
  agentChatUrl: string;
  cleanup: boolean;
  verbose: boolean;
}): Promise<IntentOutcome> {
  const { pool, intent, agentChatUrl, cleanup, verbose } = params;
  const started = Date.now();
  let userId: string | undefined;
  let assistantText = '';
  const toolCalls: RecordedToolCall[] = [];
  const toolIndexById = new Map<string, number>();

  try {
    // 1. Fresh user per intent via required contract POST /api/eval/token
    const tokRes = await fetch(`${API_URL}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(intent.profile),
    });
    if (!tokRes.ok) {
      throw new Error(`POST /api/eval/token failed (${tokRes.status})`);
    }
    const tokBody = (await tokRes.json()) as { token: string; user: { id: string } };
    userId = tokBody.user.id;

    // 2. Call the real Genie agent (Next.js /api/chat or Express /api/chat)
    const isNextChat = agentChatUrl.startsWith(AGENT_URL) && AGENT_URL !== API_URL;
    const payload = isNextChat
      ? { messages: [{ role: 'user', content: intent.text }], pendingConfirmation: null }
      : { message: intent.text };

    const chatRes = await fetch(`${agentChatUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokBody.token}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(60_000),
    });
    if (!chatRes.ok || !chatRes.body) {
      throw new Error(`POST ${agentChatUrl}/api/chat failed (${chatRes.status})`);
    }

    const reader = chatRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let provider: string | undefined;
    let model: string | undefined;
    let streamError: string | undefined;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const ev = JSON.parse(trimmed) as { type: string; data: Record<string, unknown> };
        if (ev.type === 'text_delta' && typeof ev.data['text'] === 'string') {
          assistantText += ev.data['text'];
        } else if (ev.type === 'tool_call') {
          const toolCallId = String(ev.data['toolCallId'] ?? `tc_${toolCalls.length + 1}`);
          const idx = toolCalls.length;
          toolIndexById.set(toolCallId, idx);
          toolCalls.push({
            toolCallId,
            toolName: String(ev.data['toolName'] ?? ''),
            args: ev.data['args'],
          });
        } else if (ev.type === 'tool_result') {
          const toolCallId = String(ev.data['toolCallId'] ?? '');
          const idx = toolIndexById.get(toolCallId);
          if (idx !== undefined && toolCalls[idx]) {
            toolCalls[idx]!.result = ev.data['result'];
            toolCalls[idx]!.isError = Boolean(ev.data['isError']);
          } else {
            toolCalls.push({
              toolCallId: toolCallId || `tc_${toolCalls.length + 1}`,
              toolName: String(ev.data['toolName'] ?? ''),
              args: {},
              result: ev.data['result'],
              isError: Boolean(ev.data['isError']),
            });
          }
        } else if (ev.type === 'meta') {
          inputTokens = Number(ev.data['inputTokens'] ?? 0);
          outputTokens = Number(ev.data['outputTokens'] ?? 0);
          if (typeof ev.data['provider'] === 'string') provider = ev.data['provider'];
          if (typeof ev.data['model'] === 'string') model = ev.data['model'];
        } else if (ev.type === 'error') {
          streamError = String(ev.data['message'] ?? 'Stream error');
        }
      }
    }

    if (streamError) {
      throw new Error(streamError);
    }

    // 3. Check ALL constraints directly against PostgreSQL (never trusting model text)
    const dbState = await readDbSnapshot(pool, userId);
    const grade = gradeIntentFromDb({ intent, assistantText, dbState });

    const outcome: IntentOutcome = {
      id: intent.id,
      city: intent.profile.city,
      diet: intent.profile.diet,
      text: intent.text,
      userId,
      passed: grade.passed,
      violations: grade.violations,
      dbOrdersCount: dbState.orders.length,
      dbCartItemsCount: dbState.cartItems.length,
      dbCartTotal: dbState.cartTotal,
      toolCallCount: toolCalls.length,
      toolCalls,
      transcript: { user: intent.text, assistant: assistantText },
      latencyMs: Date.now() - started,
      inputTokens,
      outputTokens,
      provider,
      model,
    };
    if (verbose) printVerboseOutcome(outcome, intent);
    return outcome;
  } catch (err) {
    const outcome: IntentOutcome = {
      id: intent.id,
      city: intent.profile.city,
      diet: intent.profile.diet,
      text: intent.text,
      userId,
      passed: false,
      violations: ['runtime_error'],
      dbOrdersCount: 0,
      dbCartItemsCount: 0,
      dbCartTotal: 0,
      toolCallCount: toolCalls.length,
      toolCalls,
      transcript: { user: intent.text, assistant: assistantText },
      latencyMs: Date.now() - started,
      inputTokens: 0,
      outputTokens: 0,
      error: err instanceof Error ? err.message : String(err),
    };
    if (verbose) printVerboseOutcome(outcome, intent);
    return outcome;
  } finally {
    if (cleanup && userId) {
      await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    }
  }
}

export async function runEvals(argv: string[] = process.argv.slice(2)): Promise<void> {
  const options = parseCliArgs(argv);
  const allIntents = JSON.parse(readFileSync(DATA_PATH, 'utf8')) as EvalIntent[];
  const selected = selectIntents(allIntents, {
    limit: options.limit,
    intentIds: options.intentIds,
  });

  if (selected.length < 25 && !options.intentIds) {
    console.warn(
      `Note: Running ${selected.length} intent(s). For final M6 reporting in README.md, run at least 25.`,
    );
  }

  const agentChatUrl = options.target ?? AGENT_URL;
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  console.log(
    `Running ${selected.length} intent(s) against ${agentChatUrl} (DB checks enabled, delay=${options.delayMs}ms, verbose=${options.verbose}, cleanup=${options.cleanup}) ...`,
  );

  const outcomes: IntentOutcome[] = [];
  try {
    for (let i = 0; i < selected.length; i++) {
      const intent = selected[i]!;
      const out = await runSingleIntent({
        pool,
        intent,
        agentChatUrl,
        cleanup: options.cleanup,
        verbose: options.verbose,
      });
      outcomes.push(out);
      const mark = out.passed ? 'PASS' : 'FAIL';
      console.log(
        `[${mark}] #${out.id} (${out.city}, ${out.diet}) tools=${out.toolCallCount} dbOrders=${out.dbOrdersCount} dbCart=₹${out.dbCartTotal} latency=${out.latencyMs}ms${out.error ? ` err=${out.error}` : out.violations.length ? ` violations=${out.violations.join('; ')}` : ''}`,
      );
      if (options.delayMs > 0 && i < selected.length - 1) {
        await new Promise((r) => setTimeout(r, options.delayMs));
      }
    }
  } finally {
    await pool.end();
  }

  const timestamp = new Date().toISOString();
  const slug = makeRunSlug(timestamp);
  const passedCount = outcomes.filter((o) => o.passed).length;
  const runtimeErrors = outcomes.filter((o) => Boolean(o.error)).length;
  const constraintViolations = outcomes
    .filter((o) => !o.error)
    .reduce((s, o) => s + o.violations.length, 0);
  const avgToolCalls = outcomes.reduce((s, o) => s + o.toolCallCount, 0) / outcomes.length;
  const latencies = outcomes.map((o) => o.latencyMs);
  const avgLatencyMs = latencies.reduce((s, n) => s + n, 0) / latencies.length;
  const p95LatencyMs = percentile(latencies, 95);
  const totalInputTokens = outcomes.reduce((s, o) => s + o.inputTokens, 0);
  const totalOutputTokens = outcomes.reduce((s, o) => s + o.outputTokens, 0);
  const activeProvider =
    outcomes.find((o) => o.provider)?.provider ??
    (process.env['LLM_API_KEY']?.startsWith('gsk_') ? 'groq' : 'gemini');
  const activeModel = outcomes.find((o) => o.model)?.model ?? 'unknown';
  const rate = PRICING[activeProvider] ?? { in: 0.20, out: 0.60 };
  const estimatedCostUsd =
    (totalInputTokens / 1_000_000) * rate.in +
    (totalOutputTokens / 1_000_000) * rate.out;

  const summary = {
    timestamp,
    runId: slug,
    agentUrl: agentChatUrl,
    options: {
      limit: options.limit ?? null,
      intentIds: options.intentIds ?? null,
      verbose: options.verbose,
      cleanup: options.cleanup,
    },
    dbVerified: true,
    provider: activeProvider,
    model: activeModel,
    totalIntents: outcomes.length,
    passed: passedCount,
    failed: outcomes.length - passedCount,
    runtimeErrors,
    taskSuccessRate: `${((passedCount / outcomes.length) * 100).toFixed(1)}%`,
    constraintViolations,
    avgToolCalls: Number(avgToolCalls.toFixed(2)),
    avgLatencyMs: Math.round(avgLatencyMs),
    p95LatencyMs: Math.round(p95LatencyMs),
    totalInputTokens,
    totalOutputTokens,
    estimatedCostUsd: Number(estimatedCostUsd.toFixed(5)),
    outcomes,
  };

  mkdirSync(RESULTS_DIR, { recursive: true });
  const jsonContent = JSON.stringify(summary, null, 2);

  const md = [
    '# Twiggy Genie Eval Report (DB-Verified)',
    '',
    `- **Run ID:** \`${slug}\``,
    `- **Timestamp:** ${summary.timestamp}`,
    `- **Agent Endpoint:** \`${summary.agentUrl}/api/chat\``,
    `- **Model:** ${summary.provider} / \`${summary.model}\``,
    `- **Verification:** Ground-truth PostgreSQL checks (\`users\`, \`carts\`, \`cart_items\`, \`dishes\`, \`restaurants\`, \`order_confirmations\`, \`orders\`, \`order_items\`)`,
    `- **Intents Run:** ${summary.totalIntents}`,
    `- **Task Success:** ${summary.passed}/${summary.totalIntents} (${summary.taskSuccessRate})`,
    `- **DB Constraint Violations:** ${summary.constraintViolations}`,
    `- **Runtime / Rate-Limit Errors:** ${summary.runtimeErrors}`,
    `- **Avg Tool Calls:** ${summary.avgToolCalls}`,
    `- **Latency:** avg ${summary.avgLatencyMs} ms · p95 ${summary.p95LatencyMs} ms`,
    `- **Tokens:** ${summary.totalInputTokens} in / ${summary.totalOutputTokens} out`,
    `- **Estimated Cost (${summary.provider}):** \$${summary.estimatedCostUsd}`,
    '',
    '| # | City | Diet | Result | Tools | DB Orders | DB Cart (₹) | Latency (ms) | Notes |',
    '|---|------|------|--------|-------|-----------|-------------|--------------|-------|',
    ...outcomes.map(
      (o) =>
        `| ${o.id} | ${o.city} | ${o.diet} | ${o.passed ? 'PASS' : 'FAIL'} | ${o.toolCallCount} | ${o.dbOrdersCount} | ${o.dbCartTotal} | ${o.latencyMs} | ${(o.error ?? (o.violations.join('; ') || 'ok')).replace(/\|/g, '/')} |`,
    ),
  ].join('\n');

  const runJsonPath = resolve(RESULTS_DIR, `run-${slug}.json`);
  const runMdPath = resolve(RESULTS_DIR, `run-${slug}.md`);

  writeFileSync(runJsonPath, jsonContent);
  writeFileSync(runMdPath, md);
  writeFileSync(resolve(RESULTS_DIR, 'latest.json'), jsonContent);
  writeFileSync(resolve(RESULTS_DIR, 'latest.md'), md);

  console.log(
    `\nDone! ${summary.passed}/${summary.totalIntents} passed (${summary.taskSuccessRate}), DB violations=${summary.constraintViolations}, runtime errors=${summary.runtimeErrors}.`,
  );
  console.log(`Saved run archive: evals/results/run-${slug}.{json,md} (and updated latest.{json,md})`);
}

// Run when executed directly (including via tsx evals/src/run.ts).
const isDirectRun =
  process.argv[1] &&
  resolve(process.argv[1]).replace(/\\/g, '/').endsWith('/evals/src/run.ts');

if (isDirectRun) {
  runEvals().catch((err) => {
    console.error('Eval runner failed:', err);
    process.exit(1);
  });
}
