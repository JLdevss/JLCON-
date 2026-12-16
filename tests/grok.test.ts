import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { RunContext } from '../src/adapters/types.js';
import { detectGrok, grokAdapter } from '../src/adapters/grok.js';

// Simulated ACP exchanges only. No real executable, credentials, login or network.
const mocks = vi.hoisted(() => ({ locate: vi.fn(), help: vi.fn(), spawn: vi.fn(), kill: vi.fn() }));
vi.mock('../src/adapters/locate.js', () => ({ locateGrok: mocks.locate }));
vi.mock('../src/adapters/process.js', async (original) => ({
  ...await original<typeof import('../src/adapters/process.js')>(), execText: mocks.help, killTree: mocks.kill,
}));
vi.mock('node:child_process', async (original) => ({ ...await original<typeof import('node:child_process')>(), spawn: mocks.spawn }));

let dir: string;
let ctl: AbortController;
let ctx: RunContext;
let exchange: 'success' | 'noLogin' | 'tool' | 'cancel' | 'partial' | 'rpcError';
const requests: { method: string; params: Record<string, unknown> }[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  requests.length = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-grok-test-'));
  ctl = new AbortController();
  exchange = 'success';
  ctx = {
    task: { id: 'tk_100' }, workdir: dir, prompt: 'Instrução privada', signal: ctl.signal,
    agent: { model: 'grok-build', tools: ['fs.write'] }, onEvent: vi.fn(),
  } as unknown as RunContext;
  mocks.locate.mockReturnValue({ path: 'grok', command: 'grok', prefixArgs: [] });
  mocks.help.mockResolvedValue({
    code: 0, stderr: '', stdout: 'grok 2.0.1 agent stdio --model --tools --deny --permission-mode --no-subagents --no-memory --disable-web-search --max-turns',
  });
  mocks.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { pid: 1000, exitCode: null, stdin: new PassThrough(), stdout: new PassThrough() });
    const send = (msg: object) => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
    mocks.kill.mockImplementation(() => queueMicrotask(() => child.emit('close', null)));
    child.stdin.on('data', (data) => {
      const msg = JSON.parse(String(data));
      requests.push(msg);
      queueMicrotask(() => {
        const id = msg.id;
        if (id === 1) return send({ id, result: { protocolVersion: 1, authMethods: [{ id: exchange === 'noLogin' ? 'xai.api_key' : 'cached_token' }] } });
        if (id === 2) return send({ id, result: {} });
        if (id === 3) return send({ id, result: { sessionId: 'fixture-session' } });
        if (exchange === 'cancel') return ctl.abort();
        if (exchange === 'tool') return send({ id: 5, method: 'session/request_permission', params: {} });
        if (exchange === 'rpcError') return send({ id, error: { message: 'personal details' } });
        const update = (sessionUpdate: string, text: string, sessionId = 'fixture-session') =>
          send({ method: 'session/update', params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } } });
        update('agent_thought_chunk', 'hidden');
        update('agent_message_chunk', 'other session', 'other-id');
        update('agent_message_chunk', 'Resposta ');
        update('agent_message_chunk', 'final.');
        send({ id, result: { stopReason: exchange === 'partial' ? 'max_tokens' : 'end_turn' } });
      });
    });
    return child;
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('Grok Build, simulated ACP', () => {
  it('reports unavailable or incompatible executables without launching a session', async () => {
    mocks.locate.mockReturnValueOnce(undefined);
    expect(await detectGrok()).toMatchObject({ installed: false, state: 'unavailable' });
    mocks.help.mockResolvedValue({ code: 0, stdout: 'grok 2.0 agent stdio --tools --deny', stderr: '' });
    expect(await detectGrok()).toMatchObject({ installed: true, compatible: false, authenticated: 'unknown' });
    expect((await grokAdapter.run(ctx)).error).toMatch(/ACP/);
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('does not infer authentication from help or version, or put prompt/keys in argv and env', async () => {
    vi.stubEnv('XAI_API_KEY', 'do-not-inherit');
    vi.stubEnv('JLCON_TOKEN', 'never');
    expect(await detectGrok()).toMatchObject({ compatible: true, authenticated: 'unknown', version: '2.0.1' });
    const result = await grokAdapter.run(ctx);
    expect(result).toMatchObject({ exitCode: 0, providerSessionId: 'fixture-session', summary: 'Resposta final.' });
    const [, argv, options] = mocks.spawn.mock.calls[0];
    expect(argv).toEqual(expect.arrayContaining(['dontAsk', '--tools', 'read', 'Read', 'MCPTool', '--disable-web-search', 'agent', 'stdio']));
    expect(argv.join(' ')).not.toContain(ctx.prompt);
    expect(options.shell).toBe(false);
    expect(options.env.XAI_API_KEY).toBeUndefined();
    expect(options.env.JLCON_TOKEN).toBeUndefined();
    expect(options.cwd).not.toBe(dir);
    expect(requests.map((r) => r.method)).toEqual(['initialize', 'authenticate', 'session/new', 'session/prompt']);
    expect(requests[0].params.clientCapabilities).toEqual({});
    expect(requests[1].params.methodId).toBe('cached_token');
    expect(requests[2].params.mcpServers).toEqual([]);
    expect(fs.readFileSync(path.join(dir, 'entregas', 'grok-tk_100.md'), 'utf8')).toContain('Resposta final.');
    expect(JSON.stringify(vi.mocked(ctx.onEvent).mock.calls)).not.toMatch(/hidden|other session/);
    expect(mocks.kill).toHaveBeenCalledWith(1000);
  });

  it('respects read-only agents and never overwrites a file', async () => {
    ctx.agent.tools = [];
    expect((await grokAdapter.run(ctx)).summary).toBe('Resposta final.');
    expect(fs.readdirSync(dir)).toEqual([]);
    ctx.agent.tools = ['fs.write'];
    fs.mkdirSync(path.join(dir, 'entregas'));
    const target = path.join(dir, 'entregas', 'grok-tk_100.md');
    fs.writeFileSync(target, 'original');
    await expect(grokAdapter.run(ctx)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(fs.readFileSync(target, 'utf8')).toBe('original');
  });

  it.each(['noLogin', 'cancel', 'tool', 'partial', 'rpcError'] as const)('fails closed for %s', async (scenario) => {
    exchange = scenario;
    const result = await grokAdapter.run(ctx);
    expect(result.error).toBeTruthy();
    expect(result.error).not.toContain('personal details');
    expect(result.summary).toBe('');
    expect(fs.readdirSync(dir)).toEqual([]);
    if (scenario === 'noLogin') expect(requests).toHaveLength(1);
    expect(mocks.kill).toHaveBeenCalledOnce();
  });
});
