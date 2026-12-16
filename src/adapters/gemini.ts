import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { redact } from '../core/store.js';
import { workspaceFile } from '../git/workspace-path.js';
import type { Adapter, AdapterEvent, RunContext, RunOutcome } from './types.js';
import { runJsonl } from './process.js';
import { locateGemini } from './locate.js';

/**
 * Gemini CLI adapter — `gemini -p "" -o stream-json --policy ...` (flags verified against
 * gemini-cli 0.72.0 `--help`; event shapes read from its own stream-json formatter: init, message, tool_use,
 * tool_result, error, result).
 *
 * Auth: Google refuses the personal-login client in headless use for many accounts ("no longer supported for
 * Gemini Code Assist for individuals"), so JL CON prefers a Gemini API key kept in the OS vault. With a key,
 * each session gets its own GEMINI_CLI_HOME (settings: api-key auth + only the JL CON MCP server), so the
 * user's ~/.gemini (personal MCP servers, login, skills) is never read or changed. Without a key the user's
 * own Gemini login is used in text mode only, with a deny-all policy and no MCP.
 */
export const GEMINI_KEY = 'gemini-api-key';

export type GeminiMapped = AdapterEvent | { thread: string } | { text: string } | { usage: Record<string, number> } | { failed: string } | { done: true };

export function mapGeminiEvent(o: Record<string, unknown>): GeminiMapped | null {
  switch (o.type) {
    case 'init':
      return { thread: String(o.session_id ?? '') };
    case 'message':
      // assistant text arrives in deltas; the user echo is not re-emitted
      return o.role === 'assistant' && typeof o.content === 'string' ? { text: o.content } : null;
    case 'tool_use': {
      const params = (o.parameters ?? {}) as Record<string, unknown>;
      const file = params.file_path ?? params.absolute_path ?? params.path;
      // tool arguments can carry whole file contents: only the tool name and the target file are kept
      return { kind: 'action', action: 'tool', data: { tool: o.tool_name, id: o.tool_id, file: typeof file === 'string' ? file : undefined, phase: 'started' } };
    }
    case 'tool_result':
      return { kind: 'action', action: 'tool', data: { id: o.tool_id, status: o.status, phase: 'completed', error: (o.error as { message?: string } | undefined)?.message } };
    case 'error':
      return { kind: 'action', action: o.severity === 'warning' ? 'warning' : 'error', data: { message: o.message } };
    case 'result': {
      if (o.status !== 'success') return { failed: String((o.error as { message?: string } | undefined)?.message ?? 'falhou') };
      const s = (o.stats ?? {}) as Record<string, unknown>;
      const usage: Record<string, number> = {};
      for (const [k, v] of Object.entries(s)) if (typeof v === 'number') usage[k] = v;
      return Object.keys(usage).length ? { usage } : { done: true };
    }
    default:
      return null;
  }
}

/** Isolated Gemini home for one session (API-key mode): auth by key, only the JL CON MCP server. */
export function geminiHome(dir: string, mcp?: RunContext['jlconMcp']): string {
  const home = path.join(dir, `.gemini-home`);
  fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });
  const settings: Record<string, unknown> = {
    security: { auth: { selectedType: 'gemini-api-key' }, folderTrust: { enabled: false } },
    privacy: { usageStatisticsEnabled: false }, hooksConfig: { enabled: false },
  };
  if (mcp) settings.mcpServers = { jlcon: { command: mcp.command, args: mcp.args, env: mcp.env, trust: false } };
  fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify(settings, null, 2), { mode: 0o600 });
  return home;
}

function geminiHint(value: string) {
  if (/no longer supported|code assist for individuals/i.test(value)) return 'O Google recusou este cliente. Configure uma chave própria do Gemini CLI no cofre.';
  if (/quota|resource_exhausted|rate.?limit|429\b/i.test(value)) return 'O Gemini informou um limite de uso ou de crédito.';
  if (/authenticat|unauthorized|login|logged in|api.?key|credentials|401\b|403\b/i.test(value)) return 'Acesso recusado pelo Gemini. Confira a autenticação da CLI ou a chave no cofre.';
  if (/unknown argument|invalid option|ignoring --admin-policy|failed to load polic/i.test(value)) return 'O Gemini não aceitou as restrições da sessão. Verifique a versão e as políticas da CLI.';
  return undefined;
}

