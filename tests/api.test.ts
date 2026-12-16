import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { apiAdapters } from '../src/adapters/api.js';
import type { AdapterEvent, RunContext } from '../src/adapters/types.js';
import type { ProviderId } from '../src/core/types.js';

// No provider credentials or live network requests. Each fixture is a different wire format.
const key = 'fixture_opaque_key_for_api_tests';
const model = 'configured-model';
const answer = 'Entrega da sessão';
const privateValue = 'DO_NOT_LOG_ME';
const output = [
  { type: 'reasoning', summary: [{ text: privateValue }] },
  { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: privateValue }] },
  { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: answer }] },
];
const usage = { input_tokens: 5, output_tokens: 3 };
const cases = [
  { id: 'api-openai', url: 'https://api.openai.com/v1/responses', data: { id: 'resp_1', output, status: 'completed', usage } },
  { id: 'api-xai', url: 'https://api.x.ai/v1/responses', data: { id: 'resp_1', output, status: 'completed', usage } },
  { id: 'api-anthropic', url: 'https://api.anthropic.com/v1/messages', data: {
    id: 'msg_1', role: 'assistant', stop_reason: 'end_turn', usage, content: [{ type: 'thinking', thinking: privateValue }, { type: 'text', text: answer }],
  } },
  { id: 'api-gemini', url: 'https://generativelanguage.googleapis.com/v1beta/models/configured-model:generateContent', data: {
    responseId: 'gen_1', usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3 },
    candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: privateValue }, { text: answer, thoughtSignature: privateValue }] } }],
  } },
  { id: 'api-deepseek', url: 'https://api.deepseek.com/chat/completions', data: {
    id: 'chat_1', usage: { prompt_tokens: 5, completion_tokens: 3 },
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', reasoning_content: privateValue, content: answer } }],
  } },
] as const;
const request = vi.fn<typeof fetch>();
let workdir: string;

