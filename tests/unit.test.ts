import { describe, expect, it } from 'vitest';
import { assertCan, can, TokenRegistry } from '../src/core/permissions.js';
import { redact } from '../src/core/store.js';
import { mapCodexEvent } from '../src/adapters/codex.js';
import { mapClaudeEvent } from '../src/adapters/claude.js';
import { parseWindows } from '../src/adapters/deskcrew.js';
import { parseNumstat } from '../src/git/workspace.js';

describe('permissions', () => {
  const owner = { role: 'owner' as const, name: 'ui' };
  const op = { role: 'operator' as const, name: 'mcp:codex' };
  const agent = { role: 'agent' as const, name: 'agent:Ana', agentId: 'ag_1', missionId: 'ms_1' };

  it('only the owner (UI) can approve desktop control', () => {
    expect(can(owner, 'desk.decide')).toBe(true);
    expect(can(op, 'desk.decide')).toBe(false);
    expect(can(agent, 'desk.decide')).toBe(false);
  });
  it('agents cannot create or edit agents (no self-escalation)', () => {
    expect(() => assertCan(agent, 'agent.edit.tools')).toThrow(/may not/);
    expect(() => assertCan(agent, 'agent.create')).toThrow(/may not/);
    expect(() => assertCan(agent, 'secrets')).toThrow();
  });
  it('agent tokens are scoped to their own mission and identity', () => {
    expect(() => assertCan(agent, 'task.delegate', { missionId: 'ms_2' })).toThrow(/another mission/);
    expect(() => assertCan(agent, 'desk.act', { agentId: 'ag_2' })).toThrow(/as itself/);
    expect(() => assertCan(agent, 'task.delegate', { missionId: 'ms_1' })).not.toThrow();
  });
  it('operators cannot touch secrets', () => expect(can(op, 'secrets')).toBe(false));
  it('token registry resolves and revokes', () => {
    const r = new TokenRegistry();
    const t = r.issue(agent);
    expect(r.resolve(t)?.agentId).toBe('ag_1');
    expect(r.revokeWhere((p) => p.missionId === 'ms_1')).toBe(1);
    expect(r.resolve(t)).toBeUndefined();
  });
});

describe('redaction', () => {
  it('strips API keys and JL CON tokens from logs', () => {
    const s = redact('key sk-ant-abcdefghijklmnop0123 and sk-proj-ABCDEFGHIJKLMNOPQRST and jlc_' + 'a'.repeat(48));
    expect(s).not.toMatch(/sk-|jlc_a/);
  });
});

describe('codex event mapping (shapes captured from codex-cli 0.171.0)', () => {
  it('thread id, failures and private reasoning', () => {
    expect(mapCodexEvent({ type: 'thread.started', thread_id: 'abc' })).toEqual({ thread: 'abc' });
    expect(mapCodexEvent({ type: 'turn.failed', error: { message: 'Your workspace is out of credits.' } })).toEqual({ failed: 'Your workspace is out of credits.' });
    expect(mapCodexEvent({ type: 'item.completed', item: { type: 'reasoning', text: 'secret' } })).toBeNull();
  });
  it('commands and file changes become normalized actions/artifacts', () => {
    expect(mapCodexEvent({ type: 'item.started', item: { type: 'command_execution', command: 'node --test', status: 'in_progress' } })).toMatchObject({ kind: 'action', action: 'command' });
    expect(mapCodexEvent({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'a.js', kind: 'add' }] } })).toMatchObject({ kind: 'artifact', action: 'file_change' });
  });
});

describe('claude stream-json mapping', () => {
  it('maps tool uses, never forwards thinking', () => {
    const out = mapClaudeEvent({
      type: 'assistant',
      message: { content: [{ type: 'thinking', thinking: 'private' }, { type: 'tool_use', name: 'Write', input: { file_path: 'x.js' } }, { type: 'text', text: 'done' }] },
    });
    expect(out).toHaveLength(2);
    expect(JSON.stringify(out)).not.toContain('private');
    expect(mapClaudeEvent({ type: 'system', subtype: 'init', session_id: 's1' })).toEqual([{ session: 's1' }]);
  });
});

describe('deskcrew output parsing', () => {
  it('parses `windows` lines (format seen in deskcrew 0.1.37 log)', () => {
    const w = parseWindows('w8* "index.html - JL Shop - Visual Studio Code" Code\nw12 "JLCON Prova 1" powershell\n');
    expect(w).toEqual([
      { handle: 'w8', title: 'index.html - JL Shop - Visual Studio Code', app: 'Code' },
      { handle: 'w12', title: 'JLCON Prova 1', app: 'powershell' },
    ]);
  });
});

describe('git numstat', () => {
  it('parses added/removed and binary files', () => {
    expect(parseNumstat('3\t1\tsrc/a.js\n-\t-\timg.png\n')).toEqual([
      { path: 'src/a.js', added: 3, removed: 1 },
      { path: 'img.png', added: 0, removed: 0 },
    ]);
  });
});
