import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Adapter, RunContext, RunOutcome } from './types.js';
import { runJsonl } from './process.js';

/**
 * SCRIPTED TEST PROVIDER — NOT AI.
 * Each session is a real, separate OS process (dist/scripted-agent.mjs) that executes the task's
 * deterministic `script` inside its own worktree. It exists to prove the executor, queue, worktrees,
 * diffs, tests and Deskcrew routing while no AI account is available. Every event it produces is
 * flagged `simulated: true` and the UI labels it "SIMULADO (sem IA)".
 */
export function scriptedAgentPath(): string {
  if (process.env.JLCON_SCRIPTED_AGENT) return process.env.JLCON_SCRIPTED_AGENT;
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, 'scripted-agent.mjs');
}

export const scriptedAdapter: Adapter = {
  id: 'simulated',
  simulated: true,
  async run(ctx: RunContext): Promise<RunOutcome> {
    let summary = '';
    let error: string | undefined;
    const res = await runJsonl(
      {
        command: process.execPath,
        args: [scriptedAgentPath()],
        cwd: ctx.workdir,
        env: { ELECTRON_RUN_AS_NODE: '1', ...(ctx.jlconMcp?.env ?? {}), JLCON_AGENT_NAME: ctx.agent.name },
        stdin: JSON.stringify({ script: ctx.task.script ?? [{ message: 'no script' }] }),
      },
      ctx.signal,
      (o) => {
        if (o.type === 'done') summary = String(o.summary ?? '');
        else if (o.type === 'fail') error = String(o.error ?? 'failed');
        else ctx.onEvent({ kind: (o.kind as 'action') ?? 'action', action: String(o.action), data: (o.data as Record<string, unknown>) ?? {} });
      },
      (line) => ctx.onEvent({ kind: 'action', action: 'stderr', data: { line: line.slice(0, 400) } }),
      (pid) => ctx.onEvent({ kind: 'session', action: 'process', data: { pid, binary: 'scripted-agent (não é IA)' } }),
    );
    return { exitCode: res.exitCode, summary, error, pid: res.pid };
  },
};
