// "Conectar MCP": registers the JL CON MCP server in an AI CLI the owner chose, using that CLI's own
// `mcp add` command (syntax checked against codex-cli 0.171, claude 2.1.330 and gemini-cli 0.72 `--help`),
// so the change is visible in the CLI's own `mcp list` and undone with its own `mcp remove`. Only after a click.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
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

/** A server name must be the row label, not a prefix like jlcon-old or part of a command. */
export function hasJlconRow(output: string): boolean {
  return /^\s*(?:[^\p{L}\p{N}_\s]+\s*)?jlcon(?=:|\s|$)/mu.test(stripVTControlCharacters(output));
}

/** Inspect the complete list, not the short diagnostic preview returned by run(). */
export async function isConnected(p: McpProvider, env?: Record<string, string>): Promise<boolean | 'unknown'> {
  const bin = locateFor(p);
  if (!bin) return false;
  const r = await execText(bin.command, [...bin.prefixArgs, 'mcp', 'list'], 60000, env);
  if (r.code !== 0) return 'unknown';
  return hasJlconRow(r.stdout) || hasJlconRow(r.stderr);
}

/** Per-CLI token file location (the token value stays in that file, never in the CLI's config). */
export function tokenFileFor(home: string, p: McpProvider): string {
  const dir = path.join(home, 'clients');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${p}.token`);
}

/** The config file each CLI's `mcp add` writes (user scope). */
export function configFileFor(p: McpProvider, env: Record<string, string> = {}): string {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  if (p === 'codex-cli') return path.join(env.CODEX_HOME || process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml');
  if (p === 'claude-code') return path.join(env.CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || home, '.claude.json');
  return path.join(env.GEMINI_CLI_HOME || process.env.GEMINI_CLI_HOME || home, '.gemini', 'settings.json');
}

/** A record in our state can outlive a user edit or a different installation.
 * Never remove a namesake unless it still points at this runtime and scoped client. */
export async function matchesRegistration(p: McpProvider, launch: McpLaunch, env?: Record<string, string>): Promise<boolean> {
  try {
    let entry: Partial<McpLaunch> | undefined;
    if (p === 'codex-cli') {
      const bin = locateFor(p);
      if (!bin) return false;
      const r = await execText(bin.command, [...bin.prefixArgs, 'mcp', 'get', SERVER, '--json'], 20000, env);
      if (r.code !== 0) return false;
      entry = JSON.parse(r.stdout).transport;
    } else {
      const raw = fs.readFileSync(configFileFor(p, env), 'utf8').replace(/^\uFEFF/, '');
      entry = JSON.parse(raw).mcpServers?.[SERVER];
    }
    return !!entry && entry.command === launch.command && JSON.stringify(entry.args) === JSON.stringify(launch.args)
      && ['JLCON_TOKEN_FILE', 'JLCON_CLIENT', 'ELECTRON_RUN_AS_NODE', 'JLCON_HOME'].every((key) => entry.env?.[key] === launch.env[key]);
  } catch { return false; }
}

/** A config can contain third-party credentials. Create a private destination BEFORE copying it. */
function privateBackupFolder(home: string) {
  const parent = path.join(home, 'backups');
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(parent).isDirectory()) throw new Error('A pasta local de backups não é um diretório seguro.');
  const dir = fs.mkdtempSync(path.join(parent, new Date().toISOString().replace(/[:.]/g, '-') + '-'));
  if (process.platform === 'win32') {
    const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    const options = { windowsHide: true, timeout: 8000, encoding: 'utf8' as const, stdio: 'pipe' as const };
    const sid = execFileSync(path.join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options).match(/S-1-[\d-]+/)?.[0];
    if (!sid) throw new Error('Não foi possível identificar o usuário para o backup privado.');
    execFileSync(path.join(system, 'icacls.exe'), [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`], options);
  } else fs.chmodSync(dir, 0o700);
  return dir;
}

export function backupConfig(home: string, p: McpProvider, env?: Record<string, string>): string | undefined {
  const src = configFileFor(p, env);
  if (!fs.existsSync(src)) return undefined;
  if (!fs.lstatSync(src).isFile()) throw new Error('A configuração da CLI não é um arquivo comum. Nenhuma alteração realizada.');
  const dir = privateBackupFolder(home);
  const dst = path.join(dir, `${p}-${path.basename(src)}`);
  fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
  if (process.platform !== 'win32') fs.chmodSync(dst, 0o600);
  return dst;
}
