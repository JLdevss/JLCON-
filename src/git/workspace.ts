import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { FileStat } from '../core/types.js';
import { childEnvironment } from '../adapters/process.js';
import { workspaceFile } from './workspace-path.js';

// Disposable repositories should never run account-level Git hooks or inherit
// a GIT_DIR, authentication helper or index from the invoking application.
const gitEnvironment = () => childEnvironment({
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
});

/** Run git with separate args (no shell). */
export function git(cwd: string, args: string[], allowFail = false): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, env: gitEnvironment(), maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') reject(new Error('Git não encontrado. A JL CON usa o Git para isolar o trabalho de cada agente: instale o Git (https://git-scm.com) e reabra a JL CON.'));
      else if (err && !allowFail) reject(new Error(`git ${args.join(' ')} failed: ${stderr || err.message}`));
      else resolve(stdout);
    });
  });
}

const IDENT = ['-c', 'user.name=JL CON', '-c', 'user.email=jlcon@localhost', '-c', 'commit.gpgsign=false'];

/** Create a disposable repo seeded with files. Never points at the user's original project. */
export async function createDisposableRepo(dir: string, seed: Record<string, string>): Promise<void> {
  const entries = Object.entries(seed);
  // Reject invalid seeds before creating any files or Git metadata.
  for (const [rel, content] of entries) {
    workspaceFile(dir, rel);
    if (typeof content !== 'string') throw Object.assign(new Error('Conteúdo inicial inválido.'), { status: 400 });
  }
  fs.mkdirSync(dir, { recursive: true });
  await git(dir, ['init', '-q', '-b', 'main']);
  for (const [rel, content] of entries) {
    const p = workspaceFile(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  await git(dir, ['add', '-A']);
  await git(dir, [...IDENT, 'commit', '-q', '-m', 'JL CON: seed disposable mission repo']);
}

export async function headOf(dir: string): Promise<string> {
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

// Git enumerates sibling worktrees while creating a new one. On Windows the
// sibling's "commondir" may not exist yet. Serialize registration per repository
// only. Once a worktree is ready the agent runs independently of the queue.
const registering = new Map<string, Promise<void>>();
export async function addWorktree(repo: string, worktreeDir: string, branch: string): Promise<void> {
  const absolute = fs.realpathSync(repo);
  const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  const previous = registering.get(key) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(async () => {
    if (fs.existsSync(worktreeDir)) return;
    await git(repo, ['worktree', 'add', '-q', '-b', branch, worktreeDir, 'main']);
  });
  registering.set(key, current);
  try { await current; }
  finally { if (registering.get(key) === current) registering.delete(key); }
}

export function parseNumstat(out: string): FileStat[] {
  return out
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [a, r, ...p] = line.split('\t');
      return { path: p.join('\t'), added: a === '-' ? 0 : Number(a), removed: r === '-' ? 0 : Number(r) };
    });
}

/** Diff of the worktree vs main, including untracked files (intent-to-add). */
export async function worktreeDiff(worktree: string): Promise<{ files: FileStat[]; patch: string }> {
  await git(worktree, ['add', '-A', '-N'], true);
  const numstat = await git(worktree, ['diff', '--numstat', 'main'], true);
  const patch = await git(worktree, ['diff', 'main'], true);
  return { files: parseNumstat(numstat), patch };
}

/** Commit everything the agent produced on its own branch (inside the disposable repo). */
export async function commitWorktree(worktree: string, message: string): Promise<string | undefined> {
  await git(worktree, ['add', '-A']);
  const status = await git(worktree, ['status', '--porcelain']);
  if (!status.trim()) return undefined;
  await git(worktree, [...IDENT, 'commit', '-q', '-m', message]);
  return (await git(worktree, ['rev-parse', 'HEAD'])).trim();
}

export async function branchDiff(repo: string, branch: string, base?: string): Promise<{ files: FileStat[]; patch: string }> {
  const range = base ? `${base}..${branch}` : `main...${branch}`;
  const numstat = await git(repo, ['diff', '--numstat', range], true);
  const patch = await git(repo, ['diff', range], true);
  return { files: parseNumstat(numstat), patch };
}

/**
 * Predict conflicts between agent branches without touching any worktree:
 * merges each branch in order into a virtual tree with `git merge-tree --write-tree`.
 */
export async function predictConflicts(repo: string, branches: string[]): Promise<{ branch: string; conflicts: string[] }[]> {
  const out: { branch: string; conflicts: string[] }[] = [];
  let base = 'main';
  for (const b of branches) {
    const res = await new Promise<{ code: number; stdout: string }>((resolve) => {
      execFile('git', ['merge-tree', '--write-tree', '--name-only', '--no-messages', base, b], { cwd: repo, env: gitEnvironment(), windowsHide: true }, (err, stdout) =>
        resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout }),
      );
    });
    const lines = res.stdout.trim().split('\n');
    const tree = lines[0];
    const conflicts = res.code === 1 ? lines.slice(1).filter(Boolean) : [];
    out.push({ branch: b, conflicts });
    if (res.code === 0 && tree) {
      // chain: next branch is merged on top of this virtual result
      const commit = await git(repo, [...IDENT, 'commit-tree', tree, '-p', base, '-p', b, '-m', 'jlcon virtual merge']);
      base = commit.trim();
    }
  }
  return out;
}

/** Apply = merge an agent branch into main of the DISPOSABLE repo. Only on explicit user action. */
export async function applyBranch(repo: string, branch: string): Promise<void> {
  await git(repo, [...IDENT, 'merge', '--no-ff', '-q', '-m', `JL CON: apply ${branch}`, branch]);
}

/** Base a dependent task's worktree on its dependencies' results (merged in order). */
export async function mergeInto(worktree: string, branches: string[]): Promise<{ merged: string[]; conflict?: string }> {
  const merged: string[] = [];
  for (const b of branches) {
    try {
      await git(worktree, [...IDENT, 'merge', '--no-edit', '-q', b]);
      merged.push(b);
    } catch (e) {
      await git(worktree, ['merge', '--abort'], true);
      return { merged, conflict: `${b}: ${(e as Error).message.slice(0, 300)}` };
    }
  }
  return { merged };
}
