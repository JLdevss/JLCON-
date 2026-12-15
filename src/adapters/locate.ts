import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/** Resolved invocation for a known binary: command + fixed leading args (e.g. node + script). */
export interface Resolved {
  command: string;
  prefixArgs: string[];
  path: string;
  via: string;
}

export function onPath(name: string): string | undefined {
  // On Windows only real executable extensions count: an extensionless file next to an npm shim is a
  // POSIX shell script that cannot run here. .exe is preferred over .cmd.
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const ext of exts) {
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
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
function npmShimToNode(shim: string, pkgBin: string): Resolved | undefined {
  const js = path.join(path.dirname(shim), 'node_modules', ...pkgBin.split('/'));
  if (fs.existsSync(js)) return { command: process.env.JLCON_NODE || 'node', prefixArgs: [js], path: js, via: 'npm package' };
  return undefined;
}

function direct(p: string, via: string): Resolved {
  if (/\.(cmd|bat)$/i.test(p)) throw new Error(`refusing to run batch shim without a shell: ${p}`);
  return { command: p, prefixArgs: [], path: p, via };
}

export function locateCodex(): Resolved | undefined {
  if (process.env.JLCON_CODEX_PATH) return direct(process.env.JLCON_CODEX_PATH, 'JLCON_CODEX_PATH');
  const p = onPath('codex');
  if (!p) return undefined;
  if (/\.(cmd|bat|ps1)$/i.test(p) || process.platform === 'win32') {
    const viaNode = npmShimToNode(p.replace(/\.(cmd|ps1|bat)$/i, '') + '.cmd', '@openai/codex/bin/codex.js');
    if (viaNode) return viaNode;
  }
  return /\.(cmd|bat|ps1)$/i.test(p) ? undefined : direct(p, 'PATH');
}

/** Newest Claude Code binary bundled by the Claude desktop app (Windows), if any. */
function desktopBundledClaude(): string | undefined {
  const base = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Claude-Data');
  if (!fs.existsSync(base)) return undefined;
  const found: { p: string; m: number }[] = [];
  for (const acct of fs.readdirSync(base)) {
    const cc = path.join(base, acct, 'claude-code');
    if (!fs.existsSync(cc)) continue;
    for (const ver of fs.readdirSync(cc)) {
      const vdir = path.join(cc, ver);
      if (!fs.statSync(vdir).isDirectory()) continue;
      for (const h of fs.readdirSync(vdir)) {
        const exe = path.join(vdir, h, 'claude.exe');
        if (fs.existsSync(exe)) found.push({ p: exe, m: fs.statSync(exe).mtimeMs });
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
