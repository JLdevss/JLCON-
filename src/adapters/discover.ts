// Read-only inventory. Identifying a filename is not proof of identity, login or compatibility.
// Never read file contents, execute candidates or make an installation active during discovery.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { desktopBundledClaude, fixedWindowsDrives, knownDirs, registryPathDirs, storeCodex } from './locate.js';

export interface ToolTarget {
  provider: 'codex-cli' | 'claude-code' | 'gemini-cli' | 'grok-build' | 'hermes';
  label: string;
  env: string;
  exe: string[];
  js: string[]; // exact entry relative to node_modules
}
export const TARGETS: ToolTarget[] = [
  { provider: 'codex-cli', label: 'Codex CLI', env: 'JLCON_CODEX_PATH', exe: ['codex'], js: ['@openai/codex/bin/codex.js'] },
  { provider: 'claude-code', label: 'Claude Code', env: 'JLCON_CLAUDE_PATH', exe: ['claude'], js: ['@anthropic-ai/claude-code/cli.js'] },
  { provider: 'gemini-cli', label: 'Gemini CLI', env: 'JLCON_GEMINI_PATH', exe: ['gemini'], js: ['@google/gemini-cli/bundle/gemini.js', '@google/gemini-cli/dist/index.js'] },
  { provider: 'grok-build', label: 'Grok Build', env: 'JLCON_GROK_PATH', exe: ['grok', 'grok-build'], js: [] },
  { provider: 'hermes', label: 'Hermes Agent', env: 'JLCON_HERMES_PATH', exe: ['hermes'], js: [] },
];

// This catalog is deliberately outside the set of adapters and has no path override.
type InventoryTarget = { provider: string; label: string; exe: string[]; js: string[] };
export const EXTRA_TARGETS: InventoryTarget[] = [
  { provider: 'copilot', label: 'GitHub Copilot CLI', exe: ['copilot', 'github-copilot-cli'], js: ['@github/copilot/index.js', '@github/copilot/npm-loader.js'] },
  { provider: 'aider', label: 'Aider', exe: ['aider'], js: [] },
  { provider: 'cursor-agent', label: 'Cursor Agent', exe: ['cursor-agent'], js: [] },
  { provider: 'opencode', label: 'OpenCode', exe: ['opencode'], js: ['opencode-ai/bin/opencode'] },
  { provider: 'qwen-code', label: 'Qwen Code', exe: ['qwen'], js: ['@qwen-code/qwen-code/dist/index.js', '@qwen-code/qwen-code/cli.js'] },
  { provider: 'goose', label: 'Goose', exe: ['goose'], js: [] },
  { provider: 'kiro-cli', label: 'Kiro CLI', exe: ['kiro-cli'], js: [] },
  { provider: 'ollama', label: 'Ollama', exe: ['ollama'], js: [] },
  { provider: 'lm-studio', label: 'LM Studio CLI', exe: ['lms'], js: [] },
  { provider: 'mistral-vibe', label: 'Mistral Vibe', exe: ['vibe'], js: [] },
  { provider: 'droid', label: 'Factory Droid', exe: ['droid'], js: [] },
  { provider: 'amp', label: 'Amp', exe: ['amp'], js: [] },
  { provider: 'cline', label: 'Cline CLI', exe: ['cline'], js: [] },
];
const catalog = [...TARGETS, ...EXTRA_TARGETS];
const win = process.platform === 'win32';
const key = (p: string) => win ? p.toLowerCase() : p;
const binName = (s: string) => win ? s + '.exe' : s;
const npmSuffix = (p: string) => path.sep + path.join('node_modules', p);

export interface Found {
  provider: string;
  label: string;
  path: string;
  kind: 'executable' | 'npm' | 'shim' | 'alias';
  detectionOnly: boolean;
  usable: boolean; // eligible for owner confirmation, not a compatibility claim
}
export interface ScanResult {
  found: Found[];
  scannedDirs: number;
  skippedDirs: number;
  truncated: boolean;
  ms: number;
}

