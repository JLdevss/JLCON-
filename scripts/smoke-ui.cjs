// Run after npm run build with Electron, e.g. electron scripts/smoke-ui.cjs.
// Only the paired, local web UI is loaded. The mission always uses deterministic fixtures.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

const dist = path.resolve(__dirname, '../dist');
const out = process.env.JLCON_SMOKE_DIR ? path.resolve(process.env.JLCON_SMOKE_DIR) : fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-smoke-results-'));
const run = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-smoke-ui-'));
const home = path.join(run, 'daemon');
const data = path.join(run, 'electron');
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(data, { recursive: true });
app.setPath('userData', data);
app.setPath('sessionData', data);
app.on('window-all-closed', () => {});
process.env.JLCON_HOME = home;
for (const key of ['JLCON_TOKEN', 'JLCON_TOKEN_FILE', 'JLCON_URL', 'JLCON_SCRIPTED_AGENT']) delete process.env[key];

const report = { at: new Date().toISOString(), platform: process.platform, electron: process.versions.electron,
  provider: 'simulated', mode: 'web local, sem IA', checks: [], viewports: [], screenshots: [] };
let win, d, exitCode = 1;
const check = (name, pass) => report.checks.push({ name, pass: Boolean(pass) });
const evaluate = (fn, ...args) => win.webContents.executeJavaScript('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
const click = (selector) => evaluate((s) => document.querySelector(s).click(), selector);
async function until(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  do {
    if (await fn()) return true;
    await wait(180);
  } while (Date.now() < end);
  return false;
}
// A hidden window can lose its compositor surface for a frame while resizing.
async function captureFrame() {
  for (let attempt = 0; ; attempt++) {
    try {
      return await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    } catch (error) {
      if (attempt >= 3 || error.message !== 'UnknownVizError') throw error;
      win.webContents.invalidate();
      await wait(250 * (attempt + 1));
    }
  }
}
async function capture(name) {
  win.webContents.invalidate();
  await captureFrame();
  await wait(360);
  const image = await captureFrame();
  if (image.isEmpty()) throw new Error('Captura vazia em ' + name);
  fs.writeFileSync(path.join(out, name + '.png'), image.toPNG());
  report.screenshots.push({ file: name + '.png', ...image.getSize() });
}

async function verifyTables(view, pane, selector) {
  await click('[data-side="' + pane + '"]');
  const initial = await evaluate((s) => {
    const regions = [...document.querySelectorAll(s)];
    regions[0]?.scrollIntoView({ block: 'center' });
    window.__smokeTable = document.querySelector('#floors .tables');
    return regions.map((el) => {
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      el.scrollLeft = max;
      return { key: el.dataset.scrollKey, client: el.clientWidth, width: el.scrollWidth, max,
        overflowX: getComputedStyle(el).overflowX, tabIndex: el.tabIndex, left: el.scrollLeft };
    });
  }, selector);
  // Wait for the real refresh cycle, not a synthetic rerender. The metrics table is rebuilt each poll.
  const refreshed = await until(() => evaluate(() => window.__smokeTable && !window.__smokeTable.isConnected), 6000);
  const read = () => evaluate((s) => [...document.querySelectorAll(s)].map((el) => {
    const last = el.querySelector('tr:last-child td:last-child');
    const box = el.getBoundingClientRect();
    return { key: el.dataset.scrollKey, left: el.scrollLeft, rightVisible: !!last && last.getBoundingClientRect().right <= box.right + 1,
      insideViewport: box.left >= -1 && box.right <= innerWidth + 1 };
  }), selector);
  const afterRefresh = await read();
  await click('[data-side="manager"]');
  await click('[data-side="' + pane + '"]');
  const afterSwitch = await read();
  const bodyOverflow = await evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  view[pane] = { initial, refreshed, afterRefresh, afterSwitch, bodyOverflow };
  const retained = (rows) => rows.length === initial.length && rows.every((r, i) => r.key === initial[i].key &&
    Math.abs(r.left - initial[i].max) <= 1 && r.rightVisible && r.insideViewport);
  check(view.size + ' ' + pane + ' regiões acessíveis', initial.length >= (pane === 'tasks' ? 1 : 2) &&
    initial.every((r) => r.client > 0 && r.overflowX === 'auto' && r.tabIndex === 0 && Math.abs(r.max - r.left) <= 1));
  check(view.size + ' ' + pane + ' última coluna e posição após atualização e troca de aba',
    refreshed && retained(afterRefresh) && retained(afterSwitch) && bodyOverflow <= 1);
  await evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), selector);
  await capture(view.size + '-' + pane);
}

