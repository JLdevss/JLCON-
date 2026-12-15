import type { AgentProfile, DeskGrant, JlEvent, Mission, Task } from '../core/types.js';
import type { AgentMetrics } from '../core/service.js';
import type { IntegrationStatus } from '../adapters/types.js';
import { lookFor, person, renderOffice, type OfficeAgent, type OfficeManager, type PersonState } from './office.js';
import { HQ, STATE_LABEL, type HqAgent, type HqState, type HqView } from './hq3d.js';
import { FLOORS, floorOf, type FloorIndex } from './hq-layout.js';

declare global {
  interface Window {
    jlcon?: { rpc: <T = unknown>(method: string, params?: unknown) => Promise<T> };
    __jl?: unknown;
  }
}

// Electron: the preload bridge. Local web mode (npm run web): same-origin fetch with the paired, HttpOnly session cookie.
const bridge = window.jlcon ?? {
  rpc: async <T>(method: string, params?: unknown): Promise<T> => {
    const r = await fetch('/api/rpc', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-jlcon-client': 'web-ui' }, body: JSON.stringify({ method, params }) });
    const j = (await r.json()) as { result?: T; error?: string };
    if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
    return j.result as T;
  },
};
const rpc = <T>(m: string, p?: unknown) => bridge.rpc<T>(m, p);
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const dur = (ms: number) => (ms <= 0 ? '0s' : ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);
const ago = (iso?: string) => (iso ? dur(Date.now() - Date.parse(iso)) + ' atrás' : '—');

let agents: AgentProfile[] = [];
let missions: Mission[] = [];
let metrics: AgentMetrics[] = [];
let progress: { mission: Mission; tasks: Task[]; grants: DeskGrant[] }[] = [];
let currentMission = '';
let integrations: IntegrationStatus[] = [];

function toast(msg: string) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 6000);
}

async function act<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    const r = await fn();
    await refresh();
    return r;
  } catch (e) {
    toast(String((e as Error).message).replace(/^Error invoking remote method 'rpc': Error: /, ''));
  }
}

// ───────── tabs ─────────
document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === 'tab-' + b.dataset.tab));
    if (b.dataset.tab === 'integrations') void loadIntegrations();
  }),
);

document.querySelectorAll<HTMLButtonElement>('.side-tabs button').forEach((b) => b.addEventListener('click', () => showSide(b.dataset.side!)));
function showSide(name: string) {
  document.querySelectorAll('.side-tabs button').forEach((x) => x.classList.toggle('on', (x as HTMLElement).dataset.side === name));
  document.querySelectorAll('.side-pane').forEach((p) => p.classList.toggle('on', p.id === 'side-' + name));
}

// ───────── mission controls ─────────
$('#mission').addEventListener('change', (e) => ((currentMission = (e.target as HTMLSelectElement).value), void refresh()));
$('#btn-start').addEventListener('click', () => currentMission && act(() => rpc('startMission', { id: currentMission })));
$('#btn-pause').addEventListener('click', () => currentMission && act(() => rpc('pauseMission', { id: currentMission })));
$('#btn-cancel').addEventListener('click', () => currentMission && confirm('Cancelar a missão? Sessões são encerradas e controles de desktop revogados.') && act(() => rpc('cancelMission', { id: currentMission })));
$('#max-par').addEventListener('change', (e) => currentMission && act(() => rpc('updateLimits', { id: currentMission, limits: { maxParallelSessions: Number((e.target as HTMLInputElement).value) } })));
// ───────── Gerente Geral (single chat) ─────────
let chatCount = -1;
let pendingProps: { id: string; taskId: string; fromAgentId: string; toAgentId?: string; reason: string; status: string }[] = [];
let chatMission = '';
$('#ask').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $<HTMLTextAreaElement>('#ask-text').value.trim();
  if (!text) return;
  const btn = $<HTMLButtonElement>('#ask-send');
  btn.disabled = true;
  btn.textContent = 'Planejando…';
  const r = await act(() => rpc<{ mission: Mission }>('managerSend', { text, executor: $<HTMLSelectElement>('#ask-executor').value, planner: $<HTMLSelectElement>('#ask-planner').value }));
  btn.disabled = false;
  btn.textContent = 'Enviar ao gerente';
  if (r) {
    $<HTMLTextAreaElement>('#ask-text').value = '';
    currentMission = r.mission.id;
    await refresh();
  }
});
$('#ask-text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $<HTMLFormElement>('#ask').requestSubmit();
});

