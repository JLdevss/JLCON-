import { sendIpc } from '../core/ipc.js';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { childEnvironment } from './process.js';
import type { ScanResult } from './discover.js';

export type Scope = 'auto' | 'full' | 'folders';
export type Inventory = ScanResult & { scope: Scope; checkedAt: string };
export function findTools(scope: Scope = 'auto', folders: string[] = []): Promise<Inventory> {
  return new Promise((resolve, reject) => {
    const script = fileURLToPath(new URL('./scan-worker.mjs', import.meta.url));
    const child = fork(script, [], {
      windowsHide: true, env: childEnvironment({ ELECTRON_RUN_AS_NODE: '1' }),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
    });
    const timeout = setTimeout(() => { child.kill(); reject(Error('A busca excedeu o tempo limite. Escolha uma pasta menor.')); }, scope === 'full' ? 105000 : 60000);
    child.once('error', (e) => {clearTimeout(timeout);reject(e);});
    child.once('close', (code) => {clearTimeout(timeout);reject(Error('A busca local foi interrompida (código ' + String(code ?? '-') + ').'));});
    child.once('message', (m: { result?: Inventory; error?: string }) => {
      clearTimeout(timeout);
      if (child.connected) child.disconnect();
      if (m.result) resolve(m.result);
      else reject(Error(m.error || 'Busca local indisponível.'));
    });
    sendIpc(child, {scope, folders}, (sent) => {
      if (sent) return;
      clearTimeout(timeout);
      child.kill();
      reject(Error('Não foi possível iniciar a busca local.'));
    });
  });
}

