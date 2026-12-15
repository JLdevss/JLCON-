import { execFile } from 'node:child_process';
import { locateDeskcrew } from './locate.js';

/**
 * Deskcrew desktop-control adapter (CLI). Verified against deskcrew 0.1.37 `help`:
 *   windows [filter]        -> lines like:  w8* "Title" App
 *   -w <win> --agent <name> click "Name"
 * JL CON never lets an agent call deskcrew directly: the daemon resolves the window,
 * checks it against the mission grant (exact title), then runs one click as that agent.
 */
export interface DeskWindow {
  handle: string;
  title: string;
  app: string;
}

export function parseWindows(out: string): DeskWindow[] {
  const res: DeskWindow[] = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*(w\d+)\*?\s+"((?:[^"\\]|\\.)*)"\s*(.*)$/);
    if (m) res.push({ handle: m[1], title: m[2], app: m[3].trim() });
  }
  return res;
}

function run(args: string[], timeoutMs = 30000): Promise<{ code: number; stdout: string; stderr: string }> {
  const bin = locateDeskcrew();
  if (!bin) return Promise.resolve({ code: -1, stdout: '', stderr: 'deskcrew not found' });
  return new Promise((resolve) =>
    execFile(bin.command, [...bin.prefixArgs, ...args], { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) }),
    ),
  );
}

export async function listWindows(filter: string, agentName?: string): Promise<DeskWindow[]> {
  const r = await run([...(agentName ? ['--agent', agentName] : []), 'windows', filter]);
  return parseWindows(r.stdout);
}

export interface DeskClickResult {
  ok: boolean;
  handle?: string;
  reply: string;
  startedAt: string;
  endedAt: string;
}

export async function deskClick(agentName: string, exactTitle: string, target: string): Promise<DeskClickResult> {
  const startedAt = new Date().toISOString();
  const wins = (await listWindows(exactTitle, agentName)).filter((w) => w.title === exactTitle);
  if (wins.length !== 1) {
    return { ok: false, reply: `window "${exactTitle}" ${wins.length ? 'is ambiguous' : 'not found'}`, startedAt, endedAt: new Date().toISOString() };
  }
  const r = await run(['-w', wins[0].handle, '--agent', agentName, 'click', target]);
  const reply = (r.stdout + r.stderr).trim().slice(0, 500);
  return { ok: r.code === 0 && !/^error|not found|refused/i.test(reply), handle: wins[0].handle, reply, startedAt, endedAt: new Date().toISOString() };
}

export async function deskcrewVersion(): Promise<string | undefined> {
  const r = await run(['--version'], 10000);
  return r.code === 0 ? r.stdout.trim() : undefined;
}