async function renderManager() {
  const chat = await rpc<{ id: string; from: string; author: string; text: string; ts: string }[]>('managerChat', { missionId: currentMission || undefined });
  if (chat.length !== chatCount || chatMission !== currentMission) {
    chatCount = chat.length;
    chatMission = currentMission;
    const box = $('#chat');
    box.innerHTML = chat.length
      ? chat.map((m) => `<div class="msg ${m.from} ${/SIMULAD|SEM IA|sem IA/.test(m.text) ? 'sim' : ''}"><div class="who">${esc(m.author)} · ${m.ts.slice(11, 16)}</div>${esc(m.text)}</div>`).join('')
      : '<p class="note">Nenhuma conversa ainda. Escreva a missão abaixo.</p>';
    box.scrollTop = box.scrollHeight;
  }
  const props = (await rpc<typeof pendingProps>('proposals', { missionId: currentMission || undefined })).filter((p) => p.status === 'pending');
  pendingProps = props;
  const name = (id?: string) => agents.find((a) => a.id === id)?.name ?? '—';
  const task = (id: string) => progress.flatMap((p) => p.tasks).find((t) => t.id === id);
  $('#proposals').innerHTML = props
    .map(
      (p) => `<div class="prop">⚠ <b>${esc(name(p.fromAgentId))}</b> travou em “${esc(task(p.taskId)?.title)}” (${esc(p.reason)}). ${
        p.toAgentId ? `Passar para <b>${esc(name(p.toAgentId))}</b> — mesmas permissões, nada ampliado.` : 'Nenhum substituto com as mesmas permissões.'
      }<span class="acts">${p.toAgentId ? `<button class="primary small" data-prop="${p.id}" data-d="accepted">Aceitar</button>` : ''}<button class="small" data-prop="${p.id}" data-d="rejected">Recusar</button></span></div>`,
    )
    .join('');
  $('#proposals').querySelectorAll<HTMLButtonElement>('[data-prop]').forEach((b) => b.addEventListener('click', () => act(() => rpc('decideProposal', { id: b.dataset.prop, decision: b.dataset.d }))));
}
$('#btn-new-agent').addEventListener('click', () => openAgent());

// ───────── render ─────────
function renderMissionBar() {
  const sel = $<HTMLSelectElement>('#mission');
  sel.innerHTML = missions.length ? missions.map((m) => `<option value="${m.id}" ${m.id === currentMission ? 'selected' : ''}>${esc(m.title)} · ${m.id}</option>`).join('') : '<option value="">(nenhuma missão)</option>';
  const m = missions.find((x) => x.id === currentMission);
  const st = $('#mission-status');
  st.textContent = m?.status ?? '';
  st.className = 'pill ' + (m?.status ?? '');
  const mp = $<HTMLInputElement>('#max-par');
  if (m && document.activeElement !== mp) mp.value = String(m.limits.maxParallelSessions);
}

function renderGrants() {
  const pr = progress.find((p) => p.mission.id === currentMission);
  const grants = (pr?.grants ?? []).filter((g) => g.status === 'pending' || g.status === 'granted');
  $('#grants').innerHTML = grants
    .map((g) => {
      const a = agents.find((x) => x.id === g.agentId);
      const head = `<b data-fg="${esc(a?.color)}">${esc(a?.name)}</b> ${g.status === 'pending' ? 'pede' : 'tem'} controle do desktop em: <b>${g.windows.map(esc).join(', ')}</b> <span class="note">— ${esc(g.reason)} (pedido por ${esc(g.requestedBy)})</span>`;
      const btns = g.status === 'pending' ? `<button class="primary small" data-g="${g.id}" data-d="granted">Autorizar só estas janelas</button><button class="small" data-g="${g.id}" data-d="denied">Negar</button>` : `<button class="danger small" data-g="${g.id}" data-d="revoked">Revogar</button>`;
      return `<div class="grant ${g.status}">${head}<span class="grant-actions">${btns}</span></div>`;
    })
    .join('');
  paint($('#grants'));
  $('#grants').querySelectorAll<HTMLButtonElement>('button[data-g]').forEach((b) => b.addEventListener('click', () => act(() => rpc('decideDesk', { id: b.dataset.g, decision: b.dataset.d }))));
}

/** CSP forbids inline style attributes; colours are applied through the CSSOM instead. */
function paint(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>("[data-bg]").forEach((el) => (el.style.background = el.dataset.bg!));
  root.querySelectorAll<HTMLElement>("[data-fg]").forEach((el) => (el.style.color = el.dataset.fg!));
}

function cell(v: number | undefined, unit = '') {
  return v === undefined ? '<td class="na">não medido</td>' : `<td class="num">${v}${unit}</td>`;
}