async function verifyViewport(width, height) {
  win.setContentSize(width, height);
  await wait(200);
  const size = width + 'x' + height;
  let viewport = await evaluate(() => [innerWidth, innerHeight]);
  if (viewport[0] !== width || viewport[1] !== height) {
    win.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height }, viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: 1, viewSize: { width, height }, scale: 1 });
    await wait(200);
    viewport = await evaluate(() => [innerWidth, innerHeight]);
  }
  const view = { size, viewport };
  report.viewports.push(view);
  check(size + ' dimensões', viewport[0] === width && viewport[1] === height);
  await verifyTables(view, 'tables', '#side-tables .tables > div');
  await verifyTables(view, 'tasks', '#side-tasks .tasks');
  // Count actual invocations as well as open dialogs. Calling showModal twice on the
  // same dialog would otherwise look like one open element in the DOM.
  await evaluate(() => {
    const dlg = document.querySelector('#diff');
    const original = HTMLDialogElement.prototype.showModal;
    window.__smokeShows = 0;
    dlg.showModal = function () {
      window.__smokeShows++;
      return original.call(this);
    };
    const button = document.querySelector('#side-tasks [data-diff]');
    button.scrollIntoView({ block: 'center', inline: 'nearest' });
    button.click();
  });
  await until(() => evaluate(() => document.querySelector('#diff').open));
  await wait(1100);
  view.diff = await evaluate(() => ({
    shows: window.__smokeShows,
    open: document.querySelectorAll('dialog[open]').length,
    patch: !!document.querySelector('#diff-body [data-git-patch]')?.textContent.includes('diff --git'),
  }));
  check(size + ' um clique em Diff abre um único diálogo com alterações reais', view.diff.shows === 1 && view.diff.open === 1 && view.diff.patch);
  await capture(size + '-diff');
  await evaluate(() => {
    const dlg = document.querySelector('#diff');
    dlg.close();
    delete dlg.showModal;
  });
  if (viewport[0] === width && viewport[1] === height) win.webContents.disableDeviceEmulation();
}

