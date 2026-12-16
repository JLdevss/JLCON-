import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { redact } from '../core/store.js';
import { workspaceFile } from '../git/workspace-path.js';
import { locateGrok, type Resolved } from './locate.js';
import { childEnvironment, execText, killTree } from './process.js';
import type { Adapter, IntegrationStatus, RunContext, RunOutcome } from './types.js';

// https://docs.grok.com/build/cli/headless-scripting (ACP v1)
// https://docs.grok.com/build/cli/reference and /build/features/permissions
// No documented native Windows process sandbox. Use a text-only client, a fresh empty
// cwd, and no MCP, filesystem or terminal capability. Only JL CON can save a note.
const mode = 'Grok Build · texto via ACP, sem ferramentas ou desktop';
const flags = ['--tools', '--deny', '--permission-mode', '--no-subagents', '--no-memory', '--disable-web-search', '--max-turns', '--model'];
const env: Record<string, string> = {
  GROK_DISABLE_AUTOUPDATER: '1', GROK_SHOW_THINKING_BLOCKS: '0', GROK_WRITE_FILE: '0', GROK_WEB_FETCH: '0',
  GROK_CURSOR_SKILLS_ENABLED: '0', GROK_CURSOR_RULES_ENABLED: '0', GROK_CURSOR_AGENTS_ENABLED: '0',
  GROK_CURSOR_MCPS_ENABLED: '0', GROK_CURSOR_HOOKS_ENABLED: '0', GROK_CLAUDE_SKILLS_ENABLED: '0',
  GROK_CLAUDE_RULES_ENABLED: '0', GROK_CLAUDE_AGENTS_ENABLED: '0', GROK_CLAUDE_MCPS_ENABLED: '0', GROK_CLAUDE_HOOKS_ENABLED: '0',
};
const incompatible = 'A CLI não confirmou suporte a ACP e aos controles exigidos para o modo de texto.';
const authError = 'Login do Grok Build não confirmado. Verifique a conta na própria CLI.';
const cancelled = 'Sessão cancelada.';
const failed = (error: string): RunOutcome => ({ exitCode: null, summary: '', error });

async function supportsTextMode(bin: Resolved) {
  const help = await execText(bin.command, [...bin.prefixArgs, '--help'], 10000, env);
  if (help.code !== 0 || !/\bagent\b/.test(help.stdout) || flags.some((flag) => !new RegExp(flag + '(?![\\w-])').test(help.stdout))) return false;
  const sub = await execText(bin.command, [...bin.prefixArgs, 'agent', '--help'], 10000, env);
  return sub.code === 0 && /\bstdio\b/.test(sub.stdout);
}

export async function detectGrok(): Promise<IntegrationStatus> {
  const base = { provider: 'grok-build', kind: 'cli', label: 'Grok Build', adapterImplemented: true } as const;
  const bin = locateGrok();
  if (!bin) return { ...base, installed: false, authenticated: false, compatible: false, state: 'unavailable', detail: 'Grok Build não encontrado.' };
  const [v, compatible] = await Promise.all([execText(bin.command, [...bin.prefixArgs, '--version'], 10000, env), supportsTextMode(bin)]);
  return {
    ...base, installed: true, path: bin.path, authenticated: 'unknown', compatible,
    version: v.code === 0 ? /\b\d+(?:\.\d+)+\b/.exec(v.stdout)?.[0] : undefined,
    state: compatible ? 'installed' : 'error',
    detail: compatible ? `${mode}. Autenticação não verificada.` : incompatible,
  };
}

