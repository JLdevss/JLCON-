import { cliTuning } from '../core/execution.js';
import type { Adapter, AdapterEvent, RunContext, RunOutcome } from './types.js';
import { runJsonl } from './process.js';
import { locateCodex } from './locate.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * On Windows, Codex only enforces `workspace-write` through its Windows sandbox, which is switched on by
 * `[windows] sandbox = "elevated" | "unelevated"` in the user's ~/.codex/config.toml. Because sessions run with
 * `--ignore-user-config`, that line would be dropped and Codex falls back to read-only ("blocked by policy").
 * We pass the user's own sandbox mode back explicitly — nothing else from their config, and never a bypass.
 */
export function codexWindowsSandbox(configText?: string): string | undefined {
  const override = process.env.JLCON_CODEX_WINDOWS_SANDBOX;
  if (configText === undefined && override && SANDBOX_MODES.has(override)) return override;
  let text = configText;
  if (text === undefined) {
    try {
      text = fs.readFileSync(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'), 'utf8');
    } catch {
      return undefined;
    }
  }
  return windowsSandboxFromToml(text);
}

const SANDBOX_MODES = new Set(['elevated', 'unelevated', 'mxc']);
const bareKey = (k: string) => k.split('.').map((part) => part.trim().replace(/^(["'])(.*)\1$/, '$2')).join('.');
/**
 * Minimal TOML reading of the one key Codex uses: `[windows] sandbox = "…"`, also written as
 * `windows.sandbox = "…"` or `windows = { sandbox = "…" }`. Tolerates CRLF, spaces, quoted keys and comments.
 */
function windowsSandboxFromToml(text: string): string | undefined {
  let table = '';
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[[')) { table = '\0'; continue; }
    const header = /^\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (header) { table = bareKey(header[1]); continue; }
    const kv = /^((?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*'))*)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    const full = [table, bareKey(kv[1])].filter(Boolean).join('.');
    let value = kv[2];
    if (full === 'windows') {
      const inner = /^\{(.*)\}\s*(?:#.*)?$/.exec(value)?.[1];
      const m = inner && /(?:^|,)\s*(?:sandbox|"sandbox"|'sandbox')\s*=\s*("[^"]*"|'[^']*')/.exec(inner);
      if (!m) continue;
      value = m[1];
    } else if (full !== 'windows.sandbox') continue;
    const mode = /^(["'])\s*([A-Za-z-]+)\s*\1\s*(?:#.*)?$/.exec(value.trim())?.[2]?.toLowerCase();
    return mode && SANDBOX_MODES.has(mode) ? mode : undefined;
  }
  return undefined;
}

/**
 * Codex CLI adapter — `codex exec --json` (verified against codex-cli 0.171.0 `exec --help`).
 * Uses the user's own Codex login. Runs inside the agent's worktree with the workspace-write sandbox.
 * `--ignore-user-config` keeps the user's personal MCP servers/config out of the session (auth still applies).
 */
export function mapCodexEvent(o: Record<string, unknown>): AdapterEvent | { thread: string } | { usage: Record<string, number> } | { failed: string } | null {
  const type = o.type as string;
  if (type === 'thread.started') return { thread: String(o.thread_id) };
  if (type === 'turn.completed') return { usage: (o.usage as Record<string, number>) ?? {} };
  if (type === 'turn.failed') return { failed: String((o.error as { message?: string })?.message ?? 'turn failed') };
  if (type === 'error') return { kind: 'action', action: 'error', data: { message: o.message } };
  if (type === 'item.started' || type === 'item.completed' || type === 'item.updated') {
    const item = (o.item ?? {}) as Record<string, unknown>;
    const it = item.type as string;
    const phase = type.split('.')[1];
    switch (it) {
      case 'reasoning':
        return null; // private reasoning is never shown
      case 'agent_message':
        return phase === 'completed' ? { kind: 'action', action: 'message', data: { text: item.text } } : null;
      case 'command_execution':
        return { kind: 'action', action: 'command', data: { command: item.command, status: item.status, exitCode: item.exit_code, phase } };
      case 'file_change':
        return phase === 'completed' ? { kind: 'artifact', action: 'file_change', data: { changes: item.changes } } : null;
      case 'mcp_tool_call':
        return { kind: 'action', action: 'tool', data: { server: item.server, tool: item.tool, status: item.status, phase } };
      case 'web_search':
        return { kind: 'action', action: 'web_search', data: { query: item.query, phase } };
      case 'todo_list':
        return { kind: 'action', action: 'plan', data: { items: item.items } };
      case 'error':
        return { kind: 'action', action: 'warning', data: { message: item.message } };
      default:
        return { kind: 'action', action: it || 'item', data: { phase } };
    }
  }
  return null;
}

const toml = (s: string) => JSON.stringify(s); // JSON strings are valid TOML basic strings

export const codexAdapter: Adapter = {
  id: 'codex-cli',
  simulated: false,
  async run(ctx: RunContext): Promise<RunOutcome> {
    const bin = locateCodex();
    if (!bin) return { exitCode: null, summary: '', error: 'Codex CLI not found' };
    // Autonomia total (approved by the owner for this mission): no sandbox, network and the whole disk.
    const mode = ctx.fullAccess ? 'danger-full-access' : ctx.agent.tools.includes('fs.write') ? 'workspace-write' : 'read-only';
    const args = [...bin.prefixArgs, 'exec', '--json', '--ephemeral', '--ignore-user-config', '-s', mode, '-C', ctx.workdir];
    if (ctx.agent.model) args.push('-m', ctx.agent.model);
    args.push(...cliTuning('codex-cli', ctx.agent));
    const winSandbox = process.platform === 'win32' && !ctx.fullAccess ? codexWindowsSandbox() : undefined;
    if (winSandbox) args.push('-c', `windows.sandbox=${toml(winSandbox)}`);
    else if (process.platform === 'win32' && !ctx.fullAccess)
      ctx.onEvent({ kind: 'action', action: 'warning', data: { message: 'Sandbox do Windows do Codex não configurado ([windows] sandbox em ~/.codex/config.toml): o Codex vai rodar só-leitura e não conseguirá escrever arquivos.' } });
    if (ctx.jlconMcp) {
      args.push('-c', `mcp_servers.jlcon.command=${toml(ctx.jlconMcp.command)}`);
      args.push('-c', `mcp_servers.jlcon.args=[${ctx.jlconMcp.args.map(toml).join(',')}]`);
      const env = Object.entries(ctx.jlconMcp.env).map(([k, v]) => `${k}=${toml(v)}`).join(',');
      args.push('-c', `mcp_servers.jlcon.env={${env}}`);
    }
    args.push('-'); // prompt from stdin: no quoting issues, nothing user-controlled in argv
    let thread: string | undefined;
    let summary = '';
    let failed: string | undefined;
    let usage: Record<string, number> | undefined;
    const res = await runJsonl(
      { command: bin.command, args, cwd: ctx.workdir, stdin: ctx.prompt },
      ctx.signal,
      (o) => {
        const m = mapCodexEvent(o);
        if (!m) return;
        if ('thread' in m) thread = m.thread;
        else if ('usage' in m) usage = m.usage;
        else if ('failed' in m) failed = m.failed;
        else {
          if (m.action === 'message') summary = String(m.data.text ?? '');
          ctx.onEvent(m);
        }
      },
      (line, stream) => {
        if (stream === 'stderr' && /ERROR|error:/i.test(line)) ctx.onEvent({ kind: 'action', action: 'stderr', data: { line: line.slice(0, 400) } });
      },
      (pid) => ctx.onEvent({ kind: 'session', action: 'process', data: { pid, binary: bin.path } }),
    );
    return { exitCode: res.exitCode, summary, providerSessionId: thread, usage, error: failed, pid: res.pid };
  },
};