const PRIVATE = new Set([
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.pki', '.password-store', '.git-credentials', '.secrets',
  'credentials', 'secrets', 'private keys', 'keychains', 'keyrings', 'crypto', 'protect', 'vault', '1password', 'bitwarden',
  'user data', 'browsermetrics', 'bravesoftware', 'chrome', 'chromium', 'mozilla', 'firefox', 'edge', 'vivaldi', 'opera software',
  'safari', 'profiles', 'cookies', 'indexeddb', 'local storage', 'session storage', 'webstorage', 'webview2', 'tor browser',
  'scratch-workspaces', 'conversations', 'sessions', 'attachments', '.jlcon',
]);
const SKIP = new Set([
  '.git', '.svn', '.hg', '$recycle.bin', 'system volume information', 'windows', 'winsxs', '.cache', 'cache', 'code cache',
  'gpucache', 'temp', 'tmp', 'logs', 'log', '__pycache__', 'site-packages', 'proc', 'sys', 'dev', 'run', 'mnt', 'media',
  'volumes', 'recovery', 'perflogs', 'config.msi', 'onedrive', 'icloud drive', 'dropbox', 'google drive', 'application support',
  'pictures', 'videos', 'music', 'saved games', 'contacts', '.trash', '.localhistory', 'history', 'crashdumps',
]);
const localPath = (p: string) => !!p && path.isAbsolute(p) && (!win || /^[a-z]:[\\/]/i.test(p)) && !/^[/\\]{2}/.test(p);
function components(p: string): string[] {
  return path.resolve(p).slice(path.parse(path.resolve(p)).root.length).split(path.sep).filter(Boolean);
}
function sensitive(p: string): boolean {
  return components(p).some((s) => PRIVATE.has(s.toLowerCase()) || /^profile \d+$/i.test(s));
}
// Guard every path component, including user-selected roots and npm scoped package directories.
function plainPath(p: string, file: boolean): boolean {
  if (!localPath(p) || sensitive(p) || p.split(/[\\/]/).includes('..')) return false;
  const parts = components(p);
  let current = path.parse(p).root;
  try {
    for (const [i, name] of parts.entries()) {
      current = path.join(current, name);
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink() || !(file && i === parts.length - 1 ? stat.isFile() : stat.isDirectory())) return false;
    }
    return !file || parts.length > 0;
  } catch { return false; }
}
function isGuiLauncher(provider: string, file: string): boolean {
  // The Electron GUI shares its filename with the CLI. Only its resources subfolder holds the CLI.
  if (!win) return false;
  return (provider === 'codex-cli' && /[\\/]OpenAI\.Codex_[^\\/]+[\\/]app[\\/]codex\.exe$/i.test(file)) ||
    (provider === 'claude-code' && /[\\/]Claude[\\/](?:app-[^\\/]+[\\/])?claude\.exe$/i.test(file));
}
export function isAllowedToolPath(provider: string, file: string): boolean {
  const target = TARGETS.find((t) => t.provider === provider);
  if (!target || typeof file !== 'string' || !localPath(file) || isGuiLauncher(provider, file)) return false;
  const p = key(path.normalize(file));
  const native = target.exe.some((n) => key(path.basename(p)) === binName(n));
  const npm = target.js.some((n) => p.endsWith(key(npmSuffix(n))));
  if ((!native && !npm) || !plainPath(file, true)) return false;
  try { if (!win && native) fs.accessSync(file, fs.constants.X_OK); } catch { return false; }
  return true;
}

function uniqueLocal(roots: (string | undefined)[]) {
  const unique = new Map<string, string>();
  for (const p of roots) if (p && localPath(p) && !sensitive(p)) unique.set(key(path.resolve(p)), path.resolve(p));
  return [...unique.values()];
}
function pathEntries(): string[] {
  return uniqueLocal([...(process.env.PATH ?? '').split(path.delimiter), ...registryPathDirs()].map((s) => s.replace(/^"|"$/g, '')))
    .filter((p) => path.parse(p).root !== p && key(p) !== key(os.homedir()));
}