beforeEach(() => {
  vi.stubGlobal('fetch', request);
  workdir = fs.mkdtempSync(path.resolve('tests', 'jlcon-api-'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  request.mockReset();
  if (path.dirname(workdir) !== path.resolve('tests') || !path.basename(workdir).startsWith('jlcon-api-')) throw new Error('Unexpected fixture path');
  fs.rmSync(workdir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
});

function setup(id: ProviderId = 'api-openai') {
  const events: AdapterEvent[] = [];
  const controller = new AbortController();
  const secret = vi.fn(async (name: string) => name === `${id}-key` ? key : name === `${id}-model` ? model : undefined);
  const ctx: RunContext = {
    workdir, prompt: 'Escreva uma nota curta.', secret,
    task: { id: 'tk_demo', role: 'documentacao' } as RunContext['task'],
    agent: { provider: id, tools: ['fs.write'] } as RunContext['agent'],
    onEvent: (event) => events.push(event), signal: controller.signal,
  };
  return { ctx, secret, events, controller, run: () => apiAdapters[id]!.run(ctx) };
}

describe('API adapters with mocked HTTP', () => {
  it.each(cases)('sends a single text request to $id and records only the completed answer', async ({ id, data, url }) => {
    const { ctx, secret, events, run } = setup(id);
    request.mockResolvedValueOnce(Response.json(data));
    const result = await run();
    expect(result).toMatchObject({ exitCode: 0, summary: answer, usage });
    expect(apiAdapters[id]?.simulated).toBe(false);
    expect(secret.mock.calls).toEqual([[`${id}-key`], [`${id}-model`]]);
    expect(request).toHaveBeenCalledTimes(1);
    const [target, init] = request.mock.calls[0];
    expect(target).toBe(url);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit' });
    const headers = new Headers(init?.headers);
    expect(headers.get('content-type')).toBe('application/json');
    if (id === 'api-gemini') expect(headers.get('x-goog-api-key')).toBe(key);
    else if (id === 'api-anthropic') {
      expect(headers.get('x-api-key')).toBe(key);
      expect(headers.get('authorization')).toBeNull();
    } else expect(headers.get('authorization')).toBe(`Bearer ${key}`);
    if (id === 'api-anthropic') expect(headers.get('anthropic-version')).toBe('2026-10-21');
    const body = JSON.parse(String(init?.body));
    if (id !== 'api-gemini') expect(body.model).toBe(model);
    if (id === 'api-openai' || id === 'api-xai') expect(body.store).toBe(false);
    expect(body.tools).toBeUndefined();
    expect(init?.body).toContain(ctx.prompt);
    expect(init?.body).not.toContain(key);
    const file = fs.readFileSync(path.join(workdir, 'entregas', `${id}-tk_demo.md`), 'utf8');
    expect(file).toContain(answer);
    expect(file).toContain('salva pela JL CON');
    expect(events.some((e) => e.kind === 'artifact')).toBe(true);
    expect(JSON.stringify([events, result, file])).not.toContain(privateValue);
    expect(JSON.stringify([events, result, file])).not.toContain(key);
  });

  it('uses the agent model first and returns a plan without creating files', async () => {
    const { ctx, secret, run } = setup();
    ctx.agent.tools = [];
    ctx.agent.model = 'chosen-model';
    request.mockResolvedValueOnce(Response.json(cases[0].data));
    expect((await run()).summary).toBe(answer);
    expect(secret.mock.calls).toEqual([['api-openai-key']]);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ model: 'chosen-model', input: [{ role: 'user', content: ctx.prompt }] });
    expect(fs.readdirSync(workdir)).toEqual([]);
  });

  it('blocks unsupported tasks, missing keys, absent models and malformed Google model names before any request', async () => {
    const { ctx, run } = setup('api-gemini');
    ctx.task.requiredTools = ['shell'];
    expect((await run()).error).toBeTruthy();
    ctx.task.requiredTools = [];
    ctx.agent.model = '../other?key=other';
    expect((await run()).error).toBeTruthy();
    ctx.agent.model = '';
    ctx.secret = async (name) => name.endsWith('-key') ? key : undefined;
    expect((await run()).error).toMatch(/modelo/);
    ctx.secret = undefined;
    expect((await run()).error).toMatch(/chave/);
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects truncated, empty, redirected and unsuccessful responses without leaking diagnostics', async () => {
    const { run, events } = setup();
    request.mockResolvedValueOnce(Response.json({ output, status: 'incomplete' }))
      .mockResolvedValueOnce(Response.json({ output: [], status: 'completed' }))
      .mockResolvedValueOnce(new Response(privateValue, { status: 302, headers: { location: 'https://example.invalid' } }))
      .mockResolvedValueOnce(Response.json({ message: key }, { status: 401 }))
      .mockRejectedValueOnce(new Error(privateValue + key));
    for (let i = 0; i < 5; i++) {
      const result = await run();
      expect(result.error).toBeTruthy();
      expect(result.summary).toBe('');
      expect(JSON.stringify([events, result])).not.toContain(privateValue);
      expect(JSON.stringify([events, result])).not.toContain(key);
    }
    expect(request).toHaveBeenCalledTimes(5);
    expect(fs.readdirSync(workdir)).toEqual([]);
  });

  it('removes an echoed opaque key before sending or persisting text', async () => {
    const { run, events, ctx } = setup('api-deepseek');
    ctx.prompt += key;
    request.mockResolvedValueOnce(Response.json({ id: key, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: answer + key } }] }));
    const result = await run();
    expect(result.summary).toEqual(answer + '[redacted]');
    expect(request.mock.calls[0][1]?.body).not.toContain(key);
    expect(JSON.stringify([events, result])).not.toContain(key);
    expect(fs.readFileSync(path.join(workdir, 'entregas/api-deepseek-tk_demo.md'), 'utf8')).not.toContain(key);
  });

  it('forwards cancellation and discards a late response', async () => {
    const { run, controller } = setup();
    request.mockImplementationOnce(async (_url, opts) => {
      controller.abort();
      expect(opts?.signal?.aborted).toBe(true);
      return Response.json(cases[0].data);
    });
    expect((await run()).error).toMatch(/cancelada/);
    expect((await run()).error).toMatch(/cancelada/);
    expect(request).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(workdir)).toEqual([]);
  });
});
