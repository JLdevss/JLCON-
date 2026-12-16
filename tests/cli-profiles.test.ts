import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { claudeAdapter } from '../src/adapters/claude.js';
import { geminiAdapter } from '../src/adapters/gemini.js';
import { runJsonl } from '../src/adapters/process.js';
import type { AdapterEvent, RunContext } from '../src/adapters/types.js';

vi.mock('../src/adapters/process.js', () => ({ runJsonl: vi.fn() }));
vi.mock('../src/adapters/locate.js', () => {
  const bin = () => ({ command: 'stub', path: 'stub', prefixArgs: [], via: 'test' });
  return { locateClaude: bin, locateGemini: bin };
});
const run = vi.mocked(runJsonl);
const dummy = 'fake-key-for-test-only';
let root: string, ctx: RunContext, events: AdapterEvent[];
beforeEach(() => {
  root = fs.mkdtempSync(path.resolve('tests', 'cli-profile-'));
  vi.stubEnv('GEMINI_CLI_HOME', root);
  const workdir = path.join(root, 'worktree');
  fs.mkdirSync(workdir);
  fs.mkdirSync(path.join(root, '.jlcon-gemini-neighbor'));
  events = [];
  ctx = {
    workdir, prompt: 'Teste', signal: new AbortController().signal, secret: async () => dummy,
    agent: { tools: [] } as unknown as RunContext['agent'], task: { id: 'tk_a' } as RunContext['task'],
    jlconMcp: { command: 'stub', args: [], env: { JLCON_TOKEN_FILE: 'scoped' } },
    onEvent: (ev) => events.push(ev),
  };
});
afterEach(() => {
  vi.unstubAllEnvs();
  run.mockReset();
  if (path.dirname(root) !== path.resolve('tests') || !path.basename(root).startsWith('cli-profile-')) throw new Error('Unexpected fixture path');
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
});
function untouched() {
  expect(fs.readdirSync(root).sort()).toEqual(['.jlcon-gemini-neighbor', 'worktree']);
}
function claudeSuccess() {
  run.mockImplementationOnce(async (_spec, _signal, json) => {
    json({ type: 'result', subtype: 'success', result: 'Texto final', is_error: false });
    return { exitCode: 0 };
  });
}
function geminiSuccess() {
  run.mockImplementationOnce(async (_spec, _signal, json) => {
    json({ type: 'message', role: 'assistant', content: 'Resposta' });
    json({ type: 'result', status: 'success', stats: { total_tokens: 4 } });
    return { exitCode: 0 };
  });
}

describe('Claude Code and Gemini CLI, mocked processes', () => {
  it('gives a Claude planner no builtins and no MCP', async () => {
    claudeSuccess();
    expect((await claudeAdapter.run(ctx)).summary).toBe('Texto final');
    const a = run.mock.calls[0][0].args;
    expect(a).toEqual(expect.arrayContaining(['--restricted', '--strict-mcp-config', '--safe-mode', 'dontAsk']));
    expect(a[a.indexOf('--tools') + 1]).toBe('');
    expect(a).not.toContain('--mcp-config');
    expect(a).not.toContain('--allowedTools');
    untouched();
  });

  it('enables restricted Claude writes and only the requested JL CON operations', async () => {
    ctx.agent.tools = ['fs.write', 'jlcon.read'];
    claudeSuccess();
    await claudeAdapter.run(ctx);
    const a = run.mock.calls[0][0].args;
    expect(a[a.indexOf('--tools') + 1]).toContain('Write');
    expect(a[a.indexOf('--allowedTools') + 1]).toContain('mcp__jlcon__get_progress');
    expect(a.join(' ')).not.toMatch(/assign_task|desktop_click|Bash|PowerShell/);
    expect(JSON.parse(a[a.indexOf('--mcp-config') + 1]).mcpServers.jlcon.env.JLCON_TOKEN_FILE).toBe('scoped');
    untouched();
  });

  it('denies all tools to the Gemini planner and cleans up its isolated home', async () => {
    let policy = '', config = '';
    run.mockImplementationOnce(async ({ args, env }, _signal, json) => {
      policy = fs.readFileSync(args[args.indexOf('--admin-policy') + 1], 'utf8');
      config = fs.readFileSync(path.join(env!.GEMINI_CLI_HOME!, '.gemini/settings.json'), 'utf8');
      json({ type: 'message', role: 'assistant', content: 'Texto final' });
      json({ type: 'result', status: 'success' });
      return { exitCode: 0 };
    });
    expect((await geminiAdapter.run(ctx)).summary).toBe('Texto final');
    expect(policy).toContain('decision = "deny"');
    expect(policy).not.toContain('decision = "allow"');
    expect(config).not.toContain('mcpServers');
    expect(config).not.toContain(dummy);
    untouched();
  });

  it('limits Gemini edits and delegation to the selected tools even on process failure', async () => {
    ctx.agent.tools = ['fs.write', 'jlcon.delegate'];
    let policy = '';
    run.mockImplementationOnce(async ({ args }) => {
      policy = fs.readFileSync(args[args.indexOf('--admin-policy') + 1], 'utf8');
      throw new Error('fixture');
    });
    await expect(geminiAdapter.run(ctx)).rejects.toThrow('fixture');
    expect(policy).toContain('write_file');
    expect(policy).toContain('assign_task');
    expect(policy).not.toMatch(/run_shell_command|desktop_click|get_progress/);
    untouched();
  });

  it('does not mistake a Gemini partial message for a successful exit', async () => {
    run.mockImplementationOnce(async (_spec, _signal, json) => {
      json({ type: 'message', role: 'assistant', content: 'resposta parcial' });
      return { exitCode: 0 };
    });
    expect(await geminiAdapter.run(ctx)).toMatchObject({ summary: '', error: expect.stringMatching(/resultado final/) });
    expect(JSON.stringify(events)).not.toContain('resposta parcial');
    untouched();
  });

  it.each([claudeAdapter, geminiAdapter])('reports $id access errors without logging stderr', async (adapter) => {
    run.mockImplementationOnce(async (_spec, _signal, _json, line) => {
      line('Not logged in. API key ' + dummy, 'stderr');
      return { exitCode: 1 };
    });
    const outcome = await adapter.run(ctx);
    expect(outcome.error).toMatch(/acesso|autenticação/i);
    expect(JSON.stringify([outcome, events])).not.toContain(dummy);
    untouched();
  });

  it('uses personal Gemini login only for text and writes that note via JL CON', async () => {
    ctx.secret = undefined;
    ctx.agent.tools = ['fs.write'];
    ctx.task.role = 'implementacao';
    expect((await geminiAdapter.run(ctx)).error).toMatch(/chave/);
    expect(run).not.toHaveBeenCalled();
    ctx.task.role = 'documentacao';
    geminiSuccess();
    const outcome = await geminiAdapter.run(ctx);
    expect(outcome.summary).toBe('Resposta');
    expect(outcome.usage).toEqual({ total_tokens: 4 });
    expect(fs.readFileSync(path.join(ctx.workdir, 'entregas/gemini-tk_a.md'), 'utf8')).toContain('Resposta');
    untouched();
  });
});
