import { killTree } from './process.js';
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

function run(args: string[], timeoutMs = 30000, signal?: AbortSignal): Promise<{ code: number; stdout: string; stderr: string }> {
  const bin = locateDeskcrew();
  if (!bin) return Promise.resolve({ code: -1, stdout: '', stderr: 'deskcrew not found' });
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({code:1,stdout:'',stderr:'Cancelado'});
    const child = execFile(bin.command, [...bin.prefixArgs, ...args], { windowsHide:true }, (err,stdout,stderr) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve({ code: err || signal?.aborted ? 1 : 0, stdout: String(stdout), stderr: String(stderr) });
    });
    const stop = () => { if (child.pid && child.exitCode === null) killTree(child.pid); };
    const timer = setTimeout(stop,timeoutMs);
    signal?.addEventListener('abort',stop,{once:true});
  });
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

/**
 * Every Deskcrew 0.1.37 command an agent may use with "desktop" scope (Autonomia total), taken from `deskcrew help`.
 * Left out on purpose: setup/mcp (rewrite other AIs' configs), quit/resume/cursor/quiet/browsers (Deskcrew's own
 * global switches, browsers needs an administrator) and session/trace (join or read other agents' recordings).
 */
export const DESK_VERBS = new Set([
  'windows', 'see', 'get', 'table', 'shot', 'click', 'hover', 'check', 'uncheck', 'toggle', 'expand', 'collapse', 'clear', 'show', 'is',
  'set', 'type', 'key', 'select', 'pick-file', 'scroll', 'wait', 'down', 'up', 'drag', 'draw', 'do', 'launch', 'focus', 'close', 'place',
  'cdp', 'apps', 'screens', 'notifications', 'clip', 'processes', 'kill', 'run', 'fetch', 'notify', 'settings', 'reg', 'file', 'log', 'status',
]);
/** Commands that act on the system itself (programs, files, registry, network, settings), not on what is on the
 *  screen. They need the owner's "acesso total ao PC" for the mission; a desktop-only approval does not cover them. */
export const DESK_SYSTEM_VERBS = new Set(['run', 'kill', 'fetch', 'settings', 'reg', 'file']);
/** Commands that only look (or wait): they don't count as having done something on the screen. */
const DESK_LOOK_VERBS = new Set(['windows', 'see', 'get', 'table', 'shot', 'is', 'apps', 'screens', 'notifications', 'processes', 'log', 'status', 'wait']);

/** Did this command change something on the desktop (and not only read it)? `clip` without a value only reads. */
export function isDeskAction(verb: string, args: string[]): boolean {
  if (verb === 'clip') return args.length > 0;
  return DESK_VERBS.has(verb) && !DESK_LOOK_VERBS.has(verb);
}

/** What a reply may show in the activity log. Screen text, the clipboard, files and command output can hold
 *  anything (passwords included), so those replies are logged only by size; the agent still gets the full reply. */
export function deskReplyForLog(verb: string, reply: string): string {
  const opaque = DESK_LOOK_VERBS.has(verb) || DESK_SYSTEM_VERBS.has(verb) || ['do', 'type', 'set', 'clip', 'cdp', 'pick-file'].includes(verb);
  return opaque && verb !== 'wait' ? `[resposta com ${reply.length} caracteres]` : reply.slice(0, 300);
}

/** Flags that would change who acts (another agent's cursor/identity) or join someone else's recording. */
const IDENTITY_FLAGS = /^--?(agent|session)(=|$)/i;

export function checkDeskCommand(verb: unknown, args: unknown): string | undefined {
  if (typeof verb !== 'string' || !DESK_VERBS.has(verb)) return `comando do Deskcrew não permitido: ${String(verb)}`;
  if (!Array.isArray(args) || args.length > 40 || !args.every((a) => typeof a === 'string' && a.length <= 4000)) return 'argumentos inválidos';
  if (args.some((a) => IDENTITY_FLAGS.test(a))) return 'o agente sempre age como ele mesmo: --agent e --session não são aceitos';
  return undefined;
}

export interface DeskRunResult {
  ok: boolean;
  reply: string;
  startedAt: string;
  endedAt: string;
}

/** One Deskcrew command as this agent (its own cursor). Separate arguments, no shell. Validate with checkDeskCommand first. */
export async function deskRun(agentName: string, verb: string, args: string[], window?: string, signal?: AbortSignal): Promise<DeskRunResult> {
  const problem = checkDeskCommand(verb, args);
  const startedAt = new Date().toISOString();
  if (problem) return { ok: false, reply: problem, startedAt, endedAt: startedAt };
  const r = await run(['--agent', agentName, ...(window ? ['-w', window] : []), verb, ...args], 120000, signal);
  const reply = (r.stdout + (r.stderr ? `\n${r.stderr}` : '')).trim().slice(0, 6000);
  return { ok: r.code === 0 && !/^error\b/i.test(reply), reply, startedAt, endedAt: new Date().toISOString() };
}

export async function deskcrewVersion(): Promise<string | undefined> {
  const r = await run(['--version'], 10000);
  return r.code === 0 ? r.stdout.trim() : undefined;
}