/** "Who got what": one row per task of the current mission, with the manager's reason and what blocks it. */
function missionSection(m: Mission | undefined, tasks: Task[]): string {
  if (!m || !tasks.length) return '';
  const title = (id: string) => tasks.find((t) => t.id === id)?.title ?? id;
  const rows = tasks
    .map((t) => {
      const a = agents.find((x) => x.id === t.agentId);
      const waiting = t.dependsOn.filter((d) => tasks.find((x) => x.id === d)?.status !== 'done');
      const blocked = t.status === 'blocked' ? `<div class="blocked">esperando: ${waiting.map((d) => esc(title(d))).join('; ') || '—'}</div>` : '';
      const tr = t.result?.tests;
      const tests = !tr ? '<span class="na">—</span>' : tr.count === 0 ? '<span class="na">nenhum teste nesta cópia</span>' : tr.passed ? `<span class="plus">passou (${tr.count ?? '?'})</span>` : `<span class="minus">falhou${tr.count ? ` (${tr.count})` : ''}</span>`;
      const result = t.result ? `${t.result.files.length} arq. <span class="plus">+${t.result.linesAdded}</span> <span class="minus">−${t.result.linesRemoved}</span>` : '<span class="na">—</span>';
      return `<tr><td>${esc(t.title)}${t.depth ? ` <span class="note">subtarefa nível ${t.depth}</span>` : ''}${blocked}</td>
        <td><b data-fg="${esc(a?.color)}">${esc(a?.name)}</b> <button class="small" data-focus="${esc(t.agentId)}" title="Levar a câmera até a mesa">Ver</button><div class="why">${esc(t.rationale ?? 'atribuída manualmente')}</div></td>
        <td>${esc(t.status)}${t.error && t.status !== 'blocked' ? ` <span class="minus" title="${esc(t.error)}">⚠ ${esc(t.error.slice(0, 60))}</span>` : ''}</td>
        <td>${result}</td><td>${tests}</td>
        <td>${t.result ? `<button class="small" data-diff="${t.id}">Diff</button>` : ''} ${t.status === 'done' && t.result?.commit ? `<button class="small" data-apply="${t.id}">Aplicar na cópia</button>` : ''}</td></tr>`;
    })
    .join('');
  const planTag = m.plan ? (m.plan.simulated ? '<span class="plan-tag">PLANO SIMULADO · sem IA</span>' : `<span class="badge">plano: ${esc(m.plan.planner)}</span>`) : '';
  return `<section class="floor"><div class="floor-head"><h2>Quem ficou com o quê — ${esc(m.title)}${planTag}</h2><span class="meta">${tasks.filter((t) => t.status === 'done').length}/${tasks.length} entregues · ${tasks.filter((t) => t.status === 'blocked').length} bloqueadas</span></div>
    <div class="tasks"><table><tr><th>Tarefa</th><th>Responsável e motivo</th><th>Status</th><th>Resultado (diff)</th><th>Testes (rodados pela JL CON)</th><th></th></tr>${rows}</table>
    ${tasks.some((t) => t.status === 'done') ? '<button class="small" id="btn-conflicts">Checar conflitos entre entregas</button>' : ''}</div></section>`;
}

function renderFloors() {
  const pr = progress.find((p) => p.mission.id === currentMission);
  const tasks = pr?.tasks ?? [];
  // floors of agents working on this mission first
  const busy = new Set(tasks.map((t) => agents.find((a) => a.id === t.agentId)?.floor));
  const floors = [...new Set(agents.map((a) => a.floor))].sort((a, b) => Number(busy.has(b)) - Number(busy.has(a)));
  $('#floors').innerHTML = floors
    .map((floor) => {
      const crew = agents.filter((a) => a.floor === floor);
      const ms = crew.map((a) => metrics.find((m) => m.agentId === a.id)!).filter(Boolean);
      const running = ms.filter((m) => m.status === 'running').length;
      const live = ms
        .map((m) => {
          const a = agents.find((x) => x.id === m.agentId)!;
          return `<tr><td><b data-fg="${esc(a.color)}">${esc(a.name)}</b>${m.simulated ? ' <span class="badge sim">sim</span>' : ''}</td><td>${esc(m.status)}</td><td>${esc(m.currentTask ?? '—')}</td><td class="num">${dur(m.activeMs)}</td><td class="num">${dur(m.waitingMs)}</td><td>${esc(m.lastAction ?? '—')}</td><td>${ago(m.lastActionAt)}</td></tr>`;
        })
        .join('');
      const deliv = ms
        .map((m) => {
          const a = agents.find((x) => x.id === m.agentId)!;
          const hasRuns = m.tasksDone + m.tasksFailed > 0;
          return `<tr><td><b data-fg="${esc(a.color)}">${esc(a.name)}</b></td><td class="num">${m.tasksDone}${m.tasksFailed ? ` <span class="minus">(${m.tasksFailed} falhou)</span>` : ''}</td>
            ${hasRuns ? `<td class="num">${m.testsPassed}✓ ${m.testsFailed ? `<span class="minus">${m.testsFailed}✗</span>` : ''}</td>` : '<td class="na">—</td>'}
            ${cell(hasRuns ? m.files : undefined)}<td class="num">${hasRuns ? `<span class="plus">+${m.linesAdded}</span> <span class="minus">−${m.linesRemoved}</span>` : '<span class="na">—</span>'}</td>
            ${cell(hasRuns ? m.artifacts : undefined)}<td class="num">${m.deskActions}</td></tr>`;
        })
        .join('');
      return `<section class="floor">
        <div class="floor-head"><h2>${esc(floor)}</h2><span class="meta">${crew.length} agentes · ${running} trabalhando agora</span></div>
        <div class="tables">
          <div><h3>Atividade ao vivo</h3><table><tr><th>Agente</th><th>Status</th><th>Tarefa</th><th>Ativo</th><th>Espera</th><th>Última ação</th><th>Quando</th></tr>${live}</table></div>
          <div><h3>Entregas (Git, testes e eventos verificados)</h3><table><tr><th>Agente</th><th>Tarefas</th><th>Testes</th><th>Arquivos</th><th>Linhas</th><th>Artefatos</th><th>Cliques reais</th></tr>${deliv}</table>
          <p class="note">Linhas vêm do diff — volume não é nota de qualidade. "—" = ainda não medido.</p></div>
        </div>
      </section>`;
    })
    .join('');
  $('#side-tasks').innerHTML = missionSection(pr?.mission, tasks) || '<p class="note">Nenhuma tarefa nesta missão ainda.</p>';
  paint($('#side-tasks'));
  paint();
  document.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((b) => b.addEventListener('click', () => showDiff(b.dataset.diff!)));
  document.querySelectorAll<HTMLButtonElement>('[data-apply]').forEach((b) =>
    b.addEventListener('click', () => confirm('Juntar esta entrega na branch main do repositório DESCARTÁVEL da missão? O seu projeto original não é tocado.') && act(() => rpc('applyTask', { id: b.dataset.apply }))),
  );
  document.querySelector('#btn-conflicts')?.addEventListener('click', showConflicts);
  document.querySelectorAll<HTMLButtonElement>('[data-focus]').forEach((b) => b.addEventListener('click', () => (focusAgent(b.dataset.focus!), void openAgent(b.dataset.focus!))));
}

