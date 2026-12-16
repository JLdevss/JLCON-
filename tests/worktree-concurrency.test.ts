import { expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { addWorktree, createDisposableRepo, headOf } from '../src/git/workspace.js';

it('registra cópias simultâneas no mesmo repositório e mantém a fila após um erro', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-worktree-'));
  try {
    const repo = path.join(dir, 'projeto');
    await createDisposableRepo(repo, { 'README.md': 'teste' });
    const head = await headOf(repo);
    const dirs = Array.from({ length: 12 }, (_, n) => path.join(dir, 'agente ' + n));
    const results = await Promise.allSettled(dirs.map((d, n) =>
      addWorktree(repo, d, n === 4 ? 'main' : 'jlcon/agent-' + n)));
    expect(results.map((r,i) => r.status === 'rejected' ? i : -1).filter(i => i !== -1)).toEqual([4]);
    for (const [i, d] of dirs.entries()) if (i !== 4) expect(await headOf(d)).toEqual(head);
  } finally { fs.rmSync(dir, { recursive:true, force:true, maxRetries:4 }); }
}, 30000);

