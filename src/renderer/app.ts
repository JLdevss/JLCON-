import type { AgentProfile, DeskGrant, JlEvent, Mission, Task } from '../core/types.js';
import type { AgentMetrics } from '../core/service.js';
import type { IntegrationStatus } from '../adapters/types.js';

declare global {
  interface Window {
    jlcon: { rpc: <T = unknown>(method: string, params?: unknown) => Promise<T> };
  }
}

const rpc = <T>(m: string, p?: unknown) => window.jlcon.rpc<T>(m, p);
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

// ───────── mission controls ─────────
$('#mission').addEventListener('change', (e) => ((currentMission = (e.target as HTMLSelectElement).value), void refresh()));
$('#btn-start').addEventListener('click', () => currentMission && act(() => rpc('startMission', { id: currentMission })));
$('#btn-pause').addEventListener('click', () => currentMission && act(() => rpc('pauseMission', { id: currentMission })));
$('#btn-cancel').addEventListener('click', () => currentMission && confirm('Cancelar a missão? Sessões são encerradas e controles de desktop revogados.') && act(() => rpc('cancelMission', { id: currentMission })));
$('#max-par').addEventListener('change', (e) => currentMission && act(() => rpc('updateLimits', { id: currentMission, limits: { maxParallelSessions: Number((e.target as HTMLInputElement).value) } })));
// ───────── Gerente Geral (single chat) ─────────
let chatCount = -1;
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
  const props = (await rpc<{ id: string; taskId: string; fromAgentId: string; toAgentId?: string; reason: string; status: string }[]>('proposals', { missionId: currentMission || undefined })).filter((p) => p.status === 'pending');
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
        <td><b data-fg="${esc(a?.color)}">${esc(a?.name)}</b><div class="why">${esc(t.rationale ?? 'atribuída manualmente')}</div></td>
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
      const cards = crew
        .map((a) => {
          const m = metrics.find((x) => x.agentId === a.id);
          return `<div class="card" data-agent="${a.id}">
            <div class="avatar" data-bg="${esc(a.color)}">${esc(a.avatar)}<span class="dot ${m?.status}"></span></div>
            <div><div class="name">${esc(a.name)}</div><div class="role">${esc(a.role)}</div>
            <div><span class="badge">${esc(a.provider)}${a.model ? ' · ' + esc(a.model) : ''}</span>${m?.simulated ? '<span class="badge sim">SIMULADO · sem IA</span>' : ''}${m?.deskActions ? `<span class="badge desk">cursor ${m.deskActions}</span>` : ''}</div>
            <div class="now">${m?.status === 'running' ? '▶ ' + esc(m.currentTask) : esc(m?.status ?? 'idle')}</div></div></div>`;
        })
        .join('');
      const live = ms
        .map((m) => {
          const a = agents.find((x) => x.id === m.agentId)!;
          return `<tr><td><b data-fg="${esc(a.color)}">${esc(a.name)}</b></td><td>${esc(m.status)}</td><td>${esc(m.currentTask ?? '—')}</td><td class="num">${dur(m.activeMs)}</td><td class="num">${dur(m.waitingMs)}</td><td>${esc(m.lastAction ?? '—')}</td><td>${ago(m.lastActionAt)}</td></tr>`;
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
        <div class="crew">${cards || '<span class="note">sem agentes</span>'}</div>
        <div class="tables">
          <div><h3>Atividade ao vivo</h3><table><tr><th>Agente</th><th>Status</th><th>Tarefa</th><th>Ativo</th><th>Espera</th><th>Última ação</th><th>Quando</th></tr>${live}</table></div>
          <div><h3>Entregas (Git, testes e eventos verificados)</h3><table><tr><th>Agente</th><th>Tarefas</th><th>Testes</th><th>Arquivos</th><th>Linhas</th><th>Artefatos</th><th>Cliques reais</th></tr>${deliv}</table>
          <p class="note">Linhas vêm do diff — volume não é nota de qualidade. "—" = ainda não medido.</p></div>
        </div>
      </section>`;
    })
    .join('');
  $('#floors').insertAdjacentHTML('afterbegin', missionSection(pr?.mission, tasks));
  paint();
  document.querySelectorAll<HTMLElement>('.card').forEach((c) => c.addEventListener('click', () => openAgent(c.dataset.agent)));
  document.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((b) => b.addEventListener('click', () => showDiff(b.dataset.diff!)));
  document.querySelectorAll<HTMLButtonElement>('[data-apply]').forEach((b) =>
    b.addEventListener('click', () => confirm('Juntar esta entrega na branch main do repositório DESCARTÁVEL da missão? O seu projeto original não é tocado.') && act(() => rpc('applyTask', { id: b.dataset.apply }))),
  );
  document.querySelector('#btn-conflicts')?.addEventListener('click', showConflicts);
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

async function openAgent(id?: string) {
  const a = id ? agents.find((x) => x.id === id) : undefined;
  const hist = id ? await rpc<{ title: string; status: string; endedAt?: string; result?: { files: number; linesAdded: number; linesRemoved: number; tests?: boolean } }[]>('agentHistory', { id }) : [];
  const v = (k: keyof AgentProfile, d = '') => esc((a?.[k] as string) ?? d);
  $('#drawer-body').innerHTML = `<div class="split"><div>
    <h3>${a ? 'Perfil do subagente' : 'Novo subagente'}</h3>
    <div class="row2"><div><label>Nome</label><input name="name" value="${v('name')}" required></div><div><label>Cargo</label><input name="role" value="${v('role')}" required></div></div>
    <label>O que faz</label><input name="description" value="${v('description')}">
    <label>História (ficção editável — separada da atividade medida)</label><textarea name="story" rows="3">${v('story')}</textarea>
    <div class="row2"><div><label>Avatar (até 2 letras ou emoji)</label><input name="avatar" maxlength="4" value="${v('avatar')}"></div><div><label>Cor (também a cor do cursor quando age no desktop)</label><input name="color" type="color" value="${v('color', '#ffb020')}"></div></div>
    <div class="row2"><div><label>Provedor</label><select name="provider">${['codex-cli', 'claude-code', 'simulated'].map((p) => `<option ${a?.provider === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div><div><label>Modelo (opcional)</label><input name="model" value="${v('model')}"></div></div>
    <label>Andar / equipe</label><input name="floor" value="${v('floor', 'Térreo')}">
    <label>Ferramentas permitidas</label><div class="tools">${TOOLS.map(([t, d]) => `<label title="${d}"><input type="checkbox" name="tool" value="${t}" ${a?.tools.includes(t as never) ? 'checked' : ''}> ${t}</label>`).join('')}</div>
    <p class="note">Controle do desktop nunca vem de uma ferramenta: cada uso exige sua autorização por missão e por janela.</p>
    <div class="actions"><button value="cancel">Fechar</button><button class="primary" id="save" value="save">Salvar</button></div>
    </div><div><h3>Histórico real</h3><div class="history">${
      hist.length
        ? `<table><tr><th>Tarefa</th><th>Status</th><th>Arq.</th><th>Linhas</th><th>Testes</th></tr>${hist.map((h) => `<tr><td>${esc(h.title)}</td><td>${esc(h.status)}</td><td class="num">${h.result?.files ?? '—'}</td><td class="num">${h.result ? `+${h.result.linesAdded}/−${h.result.linesRemoved}` : '—'}</td><td>${h.result?.tests === undefined ? '—' : h.result.tests ? '✓' : '✗'}</td></tr>`).join('')}</table>`
        : '<p class="note">Nenhuma tarefa ainda.</p>'
    }</div>${a ? `<p class="note">Criado por ${esc(a.createdBy)} em ${esc(a.createdAt)}</p>` : ''}</div></div>`;
  paint($('#drawer-body'));
  const dlg = $<HTMLDialogElement>('#drawer');
  dlg.showModal();
  $('#save').addEventListener('click', async (e) => {
    e.preventDefault();
    const f = new FormData($<HTMLFormElement>('#drawer-body'));
    const data: Record<string, unknown> = Object.fromEntries([...f.entries()].filter(([k]) => k !== 'tool'));
    data.tools = f.getAll('tool');
    if (!data.model) delete data.model;
    const ok = await act(() => (a ? rpc('updateAgent', { id: a.id, patch: data }) : rpc('createAgent', data)));
    if (ok) dlg.close();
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
  if (!$<HTMLDialogElement>('#drawer').open && !$<HTMLDialogElement>('#diff').open) renderFloors();
  await renderManager();
  await renderEvents();
}

void refresh();
setInterval(() => void refresh().catch(() => {}), 1000);
