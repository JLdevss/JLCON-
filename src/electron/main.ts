// Electron main: owns the window and the owner token. Agent sessions run in a separate
// daemon process (forked here), so the UI never executes tasks itself.
import { app, BrowserWindow, ipcMain } from 'electron';
import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';

let daemon: ChildProcess | undefined;
let conn: { url: string; token: string } | undefined;
// `npm run tour`: automated UI tour on a throwaway JL CON home (never the owner's real data).
const tourDir = process.env.JLCON_TOUR ?? (process.argv.includes('--tour') ? path.resolve('docs/proofs/sede-3d') : undefined);
if (tourDir && !process.env.JLCON_HOME) process.env.JLCON_HOME = require('node:fs').mkdtempSync(path.join(require('node:os').tmpdir(), 'jlcon-tour-'));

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
    width: tourDir ? 1600 : 1440,
    height: tourDir ? 960 : 920,
    ...(tourDir ? { x: 40, y: 20, alwaysOnTop: true } : {}),
    backgroundColor: '#0e1014',
    title: 'JL CON',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  await win.loadFile(path.join(__dirname, 'index.html'));
  if (tourDir) {
    const { runTour } = await import('./tour.js');
    await runTour(win, rpc, tourDir).catch((e) => console.error('[tour] erro', e));
    win.close();
    return;
  }

  // Dev-only verification hook: JLCON_SHOTS="dir" captures the window every JLCON_SHOT_MS (default 3000)
  // JLCON_SHOT_COUNT times; JLCON_DEMO_PROVIDER creates + starts the sample mission first.
  if (process.env.JLCON_SHOTS) {
    const fs = await import('node:fs');
    const dir = process.env.JLCON_SHOTS;
    fs.mkdirSync(dir, { recursive: true });
    if (process.env.JLCON_DEMO_MESSAGE) {
      // one natural-language message to the Gerente Geral, exactly what the chat box sends
      await rpc('managerSend', { text: process.env.JLCON_DEMO_MESSAGE, executor: process.env.JLCON_DEMO_PROVIDER ?? 'simulated', planner: process.env.JLCON_DEMO_PLANNER ?? 'auto' });
    } else if (process.env.JLCON_DEMO_PROVIDER) {
      const r = (await rpc('createSampleMission', { provider: process.env.JLCON_DEMO_PROVIDER })) as { mission: { id: string } };
      await rpc('startMission', { id: r.mission.id });
    }
    const n = Number(process.env.JLCON_SHOT_COUNT ?? 3);
    for (let i = 0; i < n; i++) {
      await new Promise((r) => setTimeout(r, Number(process.env.JLCON_SHOT_MS ?? 3000)));
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(dir, `shot-${i}.png`), img.toPNG());
    }
    if (process.env.JLCON_SHOT_CLICK) {
      // click the first agent in the office, exactly like a user would, and capture the profile panel
      await win.webContents.executeJavaScript(`document.querySelector('#office .person:not([data-agent="manager"])').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
      await new Promise((r) => setTimeout(r, 1200));
      fs.writeFileSync(path.join(dir, 'shot-click.png'), (await win.webContents.capturePage()).toPNG());
    }
    win.close();
  }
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
