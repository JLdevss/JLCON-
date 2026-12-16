import { spawn, execFile } from 'node:child_process';
import readline from 'node:readline';

// Inherit only operating-system paths, locale and runtime settings. An adapter
// must explicitly supply its own session credentials and MCP connection.
const BASE_ENV = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE',
  'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'USERNAME', 'USER', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'LANG', 'LC_ALL',
  'LC_CTYPE', 'TZ', 'TERM', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
  'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'GEMINI_CLI_HOME', 'ELECTRON_RUN_AS_NODE',
]);

export function childEnvironment(overrides: NodeJS.ProcessEnv = {}, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(source)) {
    if (BASE_ENV.has(k.toUpperCase()) && v !== undefined) env[k] = v;
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (process.platform === 'win32') {
      // Windows environment keys are case-insensitive, even though a JS object is not.
      for (const prev of Object.keys(env)) if (prev.toUpperCase() === k.toUpperCase()) delete env[prev];
    }
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

export interface SpawnSpec {
  command: string; // absolute path to a known binary — never a shell string
  args: string[];
  cwd: string;
  env?: Record<string, string | undefined>;
  stdin?: string;
}

/** Kill the whole process tree (Windows needs taskkill /T). */
export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
  }
}

/**
 * Spawn a known binary with separate arguments (shell:false) and stream JSONL from stdout.
 * Non-JSON lines are passed to onText.
 */
export function runJsonl(
  spec: SpawnSpec,
  signal: AbortSignal,
  onJson: (obj: Record<string, unknown>) => void,
  onText: (line: string, stream: 'stdout' | 'stderr') => void,
  onPid?: (pid: number) => void,
): Promise<{ exitCode: number | null; pid?: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: childEnvironment(spec.env),
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (child.pid) onPid?.(child.pid);
    const abort = () => child.pid && killTree(child.pid);
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });

    readline.createInterface({ input: child.stdout! }).on('line', (line) => {
      const t = line.trim();
      if (!t) return;
      if (t.startsWith('{')) {
        try {
          onJson(JSON.parse(t));
          return;
        } catch {
          /* fallthrough */
        }
      }
      onText(t, 'stdout');
    });
    readline.createInterface({ input: child.stderr! }).on('line', (line) => line.trim() && onText(line.trim(), 'stderr'));

    // A CLI that exits before reading its prompt makes stdin emit EPIPE; without a
    // listener that error would be unhandled and take the whole daemon down.
    child.stdin!.on('error', () => {});
    child.on('error', (err) => {
      signal.removeEventListener('abort', abort);
      reject(err);
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', abort);
      resolve({ exitCode: code, pid: child.pid });
    });
    if (spec.stdin !== undefined) child.stdin!.end(spec.stdin);
    else child.stdin!.end();
  });
}

export function execText(command: string, args: string[], timeoutMs = 20000, env?: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: childEnvironment(env) }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) }),
    );
  });
}
