// "Conectar MCP": registers the JL CON MCP server in an AI CLI the owner chose, using that CLI's own
// `mcp add` command (syntax checked against codex-cli 0.171, claude 2.1.330 and gemini-cli 0.72 `--help`),
// so the change is visible in the CLI's own `mcp list` and undone with its own `mcp remove`. Only after a click.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execText } from './process.js';
import { locateClaude, locateCodex, locateGemini, type Resolved } from './locate.js';

export type McpProvider = 'codex-cli' | 'claude-code' | 'gemini-cli';
export const MCP_PROVIDERS: McpProvider[] = ['codex-cli', 'claude-code', 'gemini-cli'];
/** Identity each CLI gets inside JL CON. Header-supplied client names can never start with "ai:". */
export const AI_IDENTITY: Record<McpProvider, string> = { 'codex-cli': 'ai:codex', 'claude-code': 'ai:claude', 'gemini-cli': 'ai:gemini' };
const SERVER = 'jlcon';

export interface McpLaunch {
  command: string; // the JL CON runtime (Electron in node mode, or node)
  args: string[]; // [.../dist/mcp.mjs]
  env: Record<string, string>; // ELECTRON_RUN_AS_NODE, JLCON_TOKEN_FILE, JLCON_CLIENT — never a token value
}

export function locateFor(p: McpProvider): Resolved | undefined {
  return p === 'codex-cli' ? locateCodex() : p === 'claude-code' ? locateClaude() : locateGemini();
}

/** Exact argv (no shell) for add/remove/list. */
export function mcpCommands(p: McpProvider, launch: McpLaunch): { add: string[]; remove: string[]; list: string[] } {
  const envPairs = Object.entries(launch.env).map(([k, v]) => `${k}=${v}`);
  switch (p) {
    case 'codex-cli':
      return { add: ['mcp', 'add', SERVER, ...envPairs.flatMap((e) => ['--env', e]), '--', launch.command, ...launch.args], remove: ['mcp', 'remove', SERVER], list: ['mcp', 'list'] };
    case 'claude-code':
      return { add: ['mcp', 'add', '-s', 'user', SERVER, ...envPairs.flatMap((e) => ['-e', e]), '--', launch.command, ...launch.args], remove: ['mcp', 'remove', '-s', 'user', SERVER], list: ['mcp', 'list'] };
    case 'gemini-cli':
      // positionals first: yargs array options (-e) would otherwise swallow the name and command
      return { add: ['mcp', 'add', '-s', 'user', SERVER, launch.command, ...launch.args, ...envPairs.flatMap((e) => ['-e', e])], remove: ['mcp', 'remove', '-s', 'user', SERVER], list: ['mcp', 'list'] };
  }
}

/** Human-readable preview of what a click will run (shown before anything changes). */
export function preview(bin: Resolved, argv: string[]): string {
  const q = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
  return [bin.path, ...argv].map(q).join(' ');
}

export async function run(bin: Resolved, argv: string[], env?: Record<string, string>): Promise<{ ok: boolean; out: string }> {
  const r = await execText(bin.command, [...bin.prefixArgs, ...argv], 60000, env);
  const out = (r.stdout + r.stderr).trim();
  return { ok: r.code === 0, out: out.slice(0, 1500) };
}

/** Is a server named "jlcon" registered in this CLI? (parsed from its own `mcp list`) */
export async function isConnected(p: McpProvider, env?: Record<string, string>): Promise<boolean | 'unknown'> {
  const bin = locateFor(p);
  if (!bin) return false;
  const r = await run(bin, ['mcp', 'list'], env);
  if (!r.ok) return 'unknown';
  return new RegExp(`(^|[\\s✓✗•*-])${SERVER}\\b`, 'm').test(r.out);
}

/** Per-CLI token file location (the token value stays in that file, never in the CLI's config). */
export function tokenFileFor(home: string, p: McpProvider): string {
  const dir = path.join(home, 'clients');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${p}.token`);
}

/** The config file each CLI's `mcp add` writes (user scope). */
export function configFileFor(p: McpProvider): string {
  if (p === 'codex-cli') return path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml');
  if (p === 'claude-code') return process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(os.homedir(), '.claude.json');
  return path.join(process.env.GEMINI_CLI_HOME || os.homedir(), '.gemini', 'settings.json');
}

/** Copy of a CLI's config taken before an automatic change ("Aceitar tudo"). Undo uses the CLI's own
 *  `mcp remove` first; this copy is the fallback the owner can restore by hand. */
export function backupConfig(home: string, p: McpProvider): string | undefined {
  const src = configFileFor(p);
  if (!fs.existsSync(src)) return undefined;
  const dir = path.join(home, 'backups', new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, `${p}-${path.basename(src)}`);
  fs.copyFileSync(src, dst);
  return dst;
}