async function main() {
  await app.whenReady();
  const { startDaemon } = await import('../dist/daemon.mjs');
  d = await startDaemon({ home, web: { dir: dist }, allowSimulated: true });
  win = new BrowserWindow({ show: false, width: 1366, height: 850, useContentSize: true,
    webPreferences: { partition: 'jlcon-test-' + randomUUID(), sandbox: true, nodeIntegration: false,
      contextIsolation: true, backgroundThrottling: false, webgl: process.env.JLCON_GLASS_TEST === '1', offscreen:true } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.session.setPermissionRequestHandler((_wc, _type, callback) => callback(false));
  const origin = new URL(d.url).origin;
  win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: new URL(details.url).origin !== origin && !details.url.startsWith('data:') });
  });
  await win.loadURL(d.pairUrl);
  const { mission, tasks } = await d.manager.handle({ role: 'owner', name: 'smoke-ui' }, {
    text: 'Criar um formulário de contato local com validação, testes, revisão e documentação.',
    planner: 'simulated', executor: 'simulated', maxParallel: 4,
  });
  const detected = await until(() => evaluate(() => {
    const status = document.querySelector('#auto-status')?.textContent;
    const scan = document.querySelector('#i-scan')?.textContent;
    return !!status && !/Buscando/i.test(status) && !!scan && !/Buscando/i.test(scan);
  }), 75000);
  report.integrations = await evaluate(() => ({
    status: document.querySelector('#auto-status')?.textContent,
    tools: [...document.querySelectorAll('#i-tools [data-provider]')].map((a) => a.dataset.provider),
    scan: document.querySelector('#i-scan')?.textContent,
    paths: [...document.querySelectorAll('#i-found .i-path code')].filter((c) => c.textContent.trim().length > 0).length,
    mode: document.querySelector('#hq canvas') ? '3D' : 'sem WebGL',
  }));
  check('Busca inicial concluída', detected && !/Rever integrações/i.test(report.integrations.status));
  check('Provedores no painel', ['codex-cli', 'claude-code', 'gemini-cli', 'grok-build', 'hermes'].every((id) => report.integrations.tools.includes(id)));
  check('Caminhos encontrados', report.integrations.paths > 0);
  if(process.env.JLCON_GLASS_TEST==='1'){
    const glass=await until(()=>evaluate(()=>document.documentElement.dataset.optics==='webgl' && !!document.querySelector('#hq canvas')),10000);
    check('WebGL2 em duas superfícies independentes',glass);
    const pixels = () => evaluate(() => {
      const c=document.querySelector('#optics'),gl=c.getContext('webgl2');
      if(!gl)return [];
      const p=new Uint8Array(4*120*58);
      gl.readPixels(15,c.height-64,120,58,gl.RGBA,gl.UNSIGNED_BYTE,p);
      return [p.reduce((a,b)=>a+b,0),gl.getError()];
    });
    const before=await pixels();
    await evaluate(()=>document.body.dispatchEvent(new PointerEvent('pointermove',{clientX:30,clientY:20,bubbles:true})));
    await wait(330);
    const after=await pixels();
    check('Reflexos acompanham o ponteiro',before[0]!==after[0]&&after[1]===0);
    await capture('sede');
    await evaluate(() => {
      const sel = document.querySelector('#ask-executor');
      sel.value='codex-cli'; sel.dispatchEvent(new Event('change'));
      document.querySelector('#tune').click();
    });
    check('Configurações de IA abertas',await until(()=>evaluate(()=>document.querySelector('#tuning').open)));
    await capture('modelo');
    check('Modelo e esforço aplicados à próxima missão',await evaluate(()=>{
      const m=document.querySelector('#tune-model');
      m.value='*'; m.dispatchEvent(new Event('change'));
      document.querySelector('#custom-model').value='modelo-teste';
      document.querySelector('#tune-effort').value='high';
      document.querySelector('#tune-form').requestSubmit();
      return document.querySelector('#tune').textContent.includes('modelo-teste · Alto');
    }));
    await evaluate(()=>{
      document.querySelector('#ask-text').value='travou denovo porque';
      document.querySelector('#ask').requestSubmit();
    });
    check('Pergunta de diagnóstico abre o relatório local',await evaluate(()=>!!document.querySelector('.workspace.with-report #report-pane:not([hidden]) #report-content h3')) && d.svc.state.missions.length===1);
    await click('#close-report');
    await click('#glass-mode');
    check('Modo opaco oculta o fundo',await evaluate(()=>getComputedStyle(document.querySelector('#optics')).display==='none'&&document.querySelector('#glass-mode').getAttribute('aria-pressed')==='false'));
    await capture('opaco');
    await click('#glass-mode');
    await click('[data-tab="events"]');
    await capture('eventos');
    await click('[data-tab="building"]');
  }
  await click('#auto-status');
  await capture('integracoes');
  await evaluate(() => document.querySelector('#i-found')?.scrollIntoView({ block: 'center' }));
  await capture('caminhos');
  await click('[data-tab="building"]');
  await evaluate(() => window.scrollTo(0, 0));
  await until(() => ['done', 'failed'].includes(mission.status), 90000);
  report.mission = { status: mission.status, id: mission.id, tasks: tasks.map((t) => ({ id: t.id, status: t.status, error: t.error, files: t.result?.files.length })) };
  check('Missão de formulário simulada concluída', mission.status === 'done' && tasks.length >= 5 &&
    tasks.every((t) => t.status === 'done') && d.svc.state.sessions.every((s) => s.simulated));
  if (!await until(() => evaluate(() => !!document.querySelector('#side-tasks [data-diff]') && !!document.querySelector('#floors .tables')))) {
    throw new Error('A missão não apareceu nas tabelas com entregas.');
  }
  await capture('gerente');
  const baseline = { missions:d.svc.state.missions.length, sessions:d.svc.state.sessions.length };
  const reportVisible = await evaluate(() => {
    const field=document.querySelector('#ask-text');
    field.value='Onde tá o relatório e os arquivos?';
    document.querySelector('#ask').requestSubmit();
    const dialog=document.querySelector('#report-pane');
    const ok=!dialog.hidden && !!dialog.querySelector('#download-zip') && !!dialog.querySelector('.result-row');
    return ok;
  });
  check('Consulta de relatório sem nova missão',reportVisible && baseline.missions===d.svc.state.missions.length && baseline.sessions===d.svc.state.sessions.length);
  const zipFile=path.join(run,'entregas.zip');
  const download = new Promise(resolve=>{
    const timeout=setTimeout(()=>resolve(false),12000);
    win.webContents.session.once('will-download',(_e,item)=>{
      if (!item.getURL().startsWith('blob:'+origin+'/')) { item.cancel(); return; }
      item.setSavePath(zipFile);
      item.once('done',(_event,state)=>{clearTimeout(timeout);resolve(state==='completed');});
    });
  });
  await capture('relatorio');
  await click('#download-zip');
  await click('#close-report');
  check('Download ZIP pelo painel',await download && fs.existsSync(zipFile) && fs.readFileSync(zipFile).subarray(0,2).toString()==='PK');
  await verifyViewport(1366, 850);
  await verifyViewport(950, 740);
  check('Rolagem exercitada com conteúdo excedente', ['tasks', 'tables'].every((panel) =>
    report.viewports.some((v) => v[panel].initial.some((row) => row.max > 1))));
  check('Janela oculta', !win.isVisible());
  exitCode = report.checks.every((entry) => entry.pass) ? 0 : 1;
}

main().catch(async (err) => {
  report.error = String(err.message || err).replace(/code=[^&\s]+/g, 'code=[omitido]');
  if (win && !win.isDestroyed()) await capture('falha').catch(() => {});
}).finally(async () => {
  try {
    if (win && !win.isDestroyed()) win.destroy();
    if (d) {
      for (const m of d.svc.state.missions) if (m.status === 'running') d.svc.cancelMission({ role: 'owner', name: 'smoke-ui' }, m.id);
      await d.close();
    }
  } catch { exitCode = 1; report.shutdownError = true; }
  report.pass = exitCode === 0;
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ output: out, pass: report.pass, error: report.error, failed: report.checks.filter((c) => !c.pass) }));
  try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }); } catch { /* Windows can retain Git handles. */ }
  app.exit(exitCode);
});
