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

describe('codex windows sandbox, real-world config files', () => {
  it('tolerates CRLF, comments, spaces and quoted keys', () => {
    expect(codexWindowsSandbox('model = "x"\r\n[windows]\r\nsandbox = "elevated"\r\n')).toBe('elevated');
    expect(codexWindowsSandbox('[windows]   # sandbox do Codex\nsandbox="unelevated"   # escolhido no app\n')).toBe('unelevated');
    expect(codexWindowsSandbox('[ windows ]\n  "sandbox" = "elevated"\n')).toBe('elevated');
    expect(codexWindowsSandbox('\uFEFF[windows]\nsandbox = "Elevated"\n')).toBe('elevated');
  });
  it('reads the dotted and inline-table forms', () => {
    expect(codexWindowsSandbox('windows.sandbox = "unelevated"\n[features]\nx = true\n')).toBe('unelevated');
    expect(codexWindowsSandbox('windows = { sandbox = "elevated", sandbox_private_desktop = true }\n')).toBe('elevated');
    expect(codexWindowsSandbox('[windows]\nsandbox = "mxc"\n')).toBe('mxc');
  });
  it('does not take a look-alike key or another table', () => {
    expect(codexWindowsSandbox('[windows]\nsandbox_private_desktop = "elevated"\n')).toBeUndefined();
    expect(codexWindowsSandbox('[profiles.windows]\nsandbox = "elevated"\n')).toBeUndefined();
    expect(codexWindowsSandbox('[windows]\n# sandbox = "elevated"\n')).toBeUndefined();
    expect(codexWindowsSandbox('[windows.extra]\nsandbox = "elevated"\n')).toBeUndefined();
    expect(codexWindowsSandbox('[windows]\n[other]\nsandbox = "elevated"\n')).toBeUndefined();
  });
});