/** Standard install locations, not project folders or user profiles. PATH entries are searched at top level only. */
export function defaultScanRoots(): string[] {
  const home = os.homedir();
  const env = process.env;
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const codex = storeCodex();
  const claude = win ? desktopBundledClaude() : undefined;
  const roots = uniqueLocal([
    codex && path.dirname(codex), claude && path.dirname(claude),
    ...TARGETS.map((t) => env[t.env] && path.dirname(env[t.env]!)),
    ...knownDirs(), ...pathEntries(),
    env.NPM_CONFIG_PREFIX, env.PNPM_HOME, env.NVM_HOME, env.NVM_SYMLINK,
    ...['.local/share/claude/versions', '.local/share/codex', '.local/share/pipx/venvs', '.local/share/uv/tools',
      '.local/share/cursor-agent/versions', '.hermes/hermes-agent/venv', '.hermes/venv', '.lmstudio/bin', '.codex/bin',
      '.claude/local', '.grok/bin', '.cursor/bin', '.nvm/versions/node', '.npm-global/lib/node_modules',
    ].map((d) => path.join(home, d)),
    ...(win ? [
      path.join(local, 'Microsoft', 'WinGet', 'Packages'), path.join(local, 'Microsoft', 'WindowsApps'),
      path.join(local, 'Programs', 'Python'), path.join(local, 'Programs', 'Ollama'), path.join(local, 'Programs', 'nodejs'),
      path.join(roaming, 'Python'), path.join(roaming, 'npm'), path.join(home, 'scoop', 'apps'),
      path.join(env.ProgramFiles || 'C:\\Program Files', 'nodejs'), path.join(env.ProgramData || 'C:\\ProgramData', 'chocolatey', 'bin'),
    ] : ['/opt/homebrew/lib/node_modules', '/usr/local/lib/node_modules', '/usr/lib/node_modules', '/opt/local/bin', '/Applications/Codex.app/Contents/Resources']),
  ]);
  return roots.filter((p) => p !== path.parse(p).root && key(p) !== key(home) && plainPath(p, false));
}

/** Optional broader search. Never enumerate network shares, removable media or browser/credential trees. */
export function fullScanRoots(): string[] {
  if (!win) return uniqueLocal([...defaultScanRoots(), os.homedir(), '/usr/local', '/opt', '/Applications']);
  const drives = fixedWindowsDrives();
  const fixed = drives.length ? drives : [path.parse(os.homedir()).root];
  return uniqueLocal([...defaultScanRoots(), ...fixed]).filter((d) => fixed.some((drive) => key(d).startsWith(key(drive))));
}

/**
 * Broad search with the likely install folders first: a drive-wide walk shares its time budget with
 * everything else, so the usual places are finished before the drives are walked.
 */
export function scanFull(opts: { maxDirs: number; maxMs: number; maxDepth: number }): ScanResult {
  const started = Date.now();
  const first = scanFolders(defaultScanRoots(), { maxDirs: Math.min(40_000, opts.maxDirs), maxMs: Math.min(20_000, opts.maxMs), maxDepth: opts.maxDepth });
  const rest = scanFolders(fullScanRoots(), { maxDirs: opts.maxDirs, maxMs: Math.max(0, opts.maxMs - (Date.now() - started)), maxDepth: opts.maxDepth });
  const found = new Map(first.found.map((f) => [key(f.path), f]));
  for (const f of rest.found) if (!found.has(key(f.path))) found.set(key(f.path), f);
  return { found: [...found.values()], scannedDirs: first.scannedDirs + rest.scannedDirs, skippedDirs: first.skippedDirs + rest.skippedDirs,
    truncated: first.truncated || rest.truncated, ms: Date.now() - started };
}