function loginAllowsText() {
  // An existing login stays with Gemini. Do not import credentials or run custom hooks.
  const config = path.join(process.env.GEMINI_CLI_HOME || os.homedir(), '.gemini', 'settings.json');
  try {
    const s = JSON.parse(fs.readFileSync(config, 'utf8'));
    return !Object.keys(s.hooks ?? {}).length && !s.tools?.discoveryCommand && !s.tools?.callCommand && !s.adminPolicyPaths?.length;
  } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT'; }
}

function hasSystemPolicies() {
  const dir = process.platform === 'win32' ? 'C:\\ProgramData\\gemini-cli' : process.platform === 'darwin' ? '/Library/Application Support/GeminiCli' : '/etc/gemini-cli';
  try { return fs.readdirSync(path.join(dir, 'policies')).some((name) => name.endsWith('.toml')); }
  catch (e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT'; }
}

export const geminiAdapter: Adapter = {
  id: 'gemini-cli',
  simulated: false,
  async run(ctx: RunContext): Promise<RunOutcome> {
    const fail = (error: string): RunOutcome => ({ exitCode: null, summary: '', error });
    const bin = locateGemini();
    if (!bin) return fail('Gemini CLI não encontrado.');
    if (ctx.signal.aborted) return fail('Sessão cancelada.');
    const key = await ctx.secret?.(GEMINI_KEY);
    if (ctx.signal.aborted) return fail('Sessão cancelada.');
    const write = ctx.agent.tools.includes('fs.write');
    const code = ctx.task.requiredTools?.includes('shell') || ['implementacao', 'testes'].includes(ctx.task.role ?? '');
    if (code && !(ctx.fullAccess && key) && (!key || !write)) return fail('O Gemini precisa de fs.write e de uma chave do Gemini CLI no cofre para editar uma cópia isolada. Com login pessoal, use uma tarefa de texto.');
    if (!key && !loginAllowsText()) return fail('O perfil Gemini tem configurações externas. Configure uma chave do Gemini CLI para uma sessão isolada.');
    // Gemini ignores supplemental admin policies when system policies exist. Fail closed.
    if (hasSystemPolicies()) return fail('Há políticas de sistema do Gemini. A JL CON não pode garantir a lista de ferramentas nesta instalação.');
    if (['.gemini', '.env'].some((name) => fs.existsSync(path.join(ctx.workdir, name))))
      return fail('Remova configurações locais do Gemini ou .env da cópia antes de executar a sessão.');
    const mcpTools = key && ctx.jlconMcp ? [
      ...(ctx.agent.tools.includes('jlcon.read') ? ['whoami', 'get_progress', 'get_metrics', 'get_events', 'read_delivery'] : []),
      ...(ctx.agent.tools.includes('jlcon.delegate') ? ['assign_task'] : []),
      ...(ctx.agent.tools.includes('desk.request') ? ['request_desktop_access', 'desktop_click'] : []),
      ...(ctx.agent.tools.includes('desk.full') ? ['desktop_act'] : []),
    ] : [];
    const files = key && write ? ['read_file', 'list_directory', 'glob', 'grep_search', 'write_file', 'replace'] : [];
    const parent = fs.realpathSync(path.dirname(ctx.workdir));
    const tmp = fs.mkdtempSync(path.join(parent, '.jlcon-gemini-'));
    const original = fs.lstatSync(tmp);
    try {
      const policy = path.join(tmp, 'session.toml');
      // Autonomia total: no deny-all rule; every tool is allowed (yolo below).
      const rules = ctx.fullAccess ? [] : ['[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 998'];
      if (files.length) rules.push(`[[rule]]\ntoolName = ${JSON.stringify(files)}\ndecision = "allow"\npriority = 999`);
      for (const tool of mcpTools) rules.push(`[[rule]]\nmcpName = "jlcon"\ntoolName = "${tool}"\ndecision = "allow"\npriority = 999`);
      fs.writeFileSync(policy, rules.join('\n\n') + '\n', { mode: 0o600, flag: 'wx' });
      const args = [...bin.prefixArgs, '-p', '', '-o', 'stream-json', '--approval-mode', ctx.fullAccess ? 'yolo' : 'default',
        '--admin-policy', policy, '--extensions', 'none', '--allowed-mcp-server-names', mcpTools.length ? 'jlcon' : randomUUID()];
      if (ctx.agent.model) args.push('-m', ctx.agent.model);
      const env: Record<string, string> = {};
      if (key) {
        env.GEMINI_API_KEY = key;
        env.GEMINI_CLI_HOME = geminiHome(tmp, mcpTools.length ? ctx.jlconMcp : undefined);
      }
      const prompt = !key && write ? ctx.prompt + '\n\nResponda em Markdown. A JL CON salvará apenas sua resposta. Não há acesso aos arquivos nem ao terminal.' : ctx.prompt;
      const clean = (value: string) => redact(key ? value.replaceAll(key, '[redacted]') : value);
      let thread: string | undefined, hint: string | undefined, failed = false, done = false, text = '';
      let usage: Record<string, number> | undefined;
      const res = await runJsonl(
        { command: bin.command, args, cwd: ctx.workdir, stdin: prompt, env },
        ctx.signal,
        (o) => {
          const m = mapGeminiEvent(o);
          if (!m) return;
          if ('thread' in m) thread = clean(m.thread);
          else if ('text' in m) text += m.text;
          else if ('usage' in m) { done = true; usage = m.usage; }
          else if ('done' in m) done = true;
          else if ('failed' in m) { failed = true; hint ??= geminiHint(m.failed); }
          else if (m.action === 'tool') {
            const { phase, tool, status, file } = m.data;
            ctx.onEvent({ kind: 'action', action: 'tool', data: {
              phase, tool: typeof tool === 'string' ? clean(tool) : undefined, status: typeof status === 'string' ? clean(status) : undefined,
              file: typeof file === 'string' ? clean(file) : undefined,
            } });
          } else {
            if (m.action === 'error') failed = true;
            hint ??= geminiHint(String(m.data.message));
          }
        },
        (line) => { hint ??= geminiHint(line); },
        (pid) => ctx.onEvent({ kind: 'session', action: 'process', data: { pid, binary: bin.path, mode: key ? 'perfil isolado, sem shell direto' : 'login da CLI, somente texto' } }),
      );
      const result = { exitCode: res.exitCode, providerSessionId: thread, usage, pid: res.pid };
      text = clean(text.trim());
      if (ctx.signal.aborted || failed || !done || !text || res.exitCode !== 0) {
        const error = ctx.signal.aborted ? 'Sessão cancelada.' : hint ?? 'Gemini CLI não entregou um resultado final válido. Verifique o acesso da CLI ao modelo.';
        return { ...result, summary: '', error };
      }
      if (!key && write) {
        const relative = `entregas/gemini-${ctx.task.id.replace(/[^a-z0-9_-]/gi, '-')}.md`;
        const file = workspaceFile(ctx.workdir, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `> Gemini CLI · resposta de texto salva pela JL CON.\n\n${text}\n`, { flag: 'wx' });
        ctx.onEvent({ kind: 'artifact', action: 'file_change', data: { changes: [{ path: relative, kind: 'write' }], by: 'jlcon' } });
      }
      ctx.onEvent({ kind: 'action', action: 'message', data: { text: text.slice(0, 4000) } });
      return { ...result, summary: text };
    } finally {
      const current = fs.lstatSync(tmp, { throwIfNoEntry: false });
      if (current?.isDirectory() && !current.isSymbolicLink() && current.dev === original.dev && current.ino === original.ino &&
          path.dirname(tmp) === parent && path.basename(tmp).startsWith('.jlcon-gemini-')) {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
      }
    }
  },
};
