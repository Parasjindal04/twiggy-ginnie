import { describe, expect, it } from 'vitest';
import { parseCliArgs, selectIntents } from './args.js';

const sample = [
  { id: 1, text: 'a' },
  { id: 2, text: 'b' },
  { id: 6, text: 'c' },
  { id: 10, text: 'd' },
];

describe('eval CLI argument parsing', () => {
  it('supports --limit N and --limit=N', () => {
    expect(parseCliArgs(['--limit', '5']).limit).toBe(5);
    expect(parseCliArgs(['--limit=10']).limit).toBe(10);
    expect(() => parseCliArgs(['--limit', '0'])).toThrow(/Invalid --limit/);
    expect(() => parseCliArgs(['--limit=abc'])).toThrow(/Invalid --limit/);
  });

  it('supports --intent ID, --intent=ID, and comma-separated lists', () => {
    expect(parseCliArgs(['--intent', '6']).intentIds).toEqual([6]);
    expect(parseCliArgs(['--intent=6']).intentIds).toEqual([6]);
    expect(parseCliArgs(['--intent', '1,6,10']).intentIds).toEqual([1, 6, 10]);
    expect(() => parseCliArgs(['--intent', 'nope'])).toThrow(/Invalid --intent/);
  });

  it('supports --verbose and --cleanup', () => {
    const opts = parseCliArgs(['--limit', '2', '--intent', '6', '--verbose', '--cleanup']);
    expect(opts.limit).toBe(2);
    expect(opts.intentIds).toEqual([6]);
    expect(opts.verbose).toBe(true);
    expect(opts.cleanup).toBe(true);
  });

  it('filters intents cleanly by --intent and --limit', () => {
    expect(selectIntents(sample, { intentIds: [6] })).toEqual([{ id: 6, text: 'c' }]);
    expect(selectIntents(sample, { limit: 2 })).toEqual([
      { id: 1, text: 'a' },
      { id: 2, text: 'b' },
    ]);
    expect(() => selectIntents(sample, { intentIds: [999] })).toThrow(/No intents found/);
  });
});
