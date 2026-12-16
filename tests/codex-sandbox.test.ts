import { describe, expect, it } from 'vitest';
import { codexWindowsSandbox } from '../src/adapters/codex.js';

// JL CON runs Codex with --ignore-user-config; on Windows the user's own sandbox mode must be passed back,
// otherwise workspace-write silently degrades to read-only.
describe('codex windows sandbox', () => {
  it('reads [windows] sandbox from the user config', () => {
    expect(codexWindowsSandbox('model = "x"\n[windows]\nsandbox = "elevated"\n\n[mcp_servers.a]\ncommand = "b"\n')).toBe('elevated');
    expect(codexWindowsSandbox("[windows]\nsandbox = 'unelevated'\n")).toBe('unelevated');
  });
  it('ignores other sections and unknown values', () => {
    expect(codexWindowsSandbox('[desktop]\nsandbox = "elevated"\n')).toBeUndefined();
    expect(codexWindowsSandbox('[windows]\nsandbox = "danger-full-access"\n')).toBeUndefined();
    expect(codexWindowsSandbox('')).toBeUndefined();
  });
});