export function scanFolders(roots: string[], opts: { maxDirs?: number; maxMs?: number; maxDepth?: number } = {}): ScanResult {
  const maxDirs = opts.maxDirs ?? 60_000, maxMs = opts.maxMs ?? 45_000, maxDepth = opts.maxDepth ?? 8;
  const started = Date.now();
  const found = new Map<string, Found>();
  const names = new Map<string, InventoryTarget>();
  const binDirs = new Set(pathEntries().map(key));
  for (const t of catalog) for (const e of t.exe) {
    names.set(binName(e), t);
    if (win) for (const ext of ['.cmd', '.bat', '.ps1']) names.set(e + ext, t);
  }
  let scannedDirs = 0, skippedDirs = 0, truncated = false;
  const queue: [string, number][] = [];
  const seen = new Set<string>();
  const expired = () => Date.now() - started >= maxMs;
  const record = (t: InventoryTarget, p: string, kind: Found['kind']) => {
    if (isGuiLauncher(t.provider, p)) return;
    const detectionOnly = !('env' in t);
    const usable = !detectionOnly && kind !== 'shim' && kind !== 'alias' && isAllowedToolPath(t.provider, p);
    found.set(key(p), { provider: t.provider, label: t.label, path: p, kind, detectionOnly, usable });
  };
  const enqueue = (dir: string, depth: number) => {
    const k = key(dir);
    if (seen.has(k)) return;
    if (depth > maxDepth || queue.length >= maxDirs) { truncated = true; return; }
    seen.add(k);
    queue.push([dir, depth]);
  };
  const npmEntries = (dir: string) => {
    // Only exact known files. No recursive traversal of dependencies and no package.json reads.
    for (const t of catalog) for (const js of t.js) {
      if (expired()) { truncated = true; return; }
      const p = path.join(dir, js);
      if (plainPath(p, true)) record(t, p, 'npm');
    }
  };
  for (const dir of uniqueLocal(roots)) {
    if (expired()) { truncated = true; break; }
    if (!plainPath(dir, false)) { skippedDirs++; continue; }
    enqueue(dir, 0);
  }
  const home = os.homedir();
  for (let cursor = 0; cursor < queue.length; cursor++) {
    if (expired()) { truncated = true; break; }
    const [dir, depth] = queue[cursor];
    const parent = path.basename(dir).toLowerCase();
    const directOnly = binDirs.has(key(dir)) || parent === 'windowsapps' || parent === 'links';
    let handle: fs.Dir | undefined;
    try {
      // Do not follow an entry replaced by a symlink after it was queued.
      if (!fs.lstatSync(dir).isDirectory()) { skippedDirs++; continue; }
      scannedDirs++;
      if (parent === 'node_modules') { npmEntries(dir); continue; }
      handle = fs.opendirSync(dir);
      for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
        if (expired()) { truncated = true; break; }
        const lower = entry.name.toLowerCase();
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() && !entry.isSymbolicLink()) {
          if (PRIVATE.has(lower) || SKIP.has(lower) || /^profile \d+$|^onedrive - /i.test(lower)) continue;
          if ((parent === 'users' || (!win && dir === '/home')) && key(full) !== key(home)) continue;
          if (parent === 'node_modules') continue;
          if (lower === 'node_modules') { npmEntries(full); continue; }
          if (directOnly) continue;
          if ((parent === 'venv' || parent === '.venv') && !['scripts', 'bin'].includes(lower)) continue;
          if (parent === '.codex' && lower !== 'bin') continue;
          if (parent === '.claude' && lower !== 'local') continue;
          if (parent === '.hermes' && !['hermes-agent', 'venv'].includes(lower)) continue;
          if (lower === 'claude-data') continue; // only the dedicated claude-code path from desktopBundledClaude()
          enqueue(full, depth + 1);
          continue;
        }
        const target = names.get(key(entry.name));
        if (!target) continue;
        if (entry.isSymbolicLink() || !entry.isFile()) {
          if (win && (parent === 'windowsapps' || parent === 'links')) record(target, full, 'alias');
          continue;
        }
        if (win && parent === 'windowsapps') record(target, full, 'alias');
        else record(target, full, /\.(cmd|ps1|bat)$/i.test(lower) ? 'shim' : 'executable');
      }
    } catch { skippedDirs++; }
    finally { try { handle?.closeSync(); } catch { /* drive unavailable */ } }
  }
  return { found: [...found.values()], scannedDirs, skippedDirs, truncated, ms: Date.now() - started };
}

/** Call only with owner-approved paths. Recheck on each startup in case an installation changed. */
export function applyToolPaths(paths: Record<string, string> | undefined) {
  for (const t of TARGETS) {
    const p = paths?.[t.provider];
    if (p && isAllowedToolPath(t.provider, p)) process.env[t.env] = p;
  }
}
