import { spawn, execFile } from 'node:child_process';
import readline from 'node:readline';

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
      env: { ...process.env, ...spec.env } as NodeJS.ProcessEnv,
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

    child.on('error', reject);
    child.on('close', (code) => {
      signal.removeEventListener('abort', abort);
      resolve({ exitCode: code, pid: child.pid });
    });
    if (spec.stdin !== undefined) child.stdin!.end(spec.stdin);
    else child.stdin!.end();
  });
}

export function execText(command: string, args: string[], timeoutMs = 20000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) }),
    );
  });
}
