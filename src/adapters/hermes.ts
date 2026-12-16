import fs from 'node:fs';
import path from 'node:path';
import { redact } from '../core/store.js';
import { workspaceFile } from '../git/workspace-path.js';
import { locateHermes, type Resolved } from './locate.js';
import { execText, runJsonl } from './process.js';
import type { Adapter, IntegrationStatus, RunContext, RunOutcome } from './types.js';

// Checked against Hermes Agent 0.23.5 (chat --help, hermes_cli/stream_json.py
// and toolsets.py). "todo" contains only todo_list. Never pass -z, --yolo,
// the user's prompt in argv, or a machine-wide MCP connection.
const required = ['--query-file', '--oneshot', '--format', 'stream-json', '--safe-mode', '--toolsets', '--model', '--source', '--run-budget'];
const mode = 'Texto · somente lista de tarefas. Sem acesso a arquivos, terminal, MCP ou desktop pelo Hermes.';

async function supported(bin: Resolved) {
  const help = await execText(bin.command, [...bin.prefixArgs, 'chat', '--help']);
  return help.code === 0 && required.every((flag) => help.stdout.includes(flag));
}

export async function detectHermes(): Promise<IntegrationStatus> {
  const base = { provider: 'hermes', kind: 'cli', label: 'Hermes Agent', adapterImplemented: true } as const;
  const bin = locateHermes();
  if (!bin) return { ...base, installed: false, authenticated: false, compatible: false, state: 'unavailable', detail: 'Hermes Agent não encontrado.' };
  const [ver, compatible] = await Promise.all([execText(bin.command, [...bin.prefixArgs, '--version']), supported(bin)]);
  const version = /Hermes Agent v?([0-9]+(?:\.[0-9]+)+)/i.exec(ver.stdout)?.[1];
  return {
    ...base, installed: true, authenticated: 'unknown', compatible, path: bin.path, version,
    state: compatible ? 'installed' : 'error',
    detail: compatible ? `${mode} Autenticação não verificada.` : 'A CLI não confirmou o modo seguro com entrada por stdin e saída JSONL.',
  };
}

function errorHint(text: string) {
  if (/no (?:api key|credentials|provider)|not (?:configured|authenticated|logged in)|authenticat|401\b|api.?key|hermes setup/i.test(text))
    return 'O Hermes não confirmou acesso ao provedor. Verifique a configuração na própria CLI.';
  if (/quota|credit|rate.?limit|429\b/i.test(text)) return 'O provedor do Hermes informou um limite de uso.';
  return undefined;
}

function tokenUsage(tokens: unknown) {
  const stats: Record<string, number> = {};
  if (tokens && typeof tokens === 'object') {
    for (const key of ['input', 'output', 'total', 'cache_read', 'cache_write']) {
      const v = (tokens as Record<string, unknown>)[key];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) stats[`${key}_tokens`] = v;
    }
  }
  return Object.keys(stats).length ? stats : undefined;
}

export const hermesAdapter: Adapter = {
  id: 'hermes',
  simulated: false,
  async run(ctx: RunContext): Promise<RunOutcome> {
    const failure = (error: string): RunOutcome => ({ exitCode: null, summary: '', error });
    const bin = locateHermes();
    if (!bin) return failure('Hermes Agent não encontrado.');
    if (ctx.signal.aborted) return failure('Sessão cancelada.');
    if (!(await supported(bin))) return failure('Hermes sem suporte confirmado ao modo seguro com JSONL.');
    if (ctx.signal.aborted) return failure('Sessão cancelada.');
    const args = [...bin.prefixArgs, 'chat', '--query-file', '-', '--oneshot', '--format', 'stream-json',
      '--safe-mode', '--toolsets', 'todo', '--source', 'tool', '--run-budget', '300'];
    if (ctx.agent.model) args.push(`--model=${ctx.agent.model}`);
    const writable = ctx.agent.tools.includes('fs.write');
    const stdin = writable
      ? ctx.prompt + '\n\nModo texto. Produza o conteúdo final em Markdown aqui. A JL CON salvará a resposta em uma nota. Não afirme ter acessado arquivos nem executado testes ou comandos.'
      : ctx.prompt;
    const stop = new AbortController();
    let session: string | undefined, hint: string | undefined, failureReason: string | undefined;
    let final: Record<string, unknown> | undefined;
    const r = await runJsonl(
      { command: bin.command, args, stdin, cwd: ctx.workdir, env: {
        PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', HERMES_HOME: process.env.HERMES_HOME,
      } },
      AbortSignal.any([ctx.signal, stop.signal]),
      (o) => {
        if (o.type === 'system' && o.subtype === 'init' && typeof o.session_id === 'string') session = o.session_id;
        if (o.type === 'tool_use' || o.type === 'tool_result') {
          if (o.name !== 'todo_list') {
            failureReason = 'O Hermes informou uma ferramenta fora do modo texto. Sessão interrompida.';
            stop.abort();
          } else {
            ctx.onEvent({ kind: 'action', action: 'tool', data: {
              tool: 'todo_list', phase: o.type === 'tool_use' ? 'started' : 'completed', error: o.is_error === true,
            } });
          }
        }
        // Only the terminal record is a delivery. Never persist partial text,
        // reasoning, tool inputs or outputs, stderr or raw authentication errors.
        if (o.type === 'result') {
          if (final) failureReason = 'O Hermes enviou mais de um resultado final.';
          final = o;
          if (typeof o.session_id === 'string' && o.session_id) session = o.session_id;
          if (o.error) hint = errorHint(String(o.error)) ?? hint;
        }
      },
      (line, stream) => { if (stream === 'stderr') hint ??= errorHint(line); },
      (pid) => ctx.onEvent({ kind: 'session', action: 'process', data: { pid, binary: bin.path, mode } }),
    );
    const outcome = { exitCode: r.exitCode, pid: r.pid, providerSessionId: session, usage: tokenUsage(final?.tokens) };
    const text = typeof final?.text === 'string' ? redact(final.text.trim()) : '';
    if (ctx.signal.aborted || failureReason || r.exitCode !== 0 || final?.exit_code !== 0 || final.error || !text) {
      const error = ctx.signal.aborted ? 'Sessão cancelada.' : failureReason ?? hint ?? 'O Hermes não entregou uma resposta final válida.';
      return { ...outcome, summary: '', error };
    }
    if (writable) {
      const relative = `entregas/hermes-${ctx.task.id.replace(/[^a-z0-9_-]/gi, '-')}.md`;
      const file = workspaceFile(ctx.workdir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `> Hermes Agent · resposta em texto salva pela JL CON.\n\n${text}\n`, { flag: 'wx' });
      ctx.onEvent({ kind: 'artifact', action: 'file_change', data: { changes: [{ path: relative, kind: 'write' }], by: 'jlcon' } });
    }
    ctx.onEvent({ kind: 'action', action: 'message', data: { text: text.slice(0, 4000) } });
    return { ...outcome, summary: text };
  },
};
