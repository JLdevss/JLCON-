// This process is disposable. Directory traversal never blocks the mission scheduler.
import { scanFolders, scanFull, defaultScanRoots } from './discover.js';
if (process.send) process.once('message', (msg: {scope: string; folders: string[]}) => {
  try {
    const result = msg.scope === 'full' ? scanFull({ maxDepth: 13, maxDirs: 280000, maxMs: 90000 })
      : msg.scope === 'folders' ? scanFolders(msg.folders, { maxDepth: 12 })
      : scanFolders(defaultScanRoots(), { maxDirs: 32000, maxMs: 12000, maxDepth: 15 });
    process.send!({ result: { ...result, scope: msg.scope, checkedAt: new Date().toISOString() } }, () => process.disconnect?.());
  } catch {
    process.send!({ error: 'Não foi possível concluir a busca.' }, () => process.disconnect?.());
  }
});