// ───────── office view ─────────
let officeSig = '';
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** State of a character, derived only from orchestrator data (task status, sessions, proposals) — never from its story. */
function agentState(a: AgentProfile, tasks: Task[]): [HqState, string | undefined] {
  const m = metrics.find((x) => x.agentId === a.id);
  const mine = tasks.filter((t) => t.agentId === a.id);
  const title = (id: string) => tasks.find((t) => t.id === id)?.title ?? 'outra tarefa';
  const prop = pendingProps.find((p) => p.fromAgentId === a.id);
  if (prop) return ['blocked', short(prop.reason.replace(/^falhou: /, ''), 40)];
  const run = mine.find((t) => t.status === 'running');
  if (m?.status === 'running' || run) {
    const reviewing = run && (run.role === 'revisao' || /revis|review/i.test(run.title));
    return [reviewing ? 'reviewing' : 'working', run?.title ?? m?.currentTask];
  }
  if (mine.some((t) => t.status === 'failed')) return ['blocked', 'falhou — aguardando decisão'];
  const blocked = mine.find((t) => t.status === 'blocked');
  if (blocked) {
    const dep = blocked.dependsOn.find((d) => tasks.find((t) => t.id === d)?.status !== 'done');
    return ['waiting', `esperando: ${dep ? title(dep) : 'decisão'}`];
  }
  if (mine.some((t) => t.status === 'queued')) return ['waiting', 'na fila'];
  if (mine.some((t) => t.status === 'paused')) return ['waiting', 'pausado'];
  if (mine.length && mine.every((t) => t.status === 'done')) return ['done', 'entregue'];
  return ['idle', undefined];
}
const to2d = (s: HqState): PersonState => (s === 'reviewing' ? 'working' : s === 'blocked' ? 'stuck' : s);

// ───────── 3D headquarters (the centre of the app); the SVG plan stays as the light option ─────────
let hq: HQ | undefined;
let mode: '3d' | '2d' = localStorage.getItem('jl.mode') === '2d' || !HQ.supported() ? '2d' : '3d';
let follow = false;
let lastStates = new Map<string, HqState>();
const followQueue: string[] = [];
let followUntil = 0;
let hqAgents: HqAgent[] = [];

function setMode(m: '3d' | '2d') {
  mode = m;
  localStorage.setItem('jl.mode', m);
  $('#hq').classList.toggle('hidden', m !== '3d');
  $('#office').classList.toggle('hidden', m !== '2d');
  $('.floor-nav').classList.toggle('hidden', m !== '3d');
  $('.follow').classList.toggle('hidden', m !== '3d');
  $('#btn-mode').textContent = m === '3d' ? 'Planta 2D' : 'Sede 3D';
  if (m === '3d') {
    if (!hq) {
      hq = new HQ($('#hq'));
      hq.onPick = (id) => (id === 'manager' ? showSide('manager') : void openAgent(id));
      hq.onView = markView;
    } else hq.start();
  } else hq?.stop();
  officeSig = '';
  renderOfficeView();
}
function markView(v: HqView) {
  const key = v.mode === 'overview' ? 'overview' : String(v.floor);
  document.querySelectorAll<HTMLButtonElement>('.floor-nav button').forEach((b) => b.classList.toggle('on', b.dataset.view === key));
}
document.querySelectorAll<HTMLButtonElement>('.floor-nav button').forEach((b) =>
  b.addEventListener('click', () => (b.dataset.view === 'overview' ? hq?.overview() : hq?.focusFloor(Number(b.dataset.view) as FloorIndex))),
);
$('#btn-mode').addEventListener('click', () => setMode(mode === '3d' ? '2d' : '3d'));
$<HTMLInputElement>('#follow').addEventListener('change', (e) => ((follow = (e.target as HTMLInputElement).checked), (followUntil = 0)));

function focusAgent(id: string) {
  if (mode !== '3d') setMode('3d');
  hq?.focusAgent(id);
}
function cycleAgent(dir: 1 | -1) {
  if (!hq) return;
  const v = hq.getView();
  const list = ['manager', ...hqAgents.filter((a) => v.mode === 'overview' || a.floor === v.floor || v.mode === 'agent').map((a) => a.id)];
  const cur = v.mode === 'agent' ? list.indexOf(v.id) : -1;
  const next = list[(cur + dir + list.length) % list.length];
  hq.focusAgent(next);
  if (next !== 'manager') void openAgent(next);
}
document.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (mode !== '3d' || !hq || e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(t.tagName) || document.querySelector('dialog[open]')) return;
  if (e.key === '0' || e.key === 'Escape') hq.overview();
  else if (e.key >= '1' && e.key <= '3') hq.focusFloor((Number(e.key) - 1) as FloorIndex);
  else if (e.key === 'ArrowRight') cycleAgent(1);
  else if (e.key === 'ArrowLeft') cycleAgent(-1);
  else if (e.key.toLowerCase() === 'f') $<HTMLInputElement>('#follow').click();
  else return;
  e.preventDefault();
});

