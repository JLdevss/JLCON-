// Electron main: owns the window and the owner token. Agent sessions run in a separate
// daemon process (forked here), so the UI never executes tasks itself.
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { vault, VAULT_NAMES } from './vault.js';
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let daemon: ChildProcess | undefined;
let conn: { url: string; token: string } | undefined;
let starting: Promise<{ url: string; token: string }> | undefined;
let quitting = false;
let restarts = 0;
let mainWin: BrowserWindow | undefined;
// `npm run tour`: automated UI tour on a throwaway JL CON home (never the owner's real data).
const tourDir = process.env.JLCON_TOUR ?? (process.argv.includes('--tour') ? path.resolve('docs/proofs/sede-3d') : undefined);
if (tourDir && !process.env.JLCON_HOME) process.env.JLCON_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-tour-'));
const home = process.env.JLCON_HOME ?? path.join(os.homedir(), '.jlcon');
// Tour and screenshot runs use the scripted test provider (no AI accounts on a throwaway home); normal use never does.
if (tourDir || process.env.JLCON_SHOTS) process.env.JLCON_ALLOW_SIMULATED = '1';

// One window per user: a second launch just brings the existing window forward (two engines on the same
// data would overwrite each other's state). Tours/screenshots use throwaway homes and skip the lock.
const primary = tourDir || process.env.JLCON_SHOTS ? true : app.requestSingleInstanceLock();
if (!primary) app.exit(0);
app.on('second-instance', () => {
  if (!mainWin) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
});

function startDaemon(): Promise<{ url: string; token: string }> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(home, { recursive: true });
    const log = fs.createWriteStream(path.join(home, 'daemon.log'), { flags: 'a' });
    log.write(`\n--- ${new Date().toISOString()} motor iniciando (app ${app.getVersion()}) ---\n`);
    const child = fork(path.join(__dirname, 'daemon.mjs'), [], {
      execPath: process.execPath,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    daemon = child;
    child.stdout?.pipe(log, { end: false });
    child.stderr?.pipe(log, { end: false });
    let ready = false;
    child.on('message', (m: { type: string; id?: string; name?: string; url?: string; ownerToken?: string; message?: string }) => {
      if (m.type === 'secret-get') {
        // The daemon may ask for an allow-listed vault entry when a session of the matching provider starts.
        let value: string | undefined;
        try {
          value = m.name && VAULT_NAMES.has(m.name) ? vault.get(m.name) : undefined;
        } catch {
          value = undefined;
        }
        child.send({ type: 'secret', id: m.id, value });
      } else if (m.type === 'secret-has') {
        // Answer only yes/no: the key stays decrypted in this process alone.
        let value = false;
        try {
          value = !!(m.name && VAULT_NAMES.has(m.name) && vault.get(m.name));
        } catch {
          value = false;
        }
        child.send({ type: 'secret', id: m.id, value });
      } else if (m.type === 'ready') {
        ready = true;
        resolve({ url: m.url!, token: m.ownerToken! });
      } else if (m.type === 'error') reject(new Error(m.message));
    });
    child.once('exit', (code, signal) => {
      log.write(`--- motor saiu: código ${code ?? '-'} sinal ${signal ?? '-'} ---\n`);
      if (daemon === child) {
        daemon = undefined;
        conn = undefined;
      }
      if (!ready) reject(new Error(`o motor da JL CON não iniciou (código ${code}); veja ${path.join(home, 'daemon.log')}`));
      // Unexpected stop after it was running: bring it back (a few times) so the window keeps working.
      else if (!quitting && restarts < 3) {
        restarts++;
        void ensureDaemon().catch(() => {});
      }
    });
  });
}

/** Connection to a live engine, starting (or restarting) it when needed. Concurrent callers share one start. */
async function ensureDaemon() {
  if (conn && daemon && daemon.exitCode === null) return conn;
  starting ??= startDaemon().finally(() => (starting = undefined));
  conn = await starting;
  return conn;
}

async function rpc(method: string, params: unknown) {
  const call = (c: { url: string; token: string }) =>
    fetch(c.url + '/api/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${c.token}`, 'x-jlcon-client': 'ui' },
      body: JSON.stringify({ method, params }),
    });
  let r: Response;
  try {
    r = await call(await ensureDaemon());
  } catch {
    // The engine went away between calls: restart once and retry, else explain instead of "fetch failed".
    try {
      conn = undefined;
      r = await call(await ensureDaemon());
    } catch (e) {
      throw new Error(`O motor da JL CON parou e não voltou (${(e as Error).message}). Feche e abra o app; detalhes em ${path.join(home, 'daemon.log')}.`);
    }
  }
  const j = (await r.json()) as { result?: unknown; error?: string };
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j.result;
}

app.whenReady().then(async () => {
  if (!primary) return;
  try {
    conn = await ensureDaemon();
  } catch (e) {
    dialog.showErrorBox('JL CON', (e as Error).message);
    quitting = true;
    app.quit();
    return;
  }
  ipcMain.handle('rpc', (_e, method: string, params: unknown) => rpc(method, params));
  ipcMain.handle('vault:set', (_e, name: string, value: string) => (vault.set(name, value), true));
  ipcMain.handle('vault:has', (_e, name: string) => vault.has(name));
  ipcMain.handle('vault:delete', (_e, name: string) => (vault.delete(name), true));
  ipcMain.handle('pick-folders', async () => {
    const r = await dialog.showOpenDialog({ title: 'Procurar CLIs de IA nestas pastas', properties: ['openDirectory', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  });
  const win = new BrowserWindow({
    width: tourDir ? 1600 : 1440,
    height: tourDir ? 960 : 920,
    ...(tourDir ? { x: 40, y: 20, alwaysOnTop: true } : {}),
    backgroundColor: '#0e1014',
    title: 'JL CON',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  mainWin = win;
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
  quitting = true;
  daemon?.disconnect();
  setTimeout(() => {
    daemon?.kill();
    app.quit();
  }, 1500);
});
