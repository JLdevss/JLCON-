import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

// Fixed OS metadata queries only. No argument comes from a folder name, a mission or a discovered program.
const SYSTEM_QUERIES = {
  codex: "Get-AppxPackage -Name OpenAI.Codex -ErrorAction Stop | Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' } | Sort-Object { [version]$_.Version } -Descending | Select-Object -ExpandProperty InstallLocation",
  drives: "[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq [IO.DriveType]::Fixed } | Select-Object -ExpandProperty Name",
};
function windowsLocations(query: keyof typeof SYSTEM_QUERIES): string[] {
  if (process.platform !== 'win32') return [];
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const command = '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ' + SYSTEM_QUERIES[query];
    return execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true, shell: false, timeout: 6000, maxBuffer: 65536, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
    }).split(/\r?\n/).map((s) => s.trim()).filter((s) => /^[a-z]:\\/i.test(s));
  } catch { return []; }
}

export function fixedWindowsDrives(): string[] {
  return windowsLocations('drives').filter((s) => /^[A-Z]:\\$/i.test(s));
}

function regularFile(p: string): boolean {
  try { return fs.lstatSync(p).isFile(); } catch { return false; }
}

let storeCache: { until: number; exe?: string } | undefined;
/** Explorer shortcuts do not inherit the PATH of the Codex terminal. Resolve the current user's signed Store package. */
export function storeCodex(): string | undefined {
  if (process.platform !== 'win32') return;
  if (storeCache && storeCache.until > Date.now() && (!storeCache.exe || regularFile(storeCache.exe))) return storeCache.exe;
  const exe = windowsLocations('codex')
    .filter((p) => /^OpenAI\.Codex_[^\\/]+__2p2nqsd0c76g0$/i.test(path.basename(p)))
    .map((p) => path.join(p, 'app', 'resources', 'codex.exe')).find(regularFile);
  storeCache = { until: Date.now() + (exe ? 300_000 : 15_000), exe };
  return exe;
}

/** Resolved invocation for a known binary: command + fixed leading args (e.g. node + script). */
export interface Resolved {
  command: string;
  prefixArgs: string[];
  path: string;
  via: string;
}

/** Usual install folders checked automatically besides PATH (read-only: we only test whether a file exists). */
export function knownDirs(): string[] {
  const h = os.homedir();
  const e = process.env;
  const win = process.platform === 'win32';
  const local = e.LOCALAPPDATA || path.join(h, 'AppData', 'Local');
  const common = ['.local/bin', '.npm-global/bin', '.bun/bin', '.volta/bin', '.cargo/bin', '.opencode/bin', '.local/share/pnpm'].map((d) => path.join(h, d));
  return [...common, ...(win ? [
    path.join(e.APPDATA || path.join(h, 'AppData', 'Roaming'), 'npm'),
    path.join(local, 'Programs'), path.join(local, 'Microsoft', 'WinGet', 'Links'),
    path.join(h, 'scoop', 'shims'), path.join(local, 'pnpm'), path.join(local, 'Volta', 'bin'),
    path.join(local, 'Microsoft', 'WindowsApps'),
  ] : ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/snap/bin'])];
}
/** Folders the owner confirmed through "Procurar em mais pastas" (kept in settings, applied at startup). */
let extraDirs: string[] = [];
export function setExtraDirs(dirs: string[]) {
  extraDirs = [...new Set(dirs)];
}
function searchDirs(): string[] {
  return [...new Set([...(process.env.PATH || '').split(path.delimiter), ...knownDirs(), ...extraDirs]
    .map((s) => s.replace(/^"|"$/g, '')).filter((p) => path.isAbsolute(p) && !p.startsWith('\\\\')))];
}

export function onPath(name: string): string | undefined {
  // On Windows only real executable extensions count: an extensionless file next to an npm shim is a
  // POSIX shell script that cannot run here. .exe is preferred over .cmd.
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const ext of exts) {
    for (const dir of searchDirs()) {
      if (!dir) continue;
      const p = path.join(dir, name + ext);
      try {
        // lstat: WindowsApps "app execution aliases" (e.g. hermes.exe) are reparse points stat() cannot follow
        const st = fs.lstatSync(p);
        if (st.isFile() || st.isSymbolicLink() || (process.platform === 'win32' && dir.toLowerCase().includes('windowsapps'))) return p;
      } catch {
        /* next */
      }
    }
  }
  return undefined;
}

/**
 * npm installs Windows shims (.cmd) that Node cannot spawn without a shell.
 * We resolve the package's JS entry and run it with node — no shell involved.
 */
function npmShimToNode(shim: string, pkgBin: string, node = 'node'): Resolved | undefined {
  const js = path.join(path.dirname(shim), 'node_modules', ...pkgBin.split('/'));
  return fs.existsSync(js) ? direct(js, 'npm package', node) : undefined;
}

function direct(p: string, via: string, node = 'node'): Resolved {
  if (/\.(c?js|mjs)$/i.test(p)) return { command: process.env.JLCON_NODE || node, prefixArgs: [p], path: p, via };
  if (/\.(cmd|bat)$/i.test(p)) throw new Error(`refusing to run batch shim without a shell: ${p}`);
  return { command: p, prefixArgs: [], path: p, via };
}

export function locateCodex(): Resolved | undefined {
  // The daemon already runs in Node mode, including when Electron is the executable.
  const node = process.execPath;
  if (process.env.JLCON_CODEX_PATH) return direct(process.env.JLCON_CODEX_PATH, 'JLCON_CODEX_PATH', node);
  const p = onPath('codex');
  if (p && (/\.(cmd|bat|ps1)$/i.test(p) || process.platform === 'win32')) {
    const viaNode = npmShimToNode(p, '@openai/codex/bin/codex.js', node);
    if (viaNode) return viaNode;
  }
  if (p && !/\.(cmd|bat|ps1)$/i.test(p) && !/[\\/]Microsoft[\\/]WindowsApps[\\/]/i.test(p)) return direct(p, 'PATH');
  const bundled = storeCodex();
  if (bundled) return direct(bundled, 'Microsoft Store · OpenAI.Codex');
  return p && !/\.(cmd|bat|ps1)$/i.test(p) ? direct(p, 'PATH') : undefined;
}

/** Newest Claude Code binary bundled by the Claude desktop app (Windows), if any. */
export function desktopBundledClaude(): string | undefined {
  const base = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Claude-Data');
  function dirs(folder: string): string[] {
    try {
      if (!fs.lstatSync(folder).isDirectory()) return [];
      return fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => e.name);
    } catch { return []; }
  }
  const found: { p: string; m: number }[] = [];
  for (const acct of dirs(base)) {
    const cc = path.join(base, acct, 'claude-code');
    for (const ver of dirs(cc)) {
      const vdir = path.join(cc, ver);
      for (const h of dirs(vdir)) {
        const exe = path.join(vdir, h, 'claude.exe');
        try {
          const st = fs.lstatSync(exe);
          if (st.isFile()) found.push({ p: exe, m: st.mtimeMs });
        } catch { /* version removed during an update */ }
      }
    }
  }
  return found.sort((a, b) => b.m - a.m)[0]?.p;
}