/** Follow mode: when an agent picks up work (a real state change), the camera goes to its desk for a few seconds. */
function followTick(next: HqAgent[]) {
  for (const a of next) {
    const prev = lastStates.get(a.id);
    if (prev !== undefined && prev !== a.state && (a.state === 'working' || a.state === 'reviewing' || a.state === 'blocked') && !followQueue.includes(a.id)) followQueue.push(a.id);
  }
  lastStates = new Map(next.map((a) => [a.id, a.state]));
  if (!follow || !hq || mode !== '3d' || Date.now() < followUntil || !followQueue.length) return;
  const id = followQueue.shift()!;
  if (hq.focusAgent(id)) followUntil = Date.now() + 3500;
}

function renderOfficeView() {
  const pr = progress.find((p) => p.mission.id === currentMission);
  const tasks = pr?.tasks ?? [];
  const m = pr?.mission;
  hqAgents = agents.map((a) => {
    const [state, bubble] = agentState(a, tasks);
    const mt = metrics.find((x) => x.agentId === a.id);
    return { id: a.id, name: a.name, role: a.role, color: a.color, look: lookFor(a), state, bubble, simulated: a.provider === 'simulated' || !!mt?.simulated, floor: floorOf(a), deskClicks: mt?.deskActions ?? 0 };
  });
  followTick(hqAgents);
  const simCount = hqAgents.filter((a) => a.simulated).length;
  $('#hq-sim').textContent = simCount ? `SIMULAÇÃO · ${simCount} agente(s) rodam o roteiro de teste, sem IA` + (m?.plan?.simulated ? ' · plano por regras' : '') : m?.plan?.simulated ? 'SIMULAÇÃO · plano por regras, sem IA' : '';
  $('#hq-sim').classList.toggle('hidden', !$('#hq-sim').textContent);
  const busyFloors = new Set(tasks.map((t) => agents.find((a) => a.id === t.agentId)?.floor));
  const floorNames = [...new Set(agents.map((a) => a.floor))].sort((x, y) => Number(busyFloors.has(y)) - Number(busyFloors.has(x)));
  const floors = floorNames.map((fl) => {
    const people: OfficeAgent[] = agents
      .filter((a) => a.floor === fl)
      .map((a) => {
        const [state, bubble] = agentState(a, tasks);
        const mt = metrics.find((x) => x.agentId === a.id);
        return { agent: a, state: to2d(state), bubble: state === 'done' ? undefined : bubble, simulated: a.provider === 'simulated' || !!mt?.simulated, deskActions: mt?.deskActions ?? 0 };
      });
    const working = people.filter((p) => p.state === 'working').length;
    return { title: fl, sub: `${people.length} agentes · ${working} trabalhando`, people };
  });
  const done = tasks.filter((t) => t.status === 'done').length;
  const running = tasks.filter((t) => t.status === 'running').length;
  const waiting = tasks.filter((t) => ['blocked', 'queued', 'paused'].includes(t.status)).length;
  const mgr: OfficeManager = !m
    ? { state: 'idle', board: ['Sem missão ainda', 'Escreva no chat ao lado →'], bubble: 'qual é a missão?' }
    : {
        state: pendingProps.length ? 'alert' : m.status === 'running' ? 'working' : m.status === 'done' ? 'done' : m.status === 'failed' ? 'alert' : 'idle',
        board: [short(m.title, 40), `${done}/${tasks.length} entregues`, `${running} trabalhando · ${waiting} esperando`],
        planLabel: m.plan?.simulated ? 'PLANO SIMULADO · sem IA' : undefined,
        bubble: pendingProps.length ? `${pendingProps.length} decisão(ões) pendente(s)` : m.status === 'running' ? `coordenando ${tasks.length} tarefas` : m.status === 'done' ? 'relatório pronto' : m.status === 'failed' ? 'preciso da sua decisão' : undefined,
      };
  if (mode === '3d' && hq) {
    hq.update({ ...mgr, board: [...mgr.board, m ? `${tasks.length} tarefas · ${new Set(tasks.map((t) => t.agentId)).size} responsáveis` : ''].filter(Boolean) }, hqAgents);
    return;
  }
  const sig = JSON.stringify([mgr, floors.map((f) => [f.title, f.sub, f.people.map((p) => [p.agent.id, p.agent.name, p.agent.role, p.agent.color, p.agent.look, p.state, p.bubble, p.simulated, p.deskActions])])]);
  if (sig === officeSig) return; // keep CSS animations running between polls
  officeSig = sig;
  $('#office').innerHTML = renderOffice(mgr, floors);
  $('#office').querySelectorAll<SVGGElement>('.person').forEach((el) => {
    const id = el.dataset.agent!;
    const open = () => (id === 'manager' ? showSide('manager') : openAgent(id));
    el.addEventListener('click', open);
    el.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && open());
  });
}

function colorPatch(p: string) {
  return esc(p)
    .split('\n')
    .map((l) => (l.startsWith('+') && !l.startsWith('+++') ? `<span class="a">${l}</span>` : l.startsWith('-') && !l.startsWith('---') ? `<span class="r">${l}</span>` : l.startsWith('@@') ? `<span class="h">${l}</span>` : l))
    .join('\n');
}

