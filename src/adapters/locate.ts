import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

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
  const roaming = e.APPDATA || path.join(h, 'AppData', 'Roaming');
  const programFiles = e.ProgramFiles || 'C:\\Program Files';
  return [...common, ...(win ? [
    ...(e.NPM_CONFIG_PREFIX ? [e.NPM_CONFIG_PREFIX] : []),
    path.join(roaming, 'npm'),
    path.join(local, 'Programs'), path.join(local, 'Microsoft', 'WinGet', 'Links'),
    path.join(h, 'scoop', 'shims'), path.join(local, 'pnpm'), ...(e.PNPM_HOME ? [e.PNPM_HOME] : []),
    path.join(local, 'Volta', 'bin'), ...(e.NVM_SYMLINK ? [e.NVM_SYMLINK] : []), path.join(programFiles, 'nodejs'),
    path.join(local, 'Microsoft', 'WindowsApps'),
  ] : ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/snap/bin'])];
}

let registryCache: { until: number; dirs: string[] } | undefined;
/**
 * The PATH the user sees in a new terminal lives in the registry (HKCU\\Environment + the machine key).
 * An app opened from a shortcut or started before an install keeps an older copy in process.env, so
 * a CLI installed later (e.g. `npm i -g @openai/codex`) would be "not on PATH". Fixed query, no input.
 */
export function registryPathDirs(): string[] {
  if (process.platform !== 'win32') return [];
  if (registryCache && registryCache.until > Date.now()) return registryCache.dirs;
  const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  const keys = ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'];
  const dirs: string[] = [];
  for (const key of keys) {
    try {
      const out = execFileSync(reg, ['query', key, '/v', 'Path'], {
        windowsHide: true, shell: false, timeout: 3000, maxBuffer: 65536, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
      });
      dirs.push(...parseRegistryPath(out));
    } catch { /* key or value missing */ }
  }
  registryCache = { until: Date.now() + 60_000, dirs };
  return dirs;
}
/** Parses `reg query ... /v Path` output and expands %VARS% from the current environment. */
export function parseRegistryPath(out: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(out);
  if (!m) return [];
  const lookup = (name: string) => env[name] ?? Object.entries(env).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
  return m[1].split(';').map((d) => d.trim().replace(/%([^%]+)%/g, (all, v) => lookup(v) ?? all)).filter((d) => d && !d.includes('%'));
}
/** Folders the owner confirmed through "Procurar em mais pastas" (kept in settings, applied at startup). */
let extraDirs: string[] = [];
export function setExtraDirs(dirs: string[]) {
  extraDirs = [...new Set(dirs)];
}
function searchDirs(): string[] {
  return [...new Set([...(process.env.PATH || '').split(path.delimiter), ...registryPathDirs(), ...knownDirs(), ...extraDirs]
    .map((s) => s.replace(/^"|"$/g, '')).filter((p) => path.isAbsolute(p) && !p.startsWith('\\\\')))];
}

export function onPath(name: string): string | undefined {
  return onPathAll(name)[0];
}

/** Every match, in PATH order; on Windows .exe before .cmd before .bat. */
export function onPathAll(name: string): string[] {
  // On Windows only real executable extensions count: an extensionless file next to an npm shim is a
  // POSIX shell script that cannot run here. .exe is preferred over .cmd.
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  const found: string[] = [];
  for (const ext of exts) {
    for (const dir of searchDirs()) {
      if (!dir) continue;
      const p = path.join(dir, name + ext);
      try {
        // lstat: WindowsApps "app execution aliases" (e.g. hermes.exe) are reparse points stat() cannot follow
        const st = fs.lstatSync(p);
        if (st.isFile() || st.isSymbolicLink() || (process.platform === 'win32' && dir.toLowerCase().includes('windowsapps'))) found.push(p);
      } catch {
        /* next */
      }
    }
  }
  return found;
}

/**
 * npm installs Windows shims (.cmd) that Node cannot spawn without a shell.
 * We resolve the package's JS entry and run it with node — no shell involved.
 */
function npmShimToNode(shim: string, pkgBin: string, node = 'node'): Resolved | undefined {
  const js = path.join(path.dirname(shim), 'node_modules', ...pkgBin.split('/'));
  if (fs.existsSync(js)) return direct(js, 'npm package', node);
  // pnpm, nvm-windows and custom npm prefixes write shims whose package is not next to them:
  // read the script the shim points at (relative to the shim's folder) instead of guessing.
  const target = shimTarget(shim, pkgBin);
  return target ? direct(target, 'npm package', node) : undefined;
}

/** Script a .cmd/.ps1 shim runs, if it is the expected package entry and exists. Only read, never executed. */
export function shimTarget(shim: string, pkgBin: string): string | undefined {
  const dir = path.dirname(shim);
  const want = pkgBin.split('/').join(path.sep).toLowerCase();
  for (const file of [shim, shim.replace(/\.(cmd|bat|ps1)$/i, '.cmd'), shim.replace(/\.(cmd|bat|ps1)$/i, '.ps1')]) {
    let text: string;
    try {
      if (!fs.lstatSync(file).isFile() || fs.lstatSync(file).size > 65536) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch { continue; }
    // %~dp0\..\x.js (cmd), %dp0%\x.js (npm cmd-shim), $basedir/x.js (ps1)
    for (const m of text.matchAll(/(?:%~dp0%?|%dp0%|\$basedir)[\\/]*([^"'\s%$]+?\.(?:c?js|mjs))/gi)) {
      const js = path.resolve(dir, m[1].replace(/[\\/]+/g, path.sep));
      if (js.toLowerCase().endsWith(want) && regularFile(js)) return js;
    }
  }
  return undefined;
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
  const shim = /\.(cmd|bat|ps1)$/i;
  const store = /[\\/]Microsoft[\\/]WindowsApps[\\/]/i;
  const all = onPathAll('codex');
  // 1. a real codex(.exe) outside the WindowsApps alias folder
  const exe = all.find((p) => !shim.test(p) && !store.test(p));
  if (exe) {
    const viaNode = process.platform === 'win32' ? npmShimToNode(exe, '@openai/codex/bin/codex.js', node) : undefined;
    return viaNode ?? direct(exe, 'PATH');
  }
  // 2. the npm/pnpm shim, run as node + codex.js (Node cannot spawn a .cmd without a shell)
  for (const p of all.filter((p) => shim.test(p))) {
    const viaNode = npmShimToNode(p, '@openai/codex/bin/codex.js', node);
    if (viaNode) return viaNode;
  }
  // 3. the Store package, then the WindowsApps execution alias as a last resort
  const bundled = storeCodex();
  if (bundled) return direct(bundled, 'Microsoft Store · OpenAI.Codex');
  const alias = all.find((p) => !shim.test(p));
  return alias ? direct(alias, 'PATH') : undefined;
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

/**
 * Folders that may hold the Deskcrew copy shipped with JL CON (vendor/deskcrew, filled at build time by
 * scripts/vendor-deskcrew.mjs). Relative to the running bundle (dist/*.mjs → ../vendor) and to the
 * source tree (src/adapters → ../../vendor), plus the installed app folder when Electron provides it.
 */
export function bundledDeskcrewDirs(here = moduleDir()): string[] {
  const dirs: string[] = [];
  if (here) {
    // dist/*.mjs (dev and installed app): <app>/dist → <app>/vendor. Never above the app folder.
    dirs.push(path.join(here, '..', 'vendor', 'deskcrew'));
    // running from source (tests): only when this file really is src/adapters/locate.ts
    if (/[\\/]src[\\/]adapters$/i.test(here)) dirs.push(path.join(here, '..', '..', 'vendor', 'deskcrew'));
  }
  const res = (process as { resourcesPath?: string }).resourcesPath;
  if (res) dirs.push(path.join(res, 'app', 'vendor', 'deskcrew'));
  return [...new Set(dirs.map((d) => path.resolve(d)))];
}
function moduleDir(): string | undefined {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return undefined; // CommonJS bundle: import.meta.url is not available
  }
}

/** SHA-256 of the deskcrew.exe (0.1.37, x64) that JL CON ships. Must match scripts/vendor-deskcrew.mjs. */
export const DESKCREW_EXE_SHA256 = '628b1445c4ed995454f3690cae1839d29b977f86a7853a94a22db5c8bc054850';
const hashCache = new Map<string, { size: number; mtimeMs: number; ok: boolean }>();
function isPinnedDeskcrew(file: string, pinned: string): boolean {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return false;
    const key = `${pinned}\0${file}`;
    const hit = hashCache.get(key);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.ok;
    const ok = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === pinned;
    hashCache.set(key, { size: st.size, mtimeMs: st.mtimeMs, ok });
    return ok;
  } catch {
    return false;
  }
}
/**
 * The included Deskcrew, only if it is the exact file JL CON ships (SHA-256 checked, cached by size+mtime).
 * A different or planted deskcrew.exe in these folders is ignored instead of being run as "included".
 */
export function findBundledDeskcrew(dirs: string[] = bundledDeskcrewDirs(), pinned = DESKCREW_EXE_SHA256): string | undefined {
  const exe = process.platform === 'win32' ? 'deskcrew.exe' : 'deskcrew';
  return dirs.map((d) => path.join(d, exe)).find((p) => isPinnedDeskcrew(p, pinned));
}

export function locateDeskcrew(): Resolved | undefined {
  if (process.env.JLCON_DESKCREW_PATH) return direct(process.env.JLCON_DESKCREW_PATH, 'JLCON_DESKCREW_PATH');
  // The copy installed with JL CON comes first: the adapter was checked against exactly that version.
  const bundled = findBundledDeskcrew();
  if (bundled) return direct(bundled, 'incluído na JL CON');
  const p = onPath('deskcrew');
  return p && !/\.(cmd|bat|ps1)$/i.test(p) ? direct(p, 'PATH') : undefined;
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
