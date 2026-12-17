import { cliTuning } from '../core/execution.js';
import { redact } from '../core/store.js';
import type { Adapter, AdapterEvent, RunContext, RunOutcome } from './types.js';
import { runJsonl } from './process.js';
import { locateClaude } from './locate.js';

/**
 * Claude Code adapter — `claude -p --output-format stream-json --verbose`
 * (flags verified against Claude Code 2.1.330 `--help`). Uses the user's own Claude Code login.
 */
export function mapClaudeEvent(o: Record<string, unknown>): (AdapterEvent | { session: string } | { result: Record<string, unknown> })[] {
  const type = o.type as string;
  if (type === 'system' && o.subtype === 'init') return [{ session: String(o.session_id) }];
  if (type === 'result') return [{ result: o }];
  if (type === 'assistant') {
    const content = ((o.message as { content?: unknown[] })?.content ?? []) as Record<string, unknown>[];
    const out: AdapterEvent[] = [];
    for (const c of content) {
      if (c.type === 'text') out.push({ kind: 'action', action: 'message', data: { text: c.text } });
      else if (c.type === 'tool_use') {
        const input = (c.input ?? {}) as Record<string, unknown>;
        const name = String(c.name);
        if (name === 'Bash') out.push({ kind: 'action', action: 'command', data: { command: input.command, phase: 'started' } });
        else if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(name))
          out.push({ kind: 'artifact', action: 'file_change', data: { changes: [{ path: input.file_path, kind: name.toLowerCase() }] } });
        else out.push({ kind: 'action', action: 'tool', data: { tool: name } });
      }
      // 'thinking' blocks are private reasoning: never forwarded
    }
    return out;
  }
  return [];
}

function claudeError(text: string) {
  if (/not logged in|authentication|api.?key|unauthorized|login required|401\b|403\b/i.test(text))
    return 'O Claude Code não confirmou o acesso. Confira o login da CLI com claude auth status.';
  if (/quota|credit|rate.?limit|usage limit|429\b/i.test(text)) return 'O Claude Code informou um limite de uso ou crédito.';
  if (/unknown option|unrecognized|invalid option/i.test(text)) return 'A versão do Claude Code não aceitou o modo restrito. Atualize a CLI.';
  return undefined;
}

export const claudeAdapter: Adapter = {
  id: 'claude-code',
  simulated: false,
  async run(ctx: RunContext): Promise<RunOutcome> {
    const bin = locateClaude();
    if (!bin) return { exitCode: null, summary: '', error: 'Claude Code CLI não encontrado.' };
    if (ctx.signal.aborted) return { exitCode: null, summary: '', error: 'Sessão cancelada.' };
    const tools = ctx.agent.tools;
    // --tools controls availability, whereas --allowedTools only controls prompts.
    // Restricted file tools are confined to the worktree. The daemon runs the approved
    // verifier separately. Never add Bash or PowerShell to the restricted tool list.
    const builtin = tools.includes('fs.write') ? ['Read', 'Glob', 'Grep', 'Edit', 'Write'] : [];
    // Autonomia total (approved by the owner for this mission): every built-in tool, no permission checks.
    const full = ctx.fullAccess === true;
    const mcp = [
      ...(tools.includes('jlcon.read') ? ['whoami', 'get_progress', 'get_metrics', 'get_events', 'read_delivery'] : []),
      ...(tools.includes('jlcon.delegate') ? ['assign_task'] : []),
      ...(tools.includes('desk.request') ? ['request_desktop_access', 'desktop_click'] : []),
      ...(tools.includes('desk.full') ? ['desktop_act'] : []),
    ];
    const args = full
      ? [...bin.prefixArgs, '-p', '--output-format', 'stream-json', '--verbose',
        '--strict-mcp-config', '--no-session-persistence', '--permission-mode', 'bypassPermissions', '--permission-prompts', 'none',
        '--tools', 'default']
      : [...bin.prefixArgs, '-p', '--output-format', 'stream-json', '--verbose', '--restricted',
        '--strict-mcp-config', '--no-session-persistence', '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
        '--tools', builtin.join(',')];
    const allow = full ? [] : [...builtin];
    if (ctx.jlconMcp && mcp.length) {
      // Inline configuration contains a path to the scoped token, never its value.
      // No shared .mcp file remains after cancellation or a failed launch.
      args.push('--mcp-config', JSON.stringify({ mcpServers: { jlcon: ctx.jlconMcp } }));
      allow.push(...mcp.map((name) => `mcp__jlcon__${name}`));
    } else if (!full) args.push('--safe-mode');
    if (allow.length) args.push('--allowedTools', allow.join(','));
    if (ctx.agent.model) args.push('--model', ctx.agent.model);
    args.push(...cliTuning('claude-code', ctx.agent));
    let session: string | undefined, hint: string | undefined;
    let summary = '', failure = false, received = false;
    let usage: Record<string, number> | undefined;
    const res = await runJsonl(
      { command: bin.command, args, cwd: ctx.workdir, stdin: ctx.prompt },
      ctx.signal,
      (o) => {
        for (const m of mapClaudeEvent(o)) {
          if ('session' in m) session = m.session;
          else if ('result' in m) {
            const r = m.result;
            received = true;
            failure = failure || !!r.is_error || r.subtype !== 'success';
            if (failure) hint ??= claudeError(String(r.result ?? '') + ' ' + String(r.errors ?? ''));
            else if (typeof r.result === 'string') summary = redact(r.result.trim());
            const u = (r.usage ?? {}) as Record<string, unknown>;
            usage = {};
            for (const k of ['input_tokens', 'output_tokens']) if (typeof u[k] === 'number') usage[k] = u[k];
            if (typeof r.total_cost_usd === 'number') usage.cost_usd_reported = r.total_cost_usd;
          } else if (m.action === 'message') hint ??= claudeError(String(m.data.text));
          else ctx.onEvent(m);
        }
      },
      (line) => { hint ??= claudeError(line); },
      (pid) => ctx.onEvent({ kind: 'session', action: 'process', data: { pid, binary: bin.path, mode: 'restrito, sem shell direto' } }),
    );
    const error = ctx.signal.aborted ? 'Sessão cancelada.' : failure || !received || res.exitCode !== 0 || !summary
      ? hint ?? 'Claude Code não entregou uma resposta final válida. Verifique a autenticação e o modo restrito da CLI.'
      : undefined;
    if (!error) ctx.onEvent({ kind: 'action', action: 'message', data: { text: summary.slice(0, 4000) } });
    return { exitCode: res.exitCode, summary: error ? '' : summary, providerSessionId: session, usage, error, pid: res.pid };
  },
};