async function showDiff(taskId: string) {
  const d = await rpc<{ task: Task; diff: { files: { path: string; added: number; removed: number }[]; patch: string } }>('readDelivery', { id: taskId });
  const t = d.task;
  $('#diff-body').innerHTML = `<h3>${esc(t.title)}</h3>
    <p class="note">Branch ${esc(t.result?.branch)} · commit ${esc(t.result?.commit?.slice(0, 10) ?? 'sem mudanças')} · ${esc(t.status)}</p>
    ${t.result?.summary ? `<p><b>Resumo do agente:</b> ${esc(t.result.summary)}</p>` : ''}
    ${t.result?.tests ? `<p><b>Testes (${esc(t.result.tests.command)}, rodados pela JL CON):</b> ${t.result.tests.passed ? 'passou' : 'falhou'}</p><pre class="patch">${esc(t.result.tests.output.slice(-1500))}</pre>` : ''}
    ${t.result?.usage ? `<p class="note">Uso informado pelo provedor: ${esc(JSON.stringify(t.result.usage))}</p>` : '<p class="note">Uso: não informado pela integração.</p>'}
    <table><tr><th>Arquivo</th><th>+</th><th>−</th></tr>${d.diff.files.map((f) => `<tr><td>${esc(f.path)}</td><td class="num plus">${f.added}</td><td class="num minus">${f.removed}</td></tr>`).join('')}</table>
    <pre class="patch">${colorPatch(d.diff.patch || '(sem diff)')}</pre>`;
  $<HTMLDialogElement>('#diff').showModal();
}

async function showConflicts() {
  const r = await rpc<{ branch: string; conflicts: string[] }[]>('conflicts', { missionId: currentMission });
  $('#diff-body').innerHTML = `<h3>Conflitos previstos (git merge-tree, nada é alterado)</h3><table><tr><th>Branch (na ordem)</th><th>Conflitos</th></tr>${r
    .map((x) => `<tr><td>${esc(x.branch)}</td><td>${x.conflicts.length ? `<span class="minus">${x.conflicts.map(esc).join(', ')}</span>` : '<span class="plus">nenhum</span>'}</td></tr>`)
    .join('')}</table>`;
  $<HTMLDialogElement>('#diff').showModal();
}

const TOOLS: [string, string][] = [
  ['fs.write', 'escrever na própria cópia'],
  ['shell', 'rodar comandos (sandbox do provedor)'],
  ['jlcon.read', 'ler progresso da missão'],
  ['jlcon.delegate', 'abrir subtarefas'],
  ['desk.request', 'pedir controle do desktop'],
];

// ───────── agent side panel (opens when a character is clicked; the scene stays visible) ─────────
let panelAgent: string | undefined;
let livePreview: ReturnType<typeof setTimeout> | undefined;

type Hist = { id: string; missionId: string; title: string; status: string; startedAt?: string; endedAt?: string; result?: { summary?: string; files: number; linesAdded: number; linesRemoved: number; tests?: boolean } };

async function renderAgentLive() {
  const a = agents.find((x) => x.id === panelAgent);
  const box = document.querySelector('#agent-live');
  if (!a || !box) return;
  const me = hqAgents.find((x) => x.id === a.id);
  const allTasks = progress.flatMap((p) => p.tasks);
  const now = allTasks.find((t) => t.agentId === a.id && ['running', 'blocked', 'queued', 'paused'].includes(t.status));
  // Deskcrew: only actions the daemon actually recorded for this agent (kind 'desk'); nothing is drawn or invented.
  const desk = (await rpc<JlEvent[]>('events', { agentId: a.id, limit: 400 })).filter((e) => e.kind === 'desk').slice(-6).reverse();
  const st = me?.state ?? 'idle';
  box.innerHTML = `<div class="agent-state"><span class="state-chip st-${st}">${STATE_LABEL[st]}</span>${me?.simulated ? '<span class="sim-chip">SIMULAÇÃO · roteiro de teste, sem IA</span>' : `<span class="badge">${esc(a.provider)}</span>`}</div>
    <div class="drawer-now"><b>Tarefa atual:</b> ${now ? `${esc(now.title)} — <i>${esc(now.status)}</i>${now.rationale ? `<div class="note">Por que ${esc(a.name)}: ${esc(now.rationale)}</div>` : ''}${now.status === 'blocked' && me?.bubble ? `<div class="blocked">${esc(me.bubble)}</div>` : ''}` : '<span class="note">nenhuma em andamento</span>'}
    ${pendingProps.some((p) => p.fromAgentId === a.id) ? '<div class="minus">O gerente propôs reatribuir uma tarefa deste agente (mesmas permissões) — decida na aba Gerente.</div>' : ''}</div>
    <h4>Deskcrew — ações reais no desktop</h4>${
      desk.length
        ? `<ul class="desk-log">${desk.map((e) => `<li><b data-fg="${esc(a.color)}">${esc(a.name)}</b> ${e.action === 'click' ? 'clicou' : e.action === 'refused' ? '<span class="minus">foi impedido de clicar</span>' : '<span class="minus">tentou clicar (falhou)</span>'} em “${esc(e.data.target)}” na janela “${esc(e.data.window)}” <span class="note">${e.ts.slice(11, 19)} · via Deskcrew</span></li>`).join('')}</ul>`
        : '<p class="note">Nenhuma ação deste agente registrada pelo Deskcrew. A cena não desenha cursor nem clique.</p>'
    }`;
  paint(box);
}