export function locateClaude(): Resolved | undefined {
  if (process.env.JLCON_CLAUDE_PATH) return direct(process.env.JLCON_CLAUDE_PATH, 'JLCON_CLAUDE_PATH');
  const p = onPath('claude');
  if (p && !/\.(cmd|bat|ps1)$/i.test(p)) return direct(p, 'PATH');
  if (p) {
    const viaNode = npmShimToNode(p.replace(/\.(cmd|ps1|bat)$/i, '') + '.cmd', '@anthropic-ai/claude-code/cli.js');
    if (viaNode) return viaNode;
  }
  const bundled = process.platform === 'win32' ? desktopBundledClaude() : undefined;
  return bundled ? direct(bundled, 'Claude desktop bundle') : undefined;
}

export function locateDeskcrew(): Resolved | undefined {
  if (process.env.JLCON_DESKCREW_PATH) return direct(process.env.JLCON_DESKCREW_PATH, 'JLCON_DESKCREW_PATH');
  const p = onPath('deskcrew');
  return p ? direct(p, 'PATH') : undefined;
}

export function locateSimple(name: string): Resolved | undefined {
  const p = onPath(name);
  if (!p || /\.(cmd|bat|ps1)$/i.test(p)) return undefined;
  return direct(p, 'PATH');
}

function nativeTool(name: string, env: string): Resolved | undefined {
  const override = process.env[env];
  const p = override || onPath(name);
  if (!p || /\.(cmd|ps1|bat)$/i.test(p)) return;
  return direct(p, override ? env : 'PATH');
}
export function locateHermes(): Resolved | undefined {
  const bin = nativeTool('hermes', 'JLCON_HERMES_PATH');
  if (bin) return bin;
  const home = os.homedir();
  for (const venv of ['.hermes/hermes-agent/venv', '.hermes/venv', '.local/share/pipx/venvs/hermes-agent']) {
    const p = path.join(home, venv, process.platform === 'win32' ? 'Scripts/hermes.exe' : 'bin/hermes');
    if (regularFile(p)) return direct(p, 'Hermes Agent · venv');
  }
  return undefined;
}
export function locateGrok(): Resolved | undefined {
  return nativeTool('grok', 'JLCON_GROK_PATH') ?? nativeTool('grok-build', 'JLCON_GROK_PATH');
}

export function locateGemini(): Resolved | undefined {
  if (process.env.JLCON_GEMINI_PATH) return direct(process.env.JLCON_GEMINI_PATH, 'JLCON_GEMINI_PATH');
  const p = onPath('gemini');
  if (!p) return undefined;
  if (/\.(cmd|ps1|bat)$/i.test(p) || !path.extname(p)) {
    const viaNode = npmShimToNode(p.replace(/\.(cmd|ps1|bat)$/i, '') + '.cmd', '@google/gemini-cli/bundle/gemini.js');
    if (viaNode) return viaNode;
  }
  return /\.(cmd|bat|ps1)$/i.test(p) ? undefined : direct(p, 'PATH');
}
