export interface EvalCliOptions {
  limit?: number;
  intentIds?: number[];
  verbose: boolean;
  cleanup: boolean;
  delayMs: number;
  target?: string;
}

function readValue(argv: string[], index: number, name: string): {
  value: string | undefined;
  consumedNext: boolean;
} {
  const token = argv[index];
  if (!token) return { value: undefined, consumedNext: false };

  const prefix = `--${name}=`;
  if (token.startsWith(prefix)) {
    return { value: token.slice(prefix.length), consumedNext: false };
  }
  if (token === `--${name}`) {
    return { value: argv[index + 1], consumedNext: true };
  }
  return { value: undefined, consumedNext: false };
}

/**
 * Parses CLI flags supporting both `--flag value` and `--flag=value` syntax:
 *   --limit N      Run the first N intents
 *   --intent ID    Run specific intent ID (or comma-separated list, e.g. 1,6,10)
 *   --verbose      Print each transcript and every tool call
 *   --delay MS     Delay between intents (default 1000)
 *   --cleanup      Delete temporary eval users after grading
 *   --target URL   Agent base URL (defaults to AGENT_URL or http://localhost:3000)
 */
export function parseCliArgs(argv: string[]): EvalCliOptions {
  let limit: number | undefined;
  let intentIds: number[] | undefined;
  let verbose = false;
  let cleanup = false;
  let delayMs = 1000;
  let target: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;

    if (arg === '--verbose' || arg === '-v') {
      verbose = true;
      continue;
    }
    if (arg === '--cleanup') {
      cleanup = true;
      continue;
    }

    const lim = readValue(argv, i, 'limit');
    if (lim.value !== undefined) {
      const n = Number(lim.value);
      if (!Number.isInteger(n) || n <= 0) {
        throw new Error(`Invalid --limit value "${lim.value}". Must be a positive integer.`);
      }
      limit = n;
      if (lim.consumedNext) i++;
      continue;
    }

    const intent = readValue(argv, i, 'intent');
    if (intent.value !== undefined) {
      const ids = intent.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const n = Number(s);
          if (!Number.isInteger(n) || n <= 0) {
            throw new Error(`Invalid --intent ID "${s}". Must be a positive integer.`);
          }
          return n;
        });
      if (ids.length === 0) {
        throw new Error('Invalid --intent value. Provide at least one numeric ID.');
      }
      intentIds = intentIds ? Array.from(new Set([...intentIds, ...ids])) : Array.from(new Set(ids));
      if (intent.consumedNext) i++;
      continue;
    }

    const delay = readValue(argv, i, 'delay');
    if (delay.value !== undefined) {
      const n = Number(delay.value);
      if (!Number.isFinite(n) || n < 0) {
        throw new Error(`Invalid --delay value "${delay.value}". Must be a non-negative number.`);
      }
      delayMs = n;
      if (delay.consumedNext) i++;
      continue;
    }

    const tgt = readValue(argv, i, 'target');
    if (tgt.value !== undefined) {
      target = tgt.value.replace(/\/$/, '');
      if (tgt.consumedNext) i++;
      continue;
    }
  }

  return { limit, intentIds, verbose, cleanup, delayMs, target };
}

export function selectIntents<T extends { id: number }>(
  allIntents: T[],
  options: Pick<EvalCliOptions, 'limit' | 'intentIds'>,
): T[] {
  let selected = allIntents;

  if (options.intentIds && options.intentIds.length > 0) {
    const wanted = new Set(options.intentIds);
    selected = allIntents.filter((item) => wanted.has(item.id));
    if (selected.length === 0) {
      throw new Error(`No intents found matching --intent ${options.intentIds.join(',')}.`);
    }
  }

  if (options.limit !== undefined) {
    selected = selected.slice(0, Math.min(selected.length, options.limit));
  }

  return selected;
}
