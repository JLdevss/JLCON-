// Electron main: owns the window and the owner token. Agent sessions run in a separate
// daemon process (forked here), so the UI never executes tasks itself.
import { app, BrowserWindow, ipcMain } from 'electron';
import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';

let daemon: ChildProcess | undefined;
let conn: { url: string; token: string } | undefined;

function startDaemon(): Promise<{ url: string; token: string }> {
  return new Promise((resolve, reject) => {
    daemon = fork(path.join(__dirname, 'daemon.mjs'), [], {
      execPath: process.execPath,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    daemon.once('message', (m: { type: string; url: string; ownerToken: string }) => {
      if (m.type === 'ready') resolve({ url: m.url, token: m.ownerToken });
    });
    daemon.once('exit', (code) => reject(new Error(`daemon saiu com código ${code}`)));
  });
}

async function rpc(method: string, params: unknown) {
  if (!conn) throw new Error('daemon não iniciado');
  const r = await fetch(conn.url + '/api/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${conn.token}`, 'x-jlcon-client': 'ui' },
    body: JSON.stringify({ method, params }),
  });
  const j = (await r.json()) as { result?: unknown; error?: string };
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j.result;
}

app.whenReady().then(async () => {
  conn = await startDaemon();
  ipcMain.handle('rpc', (_e, method: string, params: unknown) => rpc(method, params));
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    backgroundColor: '#0e1014',
    title: 'JL CON',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  await win.loadFile(path.join(__dirname, 'index.html'));
});

app.on('window-all-closed', () => {
  // Disconnecting the IPC channel makes the daemon abort running sessions (killing their
  // process trees) and exit; kill() is only the fallback.
  daemon?.disconnect();
  setTimeout(() => {
    daemon?.kill();
    app.quit();
  }, 1500);
});