async function openAgent(id?: string) {
  showSide('agent');
  panelAgent = id;
  const a = id ? agents.find((x) => x.id === id) : undefined;
  const hist = id ? await rpc<Hist[]>('agentHistory', { id }) : [];
  const v = (k: keyof AgentProfile, d = '') => esc((a?.[k] as string) ?? d);
  const look = lookFor({ id: a?.id ?? 'novo', look: a?.look });
  const sel = (opts: string[], cur: string) => opts.map((o) => `<option ${o === cur ? 'selected' : ''}>${o}</option>`).join('');
  const deliveries = hist.filter((h) => h.result);
  const pane = $('#side-agent');
  pane.innerHTML = `<form id="agent-form" class="agent-panel">
    <div class="agent-head">${a ? `<span class="dot-c" data-bg="${esc(a.color)}"></span>` : ''}<div><h3>${a ? esc(a.name) : 'Novo subagente'}</h3><div class="note">${a ? `${esc(a.role)} · andar ${esc(FLOORS[floorOf(a)].name)}` : 'contratar para a sede'}</div></div>
      ${a ? '<button type="button" class="small" id="btn-desk">Ver mesa</button>' : ''}<button type="button" class="small" id="btn-close-agent">Fechar</button></div>
    ${a ? '<div id="agent-live"></div>' : ''}
    ${a ? `<h4>Entregas</h4>${
      deliveries.length
        ? `<table><tr><th>Tarefa</th><th>Arq.</th><th>Linhas</th><th>Testes</th><th></th></tr>${deliveries.map((h) => `<tr><td>${esc(short(h.title, 34))}</td><td class="num">${h.result!.files}</td><td class="num"><span class="plus">+${h.result!.linesAdded}</span>/<span class="minus">−${h.result!.linesRemoved}</span></td><td>${h.result!.tests === undefined ? '—' : h.result!.tests ? '<span class="plus">✓</span>' : '<span class="minus">✗</span>'}</td><td><button type="button" class="small" data-diff="${h.id}">Diff</button></td></tr>`).join('')}</table>`
        : '<p class="note">Nenhuma entrega ainda.</p>'
    }
    <h4>Histórico</h4>${hist.length ? `<table><tr><th>Tarefa</th><th>Status</th><th>Fim</th></tr>${hist.slice().reverse().map((h) => `<tr><td>${esc(short(h.title, 40))}</td><td>${esc(h.status)}</td><td class="note">${h.endedAt ? esc(h.endedAt.slice(11, 16)) : '—'}</td></tr>`).join('')}</table>` : '<p class="note">Nenhuma tarefa ainda.</p>'}` : ''}
    <details ${a ? '' : 'open'} class="customize"><summary>Personalizar (nome, função, história e aparência)</summary>
    <div class="row2"><div><label>Nome</label><input name="name" value="${v('name')}" required></div><div><label>Função</label><input name="role" value="${v('role')}" required></div></div>
    <label>O que faz</label><input name="description" value="${v('description')}">
    <label>História (ficção editável — separada da atividade medida)</label><textarea name="story" rows="3">${v('story')}</textarea>
    <label>Aparência na sede (ficção — não muda o que o agente pode fazer)</label>
    <div class="look-grid">
      <div><label>Cabelo</label><select name="look_hairStyle">${sel(['curto', 'longo', 'coque', 'cacheado', 'careca', 'moicano'], look.hairStyle)}</select></div>
      <div><label>Roupa</label><select name="look_outfit">${sel(['camiseta', 'moletom', 'camisa', 'jaleco', 'terno'], look.outfit)}</select></div>
      <div><label>Acessório</label><select name="look_accessory">${sel(['nenhum', 'oculos', 'fone', 'bone'], look.accessory)}</select></div>
      <div><label>Pele</label><input type="color" name="look_skin" value="${look.skin}"></div>
      <div><label>Cabelo (cor)</label><input type="color" name="look_hair" value="${look.hair}"></div>
      <div><label>Calça</label><input type="color" name="look_pants" value="${look.pants}"></div>
    </div>
    <div class="row2"><div><label>Cor da roupa e da etiqueta</label><input name="color" type="color" value="${v('color', '#ffb020')}"></div><div><label>Avatar (2D)</label><input name="avatar" maxlength="4" value="${v('avatar')}"></div></div>
    ${a ? '<p class="note">Mudanças de aparência aparecem na cena enquanto você edita; só valem depois de Salvar.</p>' : '<svg class="look-preview" viewBox="-60 -150 120 165" id="look-preview"></svg>'}
    <details class="adv"><summary>Execução e permissões</summary>
    <div class="row2"><div><label>Provedor</label><select name="provider">${['codex-cli', 'claude-code', 'simulated'].map((p) => `<option ${a?.provider === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div><div><label>Modelo (opcional)</label><input name="model" value="${v('model')}"></div></div>
    <label>Equipe</label><input name="floor" value="${v('floor', 'Térreo')}">
    <label>Ferramentas permitidas</label><div class="tools">${TOOLS.map(([t, d]) => `<label title="${d}"><input type="checkbox" name="tool" value="${t}" ${a?.tools.includes(t as never) ? 'checked' : ''}> ${t}</label>`).join('')}</div>
    <p class="note">Controle do desktop nunca vem de uma ferramenta: cada uso exige sua autorização por missão e por janela.</p></details>
    <div class="actions"><button class="primary" id="save" type="submit">Salvar</button></div></details>
    ${a ? `<p class="note">Criado por ${esc(a.createdBy)} em ${esc(a.createdAt.slice(0, 16).replace('T', ' '))}</p>` : ''}
  </form>`;
  paint(pane);
  await renderAgentLive();
  const form = $<HTMLFormElement>('#agent-form');
  const readLook = () => {
    const f = new FormData(form);
    return Object.fromEntries([...f.entries()].filter(([k]) => k.startsWith('look_')).map(([k, val]) => [k.slice(5), String(val)]));
  };
  form.addEventListener('input', () => {
    const f = new FormData(form);
    const l = lookFor({ id: a?.id ?? 'novo', look: readLook() as AgentProfile['look'] });
    const color = String(f.get('color') || '#ffb020');
    if (!a) $('#look-preview').innerHTML = person('preview', String(f.get('name') ?? ''), color, l, 'idle');
    else if (hq && mode === '3d') {
      clearTimeout(livePreview);
      livePreview = setTimeout(() => hq!.preview(a.id, l, color), 120);
    }
  });
  form.dispatchEvent(new Event('input'));
  pane.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((b) => b.addEventListener('click', () => showDiff(b.dataset.diff!)));
  document.querySelector('#btn-desk')?.addEventListener('click', () => a && focusAgent(a.id));
  $('#btn-close-agent').addEventListener('click', () => {
    panelAgent = undefined;
    officeSig = '';
    showSide('manager');
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const data: Record<string, unknown> = Object.fromEntries([...f.entries()].filter(([k]) => k !== 'tool' && !k.startsWith('look_')));
    data.tools = f.getAll('tool');
    data.look = readLook();
    if (!data.model) delete data.model;
    const r = await act(() => (a ? rpc<AgentProfile>('updateAgent', { id: a.id, patch: data }) : rpc<AgentProfile>('createAgent', data)));
    if (r) {
      toast(a ? 'Perfil salvo.' : 'Subagente contratado.');
      void openAgent(r.id);
    }
  });
}

async function loadIntegrations() {
  $('#integrations').innerHTML = '<p class="note">Detectando integrações (rodando --version / status de login de cada CLI)…</p>';
  integrations = await rpc<IntegrationStatus[]>('integrations');
  $('#integrations').innerHTML =
    `<div class="row"><b>Integração</b><b>Estado</b><b>Versão</b><b>Detalhe</b></div>` +
    integrations
      .map((i) => `<div class="row"><span>${esc(i.label)} <span class="badge">${i.kind}</span>${i.adapterImplemented ? '' : '<span class="badge">sem adaptador</span>'}</span><span class="state ${i.state}">${i.state}</span><span>${esc(i.version ?? '—')}</span><span class="note">${esc(i.detail)}${i.path ? ` · ${esc(i.path)}` : ''}</span></div>`)
      .join('') +
    `<p class="note">Login de CLI e chave de API são coisas diferentes. Chaves de API ficarão no cofre do sistema — nunca no chat, na interface ou nos logs.</p>`;
}

async function renderEvents() {
  if (!$('#tab-events').classList.contains('on')) return;
  const evs = await rpc<JlEvent[]>('events', { missionId: currentMission || undefined, limit: 200 });
  $('#events').innerHTML = evs
    .slice()
    .reverse()
    .map((e) => {
      const a = agents.find((x) => x.id === e.agentId);
      return `<div class="ev"><span class="k">${e.ts.slice(11, 19)}</span><span>${esc(e.kind)}${e.simulated ? ' <span class="badge sim">sim</span>' : ''}</span><span><b data-fg="${esc(a?.color)}">${esc(a?.name ?? '')}</b> ${esc(e.action)}</span><span class="note">${esc(JSON.stringify(e.data).slice(0, 220))}</span></div>`;
    })
    .join('');
  paint($('#events'));
}

async function refresh() {
  [agents, missions] = await Promise.all([rpc<AgentProfile[]>('listAgents'), rpc<Mission[]>('listMissions')]);
  if (!currentMission || !missions.some((m) => m.id === currentMission)) currentMission = missions.at(-1)?.id ?? '';
  [metrics, progress] = await Promise.all([rpc<AgentMetrics[]>('metrics', { missionId: currentMission || undefined }), rpc<typeof progress>('progress', {})]);
  renderMissionBar();
  renderGrants();
  if (!$<HTMLDialogElement>('#diff').open) renderFloors();
  await renderManager();
  renderOfficeView();
  await renderEvents();
  if (panelAgent && $('#side-agent').classList.contains('on')) await renderAgentLive();
}

setMode(mode);
void refresh();
setInterval(() => void refresh().catch(() => {}), 1000);

// Read-only hooks for the automated UI tour (scripts drive real clicks; these only report what is on screen).
window.__jl = {
  view: () => hq?.getView(),
  flying: () => hq?.isFlying() ?? false,
  screenOf: (id: string) => hq?.screenOf(id),
  agents: () => hqAgents.map((a) => ({ id: a.id, name: a.name, state: a.state, floor: a.floor, simulated: a.simulated, bubble: a.bubble })),
  panel: () => ({ agent: panelAgent, visible: $('#side-agent').classList.contains('on'), text: $('#side-agent').innerText.slice(0, 600) }),
  record: async (ms: number) => {
    const blob = await hq!.record(ms);
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  },
};
