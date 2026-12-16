// This process is disposable. Directory traversal never blocks the mission scheduler.
import { scanFolders, defaultScanRoots, fullScanRoots } from './discover.js';
if (process.send) process.once('message', (msg: {scope: string; folders: string[]}) => {
  try {
    const roots = msg.scope === 'full' ? fullScanRoots() : msg.scope === 'folders' ? msg.folders : defaultScanRoots();
    const opts = msg.scope === 'full' ? { maxDepth: 13, maxDirs: 280000, maxMs: 90000 }
      : msg.scope === 'folders' ? { maxDepth: 12 } : { maxDirs: 32000, maxMs: 12000, maxDepth: 15 };
    const result = scanFolders(roots, opts);
    process.send!({ result: { ...result, scope: msg.scope, checkedAt: new Date().toISOString() } }, () => process.disconnect?.());
  } catch {
    process.send!({ error: 'Não foi possível concluir a busca.' }, () => process.disconnect?.());
  }
});

