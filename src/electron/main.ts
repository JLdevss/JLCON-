import { Worker } from 'node:worker_threads';
import { dictationShortcut } from './dictation.js';
import { sendIpc } from '../core/ipc.js';
// Electron main: owns the window and the owner token. Agent sessions run in a separate
// daemon process (forked here), so the UI never executes tasks itself.
import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron';
import { vault, VAULT_NAMES } from './vault.js';
import { callEngine } from './rpc-client.js';
import { execFile, fork, type ChildProcess } from 'node:child_process';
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
const capturing = Boolean(tourDir || process.env.JLCON_SHOTS);
if (capturing) {
  // Never share Chromium state or caches with the owner's running window.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-capture-profile-'));
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.commandLine.appendSwitch('disable-accelerated-video-encode');
}
if (capturing && !process.env.JLCON_HOME) process.env.JLCON_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-tour-'));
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
    child.on('error', (error) => {
      if (quitting || log.writableEnded) return;
      log.write('Falha no canal do motor: ' + error.message + '\n');
      if (!ready) reject(error);
    });
    child.stdout?.pipe(log, { end: false });
    child.stderr?.pipe(log, { end: false });
    child.once('close', () => log.end());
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
        sendIpc(child, { type: 'secret', id: m.id, value });
      } else if (m.type === 'secret-has') {
        // Answer only yes/no: checking for an entry never decrypts it.
        let value = false;
        try {
          value = !!(m.name && VAULT_NAMES.has(m.name) && vault.has(m.name));
        } catch {
          value = false;
        }
        sendIpc(child, { type: 'secret', id: m.id, value });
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
  if (quitting) throw new Error("A JL CON está fechando.");
  if (conn && daemon && daemon.exitCode === null) return conn;
  starting ??= startDaemon().finally(() => (starting = undefined));
  conn = await starting;
  return conn;
}

async function rpc(method: string, params: unknown) {
  try {
    return await callEngine({ connect: ensureDaemon, alive: () => !!daemon && daemon.exitCode === null }, method, params);
  } catch (e) {
    const msg = (e as Error).message;
    if (!msg.startsWith('O motor da JL CON não respondeu')) throw e;
    throw new Error(`${msg} Se continuar, feche e abra o app; detalhes em ${path.join(home, 'daemon.log')}.`);
  }
}

app.whenReady().then(async () => {
  if (!primary) return;
  if (app.isPackaged) delete process.env.JLCON_DESKCREW_PATH;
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
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    autoHideMenuBar: true,
    width: tourDir ? 1600 : 1440,
    height: tourDir ? 960 : 920,
    ...(capturing ? { show: false, paintWhenInitiallyHidden: true } : {}),
    backgroundColor: '#0e1014',
    title: 'JL CON',
    icon: path.join(__dirname, 'jl-mark.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, ...(capturing ? { backgroundThrottling: false, offscreen: true } : {}) },
  });
  win.removeMenu();
  mainWin = win;
  let voice: Worker | undefined;
  let busy = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const stopVoice = () => {clearTimeout(idle);void voice?.terminate();voice=undefined;};
  win.on('closed', stopVoice);
  ipcMain.handle('voice:local',async(event,line:unknown)=>{
    if (event.sender!==win.webContents || typeof line!=='string' || !line.length || line.length>250 || busy) return null;
    clearTimeout(idle);
    busy=true;
    const worker=voice??=new Worker(path.join(__dirname,'voice-worker.cjs'));
    try {
      return await new Promise<ArrayBuffer|null>(resolve=>{
        const finish=(result:ArrayBuffer|null)=>{
          clearTimeout(timer);worker.off('error',fail);worker.off('message',finish);
          if (!result) stopVoice();
          resolve(result);
        };
        const fail=()=>finish(null);
        const timer=setTimeout(fail,15000);
        worker.once('error',fail);
        worker.once('message',finish);
        worker.postMessage(line);
      });
    } finally { busy=false; idle=setTimeout(stopVoice,60000); }
  });
  ipcMain.handle('voice:dictate', async event => {
    if (process.platform !== 'win32' || event.sender !== win.webContents || !win.isFocused()) return false;
    if (!await win.webContents.executeJavaScript("document.activeElement?.id === 'ask-text'")) return false;
    return new Promise<boolean>(resolve => {
      const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
      execFile(powershell,['-NoProfile','-NonInteractive','-Command',dictationShortcut(win.getNativeWindowHandle().readUInt32LE())],
        {windowsHide:true,timeout:10000},error=>resolve(!error));
    });
  });
  if (capturing) win.webContents.setFrameRate(30);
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
      const img = await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
      fs.writeFileSync(path.join(dir, `shot-${i}.png`), img.toPNG());
    }
    if (process.env.JLCON_SHOT_CLICK) {
      // click the first agent in the office, exactly like a user would, and capture the profile panel
      await win.webContents.executeJavaScript(`document.querySelector('#office .person:not([data-agent="manager"])').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
      await new Promise((r) => setTimeout(r, 1200));
      fs.writeFileSync(path.join(dir, 'shot-click.png'), (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
    }
    win.close();
  }
});

app.on('window-all-closed', () => {
  // Exit only after the last window is gone and the engine has released the data folder.
  // A stuck helper must not keep a windowless single-instance lock on Windows.
  quitting = true;
  mainWin = undefined;
  const child = daemon;
  if (!child || child.exitCode !== null) return app.exit(0);
  const deadline = setTimeout(() => {
    child.kill();
    app.exit(0);
  }, 5000);
  child.once('close', () => {
    clearTimeout(deadline);
    app.exit(0);
  });
  if (child.connected) child.disconnect();
});
