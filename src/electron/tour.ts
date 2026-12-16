// Automated UI tour (dev only, JLCON_TOUR=<dir>). Drives the real window with OS-level input events
// (keys and mouse clicks on the canvas, typing in the chat box) and checks what the UI reports after each step:
// overview → zoom into a floor → click an agent → mission to the manager → tasks distributed → state changes → overview.
import type { BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { ROLES } from '../core/manager.js';

type Rpc = (method: string, params: unknown) => Promise<unknown>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runTour(win: BrowserWindow, rpc: Rpc, dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const wc = win.webContents;
  const js = <T>(code: string) => wc.executeJavaScript(code) as Promise<T>;
  const shot = async (name: string) => {
    console.log('[tour] shot', name);
    fs.writeFileSync(path.join(dir, name), (await wc.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
  };
  const steps: { step: string; ok: boolean; detail: unknown }[] = [];
  const check = (step: string, ok: boolean, detail: unknown) => steps.push({ step, ok, detail });
  const key = async (k: string) => {
    await js('document.activeElement && document.activeElement.blur && document.activeElement.blur()');
    wc.sendInputEvent({ type: 'keyDown', keyCode: k });
    wc.sendInputEvent({ type: 'keyUp', keyCode: k });
  };
  const click = async (x: number, y: number) => {
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    await sleep(60);
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    await sleep(50);
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  };
  const clickSel = async (sel: string) => {
    const r = await js<{ x: number; y: number } | null>(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
    if (!r) throw new Error(`não achei ${sel}`);
    await click(r.x, r.y);
  };
  const view = () => js<{ mode: string; floor?: string; id?: string }>('window.__jl.view()');
  const agents = () => js<{ id: string; name: string; state: string; floor: string; simulated: boolean }[]>('window.__jl.agents()');
  const settle = async () => {
    await sleep(250);
    for (let i = 0; i < 40 && (await js<boolean>('window.__jl.flying()')); i++) await sleep(100);
    await sleep(350);
  };

  // The team the owner already hired: one agent per role, on the clearly labelled test script (no AI account here).
  const hire = ['implementacao', 'testes', 'revisao', 'documentacao'] as const;
  for (const k of hire) {
    const r = ROLES[k];
    await rpc('createAgent', { name: r.defaultName, role: r.label, description: `${r.label} da sede`, provider: 'simulated', tools: r.tools, color: r.color, look: r.look, floor: 'Sede' });
  }
  await sleep(2500);

  // 1) overview
  await settle();
  const team = await agents();
  check('visão geral com gerente e 4 agentes', (await view()).mode === 'overview' && team.length === 4, { view: await view(), team: team.map((a) => `${a.name}@${a.floor}`) });
  await shot('01-visao-geral.png');

  // clip: overview → Térreo (key T: nobody has work yet, so everyone is there) → click on Ana → camera lands at her desk
  check('sem projeto: prédio só com Térreo e Direção, todos no Térreo', team.every((a) => a.floor === 'terreo'), await js('window.__jl.floors()'));
  const clip = js<string>('window.__jl.record(6500)');
  await sleep(500);
  await key('t');
  await settle();
  const v2 = await view();
  check('zoom no Térreo (tecla T)', v2.mode === 'floor' && v2.floor === 'terreo', v2);
  await shot('02-terreo.png');
  const ana = team.find((a) => a.name === 'Ana')!;
  const at = await js<{ x: number; y: number }>(`window.__jl.screenOf(${JSON.stringify(ana.id)})`);
  await click(at.x, at.y);
  fs.writeFileSync(path.join(dir, 'zoom-ate-a-mesa.webm'), Buffer.from(await clip, 'base64'));
  const desk = () => js<{
    view: Awaited<ReturnType<typeof view>>;
    flying: boolean;
    panel: { agent?: string; visible: boolean; text: string };
  }>('({ view: window.__jl.view(), flying: window.__jl.flying(), panel: window.__jl.panel() })');
  const atDesk = ({ view, flying, panel }: Awaited<ReturnType<typeof desk>>) =>
    view.mode === 'agent' && view.id === ana.id && !flying && panel.visible && panel.agent === ana.id;
  const deskDeadline = Date.now() + 10_000;
  let deskState = await desk();
  while (!atDesk(deskState) && Date.now() < deskDeadline) {
    await sleep(100);
    deskState = await desk();
  }
  check('clique no personagem → câmera na mesa + painel lateral', atDesk(deskState), {
    view: deskState.view,
    flying: deskState.flying,
    click: at,
    panel: { ...deskState.panel, text: deskState.panel.text.slice(0, 160) },
    viewLog: await js<string[]>('window.__jl.viewLog()'),
  });
  await shot('03-mesa-e-painel-do-agente.png');

  // 2) mission to the manager through the chat box (real typing + button click), following who picks each task
  await clickSel('.side-tabs [data-side="manager"]');
  // The tour runs on a throwaway home without AI accounts: it adds the scripted test executor (never offered in normal use).
  await js(`(() => { const e = document.querySelector('#ask-executor'); if (![...e.options].some((o) => o.value === 'simulated')) e.add(new Option('Roteiro de teste — NÃO é IA (tour)', 'simulated')); e.value = 'simulated'; e.dispatchEvent(new Event('change')); })()`);
  await clickSel('#ask-text');
  wc.insertText('Quero um formulário de contato local com validação, testes, revisão e documentação. Nada pode ir para a rede.');
  await clickSel('#follow');
  await clickSel('#ask-send');
  const timeline: Record<string, string[]> = Object.fromEntries((await agents()).map((a) => [a.name, [a.state]]));
  const views: string[] = [];
  let distributed = false;
  let tDist = 0;
  let hero = false;
  let completedAt = 0;
  const t0 = Date.now();
  let n = 0;
  while (Date.now() - t0 < 70_000) {
    await sleep(500);
    for (const a of await agents()) {
      const tl = (timeline[a.name] ??= []);
      if (tl.at(-1) !== a.state) tl.push(a.state);
    }
    const v = await view();
    const vs = v.mode === 'agent' ? `agente:${team.find((a) => a.id === v.id)?.name ?? v.id}` : v.mode === 'floor' ? `andar:${v.floor}` : 'visão geral';
    if (views.at(-1) !== vs) views.push(vs);
    const tasks = (await rpc('progress', {})) as { mission: { status: string }; tasks: { agentId: string; status: string }[] }[];
    const cur = tasks.at(-1);
    if (cur && !distributed && cur.tasks.length) {
      distributed = true;
      check('missão ao gerente → tarefas distribuídas', cur.tasks.length >= 4 && new Set(cur.tasks.map((t) => t.agentId)).size >= 4, { tasks: cur.tasks.length, responsaveis: new Set(cur.tasks.map((t) => t.agentId)).size });
      await sleep(600);
      await shot('04-tarefas-distribuidas.png');
      tDist = Date.now();
    }
    if (distributed && !hero && Date.now() - tDist > 2200) {
      // the whole company mid-work: manager + 4 agents in one frame
      hero = true;
      await clickSel('#follow');
      await key('0');
      await settle();
      await shot('hero-gerente-e-4-agentes.png');
      await clickSel('#follow');
    }
    if (distributed && hero && n < 3 && (Date.now() - t0) % 4000 < 520) await shot(`05-estados-${++n}.png`);
    if (cur?.mission.status === 'failed') break;
    if (cur?.mission.status === 'done') {
      // The renderer polls separately. Give it time to show the last task's result
      // before evaluating the timeline, even if the daemon has already finished.
      completedAt ||= Date.now();
      if (team.every((a) => timeline[a.name]?.at(-1) === 'done') || Date.now() - completedAt >= 8_000) break;
    }
  }
  const tls = Object.values(timeline);
  const seen = new Set(tls.flat());
  check('personagens mudaram de estado pelos eventos', tls.length === 4 && tls.every((tl) => tl.length >= 2 && tl.at(-1) === 'done') && seen.has('working') && seen.has('reviewing'), timeline);
  check('câmera acompanhou quem pegou tarefa', views.filter((v) => v.startsWith('agente:')).length >= 2, views);

  // the mission became floor 01 of the building; zoom into it, then back to the overview
  const floors = await js<{ key: string; short: string; kind: string }[]>('window.__jl.floors()');
  check('a missão virou o andar 01 do prédio', floors.some((f) => f.short === '01' && f.kind === 'trabalho'), floors);
  await clickSel('#follow');
  await key('1');
  await settle();
  const v3 = await view();
  check('zoom no andar 01 do projeto (tecla 1)', v3.mode === 'floor' && String(v3.floor).startsWith('p:'), v3);
  await shot('06-andar-01-do-projeto.png');
  await key('0');
  await settle();
  check('voltar à visão geral (tecla 0)', (await view()).mode === 'overview', await view());
  await shot('07-volta-visao-geral.png');

  const ok = steps.every((s) => s.ok);
  fs.writeFileSync(path.join(dir, 'tour-report.json'), JSON.stringify({ ok, when: new Date().toISOString(), steps }, null, 2));
  console.log(`TOUR ${ok ? 'PASSOU' : 'FALHOU'} — ${steps.filter((s) => s.ok).length}/${steps.length} passos`);
}
