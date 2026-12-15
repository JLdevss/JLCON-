import fs from 'node:fs';
import path from 'node:path';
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

export const claudeAdapter: Adapter = {
  id: 'claude-code',
  simulated: false,
  async run(ctx: RunContext): Promise<RunOutcome> {
    const bin = locateClaude();
    if (!bin) return { exitCode: null, summary: '', error: 'Claude Code CLI not found' };
    const args = [
      ...bin.prefixArgs,
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'acceptEdits',
      '--allowedTools',
      'Read',
      'Edit',
      'Write',
      'Glob',
      'Grep',
      'Bash(node:*)',
      'Bash(git status:*)',
      'Bash(git diff:*)',
      'mcp__jlcon',
    ];
    if (ctx.agent.model) args.push('--model', ctx.agent.model);
    if (ctx.jlconMcp) {
      const cfg = path.join(ctx.workdir, '..', `.mcp-${ctx.task.id}.json`);
      fs.writeFileSync(cfg, JSON.stringify({ mcpServers: { jlcon: { command: ctx.jlconMcp.command, args: ctx.jlconMcp.args, env: ctx.jlconMcp.env } } }), { mode: 0o600 });
      args.push('--mcp-config', cfg, '--strict-mcp-config');
    }
    let session: string | undefined;
    let summary = '';
    let error: string | undefined;
    let usage: Record<string, number> | undefined;
    const res = await runJsonl(
      { command: bin.command, args, cwd: ctx.workdir, stdin: ctx.prompt },
      ctx.signal,
      (o) => {
        for (const m of mapClaudeEvent(o)) {
          if ('session' in m) session = m.session;
          else if ('result' in m) {
            const r = m.result;
            summary = String(r.result ?? summary);
            if (r.is_error) error = String(r.result ?? r.subtype);
            const u = (r.usage ?? {}) as Record<string, number>;
            usage = { input_tokens: u.input_tokens, output_tokens: u.output_tokens };
            if (typeof r.total_cost_usd === 'number') usage.cost_usd_reported = r.total_cost_usd;
          } else ctx.onEvent(m);
        }
      },
      (line, stream) => stream === 'stderr' && ctx.onEvent({ kind: 'action', action: 'stderr', data: { line: line.slice(0, 400) } }),
      (pid) => ctx.onEvent({ kind: 'session', action: 'process', data: { pid, binary: bin.path } }),
    );
    return { exitCode: res.exitCode, summary, providerSessionId: session, usage, error, pid: res.pid };
  },
};
