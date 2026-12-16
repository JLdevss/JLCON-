import fs from 'node:fs';
import path from 'node:path';
import type { ProviderId } from '../core/types.js';
import { redact } from '../core/store.js';
import { workspaceFile } from '../git/workspace-path.js';
import type { Adapter, RunContext, RunOutcome } from './types.js';

// Text only. No remote tools, file uploads, follow-up requests or configurable hosts.
const labels = {
  'api-openai': 'OpenAI', 'api-anthropic': 'Anthropic', 'api-gemini': 'Google Gemini',
  'api-deepseek': 'DeepSeek', 'api-xai': 'xAI',
} as const;
type ApiId = keyof typeof labels;
type Obj = Record<string, unknown>;
const object = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const items = (v: unknown): Obj[] => Array.isArray(v) ? v.map(object) : [];
const string = (v: unknown): string => typeof v === 'string' ? v : '';

function requestFor(id: ApiId, model: string, key: string, prompt: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const messages = [{ role: 'user', content: prompt }];
  if (id === 'api-gemini') {
    // The model is the only path component supplied by the owner.
    const name = model.replace(/^models\//, '');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return undefined;
    headers['x-goog-api-key'] = key;
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${name}:generateContent`, headers,
      body: { contents: [{ role: 'user', parts: [{ text: prompt }] }] },
    };
  }
  if (id === 'api-anthropic') {
    // Anthropic API keys go in x-api-key; Bearer is only for OAuth tokens.
    headers['x-api-key'] = key;
    headers['anthropic-version'] = '2026-10-21';
    return { url: 'https://api.anthropic.com/v1/messages', headers, body: { model, max_tokens: 4096, messages } };
  }
  headers.Authorization = `Bearer ${key}`;
  if (id === 'api-deepseek') {
    return { url: 'https://api.deepseek.com/chat/completions', headers, body: { model, messages, stream: false } };
  }
  const url = id === 'api-openai' ? 'https://api.openai.com/v1/responses' : 'https://api.x.ai/v1/responses';
  return { url, headers, body: { model, input: messages, store: false } };
}

// Parse only completed assistant text, never reasoning fields, tool inputs or raw diagnostics.
function finalText(id: ApiId, data: Obj): string {
  if (data.error) return '';
  if (id === 'api-gemini') {
    const candidate = items(data.candidates)[0];
    if (candidate?.finishReason !== 'STOP') return '';
    return items(object(candidate.content).parts).filter((p) => !p.thought).map((p) => string(p.text)).join('');
  }
  if (id === 'api-anthropic') {
    if (data.stop_reason !== 'end_turn' || data.role !== 'assistant') return '';
    return items(data.content).filter((p) => p.type === 'text').map((p) => string(p.text)).join('\n');
  }
  if (id === 'api-deepseek') {
    const choice = items(data.choices)[0];
    if (choice?.finish_reason !== 'stop') return '';
    const msg = object(choice.message);
    return msg.role === 'assistant' ? string(msg.content) : '';
  }
  if (data.status !== 'completed') return '';
  return items(data.output)
    .filter((m) => m.type === 'message' && m.role === 'assistant' && (!m.status || m.status === 'completed') && (!m.phase || m.phase === 'final_answer'))
    .flatMap((m) => items(m.content)).filter((p) => p.type === 'output_text').map((p) => string(p.text)).join('\n');
}

function usageOf(id: ApiId, data: Obj) {
  const stats = object(id === 'api-gemini' ? data.usageMetadata : data.usage);
  const fields = id === 'api-gemini' ? ['promptTokenCount', 'candidatesTokenCount', 'totalTokenCount']
    : id === 'api-deepseek' ? ['prompt_tokens', 'completion_tokens', 'total_tokens']
    : ['input_tokens', 'output_tokens', 'total_tokens'];
  const usage: Record<string, number> = {};
  fields.forEach((k, i) => {
    const v = stats[k];
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) usage[['input_tokens', 'output_tokens', 'total_tokens'][i]] = v;
  });
  return Object.keys(usage).length ? usage : undefined;
}

function statusMessage(status: number) {
  if (status === 401 || status === 403) return 'Acesso recusado. Confira a chave e as permissões do modelo.';
  if (status === 402 || status === 429) return 'O provedor informou um limite de uso ou de crédito.';
  if (status === 400 || status === 404) return 'O provedor não aceitou a solicitação. Confira o modelo configurado.';
  return 'O provedor não concluiu a solicitação.';
}

async function runApi(id: ApiId, ctx: RunContext): Promise<RunOutcome> {
  const fail = (reason: string): RunOutcome => ({ exitCode: null, summary: '', error: `${labels[id]} · ${reason}` });
  const cancelled = () => fail('Sessão cancelada.');
  if (ctx.signal.aborted) return cancelled();
  if (ctx.task.requiredTools?.includes('shell') || ['implementacao', 'testes'].includes(ctx.task.role ?? '')) {
    return fail('Este adaptador só produz texto. A tarefa precisa de um executor de código.');
  }
  let key: string, model: string;
  try {
    key = (await ctx.secret?.(`${id}-key`))?.trim() ?? '';
    model = ctx.agent.model?.trim() || (await ctx.secret?.(`${id}-model`))?.trim() || '';
  } catch {
    return fail('Não foi possível acessar o cofre do sistema.');
  }
  if (!key || /\s/.test(key)) return fail('Configure a chave desta API em Integrações.');
  if (!model || model.length > 256 || /\s/.test(model) || model.includes(key) || redact(model) !== model) return fail('Informe um modelo válido para esta API.');
  if (ctx.signal.aborted) return cancelled();
  const clean = (s: string) => redact(s.replaceAll(key, '[redacted]'));
  const writable = ctx.agent.tools.includes('fs.write');
  const prompt = clean(ctx.prompt) + (writable
    ? '\n\nResponda com o conteúdo da entrega em Markdown. A JL CON salvará a resposta como texto. Você não tem acesso ao repositório, à internet ou ao terminal. Não afirme ter executado ações ou testes.'
    : '');
  const request = requestFor(id, model, key, prompt);
  if (!request) return fail('Identificador de modelo inválido.');
  const timeout = AbortSignal.timeout(300000);
  const signal = AbortSignal.any([ctx.signal, timeout]);
  let data: Obj;
  try {
    ctx.onEvent({ kind: 'action', action: 'api_request', data: { provider: id, mode: 'texto' } });
    const response = await fetch(request.url, {
      method: 'POST', headers: request.headers, body: JSON.stringify(request.body),
      redirect: 'error', credentials: 'omit', signal,
    });
    if (!response.ok || response.redirected) {
      await response.body?.cancel().catch(() => {});
      return fail(`HTTP ${response.status}. ${statusMessage(response.status)}`);
    }
    data = object(await response.json());
  } catch {
    if (ctx.signal.aborted) return cancelled();
    return fail(timeout.aborted ? 'Tempo de resposta esgotado.' : 'Falha na conexão ou resposta inválida da API.');
  }
  if (ctx.signal.aborted) return cancelled();
  const summary = clean(finalText(id, data).trim());
  if (!summary) return fail('A API não retornou uma resposta de texto completa.');
  if (writable) {
    const relative = `entregas/${id}-${ctx.task.id.replace(/[^a-z0-9_-]/gi, '-')}.md`;
    try {
      const target = workspaceFile(ctx.workdir, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, `> ${labels[id]} API · resposta em texto salva pela JL CON.\n\n${summary}\n`, { flag: 'wx' });
    } catch {
      return fail('Não foi possível criar a entrega na cópia de trabalho.');
    }
    ctx.onEvent({ kind: 'artifact', action: 'file_change', data: { changes: [{ path: relative, kind: 'write' }], by: 'jlcon' } });
  }
  ctx.onEvent({ kind: 'action', action: 'message', data: { text: summary.slice(0, 4000) } });
  const requestId = string(data.id ?? data.responseId);
  const providerSessionId = /^[\w.:-]{1,200}$/.test(requestId) && clean(requestId) === requestId ? requestId : undefined;
  return { exitCode: 0, summary, providerSessionId, usage: usageOf(id, data) };
}

export const apiAdapters: Partial<Record<ProviderId, Adapter>> = {};
for (const id of Object.keys(labels) as ApiId[]) {
  apiAdapters[id] = { id, simulated: false, run: (ctx) => runApi(id, ctx) };
}
