import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectHermes, hermesAdapter } from '../src/adapters/hermes.js';
import { locateHermes } from '../src/adapters/locate.js';
import type { AdapterEvent, RunContext } from '../src/adapters/types.js';

// A fixture speaks Hermes' JSONL protocol. No installed provider, credentials or external service is used.
vi.mock('../src/adapters/locate.js', () => ({ locateHermes: vi.fn() }));

const roots: string[] = [];
function fixture(scenario: string) {
  const root = fs.mkdtempSync(path.resolve('tests', 'hermes-fixture-'));
  roots.push(root);
  const workdir = path.join(root, 'worktree');
  fs.mkdirSync(workdir);
  const cli = path.join(root, 'stub.cjs');
  fs.writeFileSync(cli, `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const scenario = ${JSON.stringify(scenario)};
    if (args.includes('--version')) { console.log('Hermes Agent v0.23.5 · stable'); process.exit(0); }
    if (args.includes('--help')) {
      console.log(scenario === 'old' ? 'chat' : '--query-file --oneshot --format stream-json --safe-mode --toolsets --model --source --run-budget');
      process.exit(0);
    }
    fs.writeFileSync('../input.json', JSON.stringify({ args, stdin: fs.readFileSync(0, 'utf8') }));
    const emit = o => console.log(JSON.stringify(o));
    emit({type:'system', subtype:'init', session_id:'s-1'});
    emit({type:'text', text:'PRIVATE_DELTA'});
    emit({type:'reasoning', text:'PRIVATE_REASONING'});
    console.error('PRIVATE_DIAGNOSTIC');
    if (scenario === 'empty') process.exit(0);
    if (scenario === 'auth') {
      emit({ type:'result', exit_code:1, text:'', error:'No API key PRIVATE_ERROR' });
      process.exit(1);
    }
    emit({type:'tool_use', name:scenario === 'unexpected' ? 'other' : 'todo_list', input:{text:'PRIVATE_ARGS'}});
    emit({type:'result', session_id:'s-2', exit_code:0, text:'## Entrega real do processo de teste', tokens:{input:7, output:3, note:'private'}});
  `);
  vi.mocked(locateHermes).mockReturnValue({ command: process.execPath, path: cli, prefixArgs: [cli], via: 'test' });
  const events: AdapterEvent[] = [];
  const ctx: RunContext = {
    agent: { model: 'exemplo/modelo', tools: ['fs.write'] } as RunContext['agent'],
    task: { id: 'tk_1' } as RunContext['task'],
    prompt: 'Texto arbitrário com espaços e acentuação',
    workdir, signal: new AbortController().signal, onEvent: (event) => events.push(event),
  };
  return { root, workdir, events, ctx };
}

afterEach(() => {
  vi.resetAllMocks();
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== path.resolve('tests') || !path.basename(root).startsWith('hermes-fixture-')) throw new Error('Unexpected fixture directory');
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

describe('Hermes Agent · simulated CLI protocol', () => {
  it('distinguishes a missing CLI from an installed CLI with untested authentication', async () => {
    vi.mocked(locateHermes).mockReturnValue(undefined);
    expect(await detectHermes()).toMatchObject({ installed: false, state: 'unavailable' });
    fixture('ok');
    expect(await detectHermes()).toMatchObject({ installed: true, compatible: true, version: '0.23.5', authenticated: 'unknown', state: 'installed' });
  });

  it('refuses incomplete flags before passing any query', async () => {
    const { ctx, root } = fixture('old');
    expect(await detectHermes()).toMatchObject({ compatible: false, state: 'error' });
    expect((await hermesAdapter.run(ctx)).error).toMatch(/modo seguro/);
    expect(fs.existsSync(path.join(root, 'input.json'))).toBe(false);
  });

  it('sends stdin, requests only todo and records the terminal result and measured tokens', async () => {
    const { root, ctx, events, workdir } = fixture('ok');
    const outcome = await hermesAdapter.run(ctx);
    expect(outcome).toMatchObject({ exitCode: 0, providerSessionId: 's-2', usage: { input_tokens: 7, output_tokens: 3 } });
    const sent = JSON.parse(fs.readFileSync(path.join(root, 'input.json'), 'utf8'));
    expect(sent.args).toContain('--safe-mode');
    expect(sent.args[sent.args.indexOf('--toolsets') + 1]).toBe('todo');
    expect(sent.args[sent.args.indexOf('--query-file') + 1]).toBe('-');
    expect(sent.args.join(' ')).not.toContain(ctx.prompt);
    expect(sent.stdin).toContain(ctx.prompt);
    expect(JSON.stringify([outcome, events])).not.toContain('PRIVATE_');
    const file = fs.readFileSync(path.join(workdir, 'entregas', 'hermes-tk_1.md'), 'utf8');
    expect(file).toContain('salva pela JL CON');
    expect(file).toContain(outcome.summary);
    expect(events.some((event) => event.kind === 'artifact')).toBe(true);
  });

  it('returns text without writing in a planner or read-only session', async () => {
    const { ctx, workdir } = fixture('ok');
    ctx.agent.tools = [];
    expect((await hermesAdapter.run(ctx)).summary).toContain('Entrega');
    expect(fs.readdirSync(workdir)).toEqual([]);
  });

  it.each(['empty', 'auth', 'unexpected'])('does not create a delivery on %s', async (scenario) => {
    const { ctx, workdir, events } = fixture(scenario);
    const result = await hermesAdapter.run(ctx);
    expect(result.error).toBeTruthy();
    expect(result.summary).toBe('');
    expect(JSON.stringify([result, events])).not.toContain('PRIVATE_');
    expect(fs.readdirSync(workdir)).toEqual([]);
  });
});
