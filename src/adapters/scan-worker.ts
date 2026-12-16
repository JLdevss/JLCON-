import { sendIpc } from '../core/ipc.js';
// The parent disconnects after consuming the result. Exiting at the write callback
// can drop the final message when the Windows event loop is busy.
const finish = (sent: boolean) => { if (!sent && process.connected) process.disconnect?.(); };
// This process is disposable. Directory traversal never blocks the mission scheduler.
import { scanFolders, scanFull, defaultScanRoots } from './discover.js';
if (process.send) process.once('message', (msg: {scope: string; folders: string[]}) => {
  process.channel?.ref();
  try {
    const result = msg.scope === 'full' ? scanFull({ maxDepth: 13, maxDirs: 280000, maxMs: 90000 })
      : msg.scope === 'folders' ? scanFolders(msg.folders, { maxDepth: 12 })
      : scanFolders(defaultScanRoots(), { maxDirs: 32000, maxMs: 12000, maxDepth: 15 });
    sendIpc(process, { result: { ...result, scope: msg.scope, checkedAt: new Date().toISOString() } }, finish);
  } catch {
    sendIpc(process, { error: 'Não foi possível concluir a busca.' }, finish);
  }
});