/** One ACP turn. No prompts in argv, API keys, automatic login, or inherited JL CON tokens. */
async function acpTurn(bin: Resolved, ctx: RunContext, cwd: string): Promise<RunOutcome> {
  const args = [...bin.prefixArgs, '--permission-mode', 'dontAsk', '--no-subagents', '--no-memory', '--disable-web-search', '--max-turns', '1',
    '--tools', 'read', ...['Read', 'Bash', 'Edit', 'Grep', 'MCPTool', 'WebFetch', 'WebSearch'].flatMap((rule) => ['--deny', rule])];
  if (ctx.agent.model) args.push('--model', ctx.agent.model);
  args.push('agent', 'stdio');
  const child = spawn(bin.command, args, {
    cwd, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'ignore'],
    env: childEnvironment({ ...env, GROK_HOME: process.env.GROK_HOME, CODEX_HOME: undefined, CLAUDE_CONFIG_DIR: undefined, GEMINI_CLI_HOME: undefined }),
  });
  return new Promise<RunOutcome>((resolve) => {
    const lines = readline.createInterface({ input: child.stdout });
    let sessionId: string | undefined;
    let text = '';
    let expected = 0;
    let result: RunOutcome | undefined;
    const timeout = setTimeout(() => stop('Tempo esgotado para a resposta do Grok Build.'), 180000);
    const abort = () => stop(cancelled);
    const stop = (error?: string) => {
      if (result) return;
      result = { ...(error ? failed(error) : { exitCode: 0, summary: redact(text.trim()) }), pid: child.pid, providerSessionId: sessionId };
      clearTimeout(timeout);
      ctx.signal.removeEventListener('abort', abort);
      lines.close();
      child.stdin.end();
      if (child.pid && child.exitCode === null) killTree(child.pid);
    };
    const request = (method: string, params: unknown) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++expected, method, params }) + '\n');
    };
    child.once('close', () => {
      if (!result) stop('A conexão ACP terminou antes da entrega.');
      resolve(result!);
    });
    child.on('error', () => stop('Não foi possível iniciar o Grok Build.'));
    child.stdin.on('error', () => stop('O Grok Build encerrou a entrada ACP.'));
    ctx.signal.addEventListener('abort', abort, { once: true });
    lines.on('line', (line) => {
      if (result || !line.trim()) return;
      try {
        const msg = JSON.parse(line);
        if (msg.jsonrpc !== '2.0') return stop('Resposta ACP inválida.');
        if (msg.method) {
          // No method initiated by the server is ever granted. Ignore thoughts and all non-message updates.
          if (msg.id !== undefined) return stop('O Grok pediu uma operação externa ao modo de texto.');
          if (msg.method !== 'session/update' || !sessionId || msg.params?.sessionId !== sessionId) return;
          const update = msg.params.update;
          if (update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update') return stop('Ferramenta bloqueada no modo de texto do Grok.');
          if (expected === 4 && update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text' && typeof update.content.text === 'string') {
            text += update.content.text;
            if (text.length > 1_000_000) stop('A resposta do Grok excedeu o limite de texto.');
          }
          return;
        }
        if (msg.id !== expected || msg.error || !Object.hasOwn(msg, 'result')) return stop(expected === 2 ? authError : 'O Grok não concluiu a solicitação ACP.');
        const r = msg.result;
        if (expected === 1) {
          if (r?.protocolVersion !== 1) return stop(incompatible);
          if (!Array.isArray(r.authMethods) || !r.authMethods.some((a: { id?: string }) => a?.id === 'cached_token')) return stop(authError);
          request('authenticate', { methodId: 'cached_token', _meta: { headless: true } });
        } else if (expected === 2) {
          request('session/new', { cwd, mcpServers: [] });
        } else if (expected === 3) {
          if (typeof r?.sessionId !== 'string' || !r.sessionId.trim() || redact(r.sessionId) !== r.sessionId) return stop('O Grok não confirmou a sessão.');
          sessionId = r.sessionId;
          const prompt = redact(ctx.prompt) + '\n\nResponda somente com o conteúdo final em Markdown. Não use ferramentas nem afirme que leu arquivos, alterou o projeto ou executou testes.';
          request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
        } else if (expected === 4) {
          stop(r?.stopReason === 'end_turn' && text.trim() ? undefined : 'O Grok não entregou uma resposta de texto completa.');
        }
      } catch {
        stop('Não foi possível interpretar a resposta ACP do Grok.');
      }
    });
    if (ctx.signal.aborted) return abort();
    if (child.pid) ctx.onEvent({ kind: 'session', action: 'process', data: { pid: child.pid, binary: bin.path, mode } });
    request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  });
}

export const grokAdapter: Adapter = {
  id: 'grok-build',
  simulated: false,
  async run(ctx) {
    if (ctx.signal.aborted) return failed(cancelled);
    const bin = locateGrok();
    if (!bin) return failed('Grok Build não encontrado.');
    if (ctx.agent.model && !/^[a-z0-9][a-z0-9._:/-]*$/i.test(ctx.agent.model)) return failed('Modelo do Grok inválido.');
    if (!(await supportsTextMode(bin))) return failed(incompatible);
    if (ctx.signal.aborted) return failed(cancelled);
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-grok-'));
    try {
      const result = await acpTurn(bin, ctx, cwd);
      if (ctx.signal.aborted) return failed(cancelled);
      if (result.error) return result;
      if (ctx.agent.tools.includes('fs.write')) {
        const relative = `entregas/grok-${ctx.task.id.replace(/[^a-z0-9_-]/gi, '-')}.md`;
        const file = workspaceFile(ctx.workdir, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `> Grok Build · resposta em texto salva pela JL CON.\n\n${result.summary}\n`, { flag: 'wx' });
        ctx.onEvent({ kind: 'artifact', action: 'file_change', data: { changes: [{ path: relative, kind: 'write' }], by: 'jlcon' } });
      }
      ctx.onEvent({ kind: 'action', action: 'message', data: { text: result.summary.slice(0, 4000) } });
      return result;
    } finally {
      // Never recurse into files created by a third-party executable.
      try { fs.rmdirSync(cwd); } catch { /* nonempty or still held by the CLI */ }
    }
  },
};
