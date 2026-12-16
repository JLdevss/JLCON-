import { describe, expect, it } from 'vitest';
import { cleanLimits } from '../src/core/service.js';
import { runJsonl } from '../src/adapters/process.js';

describe('review fixes', () => {
  it('accepts only whole-number mission limits and drops unknown keys', () => {
    expect(cleanLimits({ maxTasks: '7', maxDelegationDepth: 0, extra: 1 })).toEqual({ maxTasks: 7, maxDelegationDepth: 0 });
    expect(cleanLimits(undefined)).toEqual({});
    for (const bad of [{ maxTasks: 'abc' }, { maxParallelSessions: 0 }, { maxTasks: 1.5 }, { maxDelegationDepth: -1 }, { maxTasks: null }]) {
      expect(() => cleanLimits(bad)).toThrow(/whole number/);
    }
    expect(() => cleanLimits([1])).toThrow(/object/);
  });

  it('survives a child that exits before reading a large stdin (no unhandled EPIPE)', async () => {
    const r = await runJsonl(
      { command: process.execPath, args: ['-e', 'process.exit(0)'], cwd: process.cwd(), stdin: 'x'.repeat(8 * 1024 * 1024) },
      new AbortController().signal,
      () => {},
      () => {},
    );
    expect(r.exitCode).toBe(0);
  });
});
