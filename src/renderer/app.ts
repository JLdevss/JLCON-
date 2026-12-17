import { mountTuning } from './tuning.js';
import { installGlass } from './glass.js';
import { desktopRequest, executorSelection, explainMission, localRequest } from '../core/manager-input.js';
import type { AgentProfile, DeskGrant, JlEvent, Mission, Task } from '../core/types.js';
import type { AgentMetrics } from '../core/service.js';
import { mountConnections, type VaultBridge } from './connections.js';
import { providerNames } from '../core/providers.js';
import { lookFor } from './look.js';
import { HQ, STATE_LABEL, type HqAgent, type HqState, type HqView } from './hq3d.js';
import { DEFAULT_FLOOR_MODE, homeMission, planBuilding, statusLine, type BuildingPlan, type FloorMode } from './hq-layout.js';

declare global {
  interface Window {
    jlcon?: { voice?:(text:string)=>Promise<ArrayBuffer|null>; dictate?:()=>Promise<boolean>; vault?: VaultBridge; pickFolders?: ()=>Promise<string[]>; rpc: <T = unknown>(method: string, params?: unknown) => Promise<T> };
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
let startingProject = false, talkOnly = false, sending = false;
const field = $<HTMLTextAreaElement>('#ask-text');
function composeMode() {
  $('#chat-only').setAttribute('aria-pressed',String(talkOnly));
  $('#chat-only').classList.toggle('on',talkOnly);
  field.placeholder=talkOnly?'Converse sem criar tarefas…':currentMission?'Continue neste projeto…':'Descreva o novo projeto…';
}
$('#chat-only').onclick=()=>{talkOnly=!talkOnly;composeMode();field.focus();};
$('#new-project').onclick=()=>{
  if (sending) return;
  startingProject=true;currentMission='';talkOnly=false;closeReport();showSide('manager');composeMode();
  renderMissionBar();renderDeliveries();void refresh();field.focus();
};
field.oninput=()=>{field.style.height='auto';field.style.height=Math.min(88,field.scrollHeight)+'px';};
$('#mic').onclick=async()=>{
  if (!sessionStorage.getItem('voice-consent')) {
    if (!confirm('Abrir o ditado do Windows? Ele usa o microfone e pode processar sua fala online. Revise o texto antes de enviar.')) return;
    sessionStorage.setItem('voice-consent','yes');
  }
  stopSpeech();field.focus();
  const ok=await window.jlcon?.dictate?.().catch(()=>false);
  toast(ok?'Fale no painel do Windows. Revise o texto e clique em Enviar.':'Com o campo selecionado, pressione Windows + H para ditar.');
};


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

installGlass();
// ───────── tabs ─────────
document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    rememberTablePositions();
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === 'tab-' + b.dataset.tab));
    restoreTablePositions();

  }),
);

document.querySelectorAll<HTMLButtonElement>('.side-tabs button').forEach((b) => b.addEventListener('click', () => showSide(b.dataset.side!)));
function showSide(name: string) {
  rememberTablePositions();
  document.querySelectorAll('.side-tabs button').forEach((x) => x.classList.toggle('on', (x as HTMLElement).dataset.side === name));
  document.querySelectorAll('.side-pane').forEach((p) => p.classList.toggle('on', p.id === 'side-' + name));
  restoreTablePositions();
}

// ───────── mission controls ─────────
$('#mission').addEventListener('change',e=>{
  currentMission=(e.target as HTMLSelectElement).value; startingProject=!currentMission;closeReport();composeMode();void refresh();
});
$('#btn-start').addEventListener('click', () => currentMission && act(() => rpc('startMission', { id: currentMission })));
$('#btn-pause').addEventListener('click', () => currentMission && act(() => rpc('pauseMission', { id: currentMission })));
$('#btn-cancel').addEventListener('click', () => currentMission && confirm('Cancelar a missão? Sessões são encerradas e controles de desktop revogados.') && act(() => rpc('cancelMission', { id: currentMission })));
$('#max-par').addEventListener('change', (e) => currentMission && act(() => rpc('updateLimits', { id: currentMission, limits: { maxParallelSessions: Number((e.target as HTMLInputElement).value) } })));
$('#btn-clean').addEventListener('click', () => showCleanup());

// ───────── apagar missões antigas (uma por uma ou todas) ─────────
const MISSION_LABEL: Record<string, string> = { running: 'Em execução', paused: 'Pausada', cancelled: 'Cancelada', draft: 'Rascunho', failed: 'Falhou', done: 'Concluída' };
function showCleanup() {
  const box=$('#diff-body'), dlg=$<HTMLDialogElement>('#diff');
  const list=[...missions].reverse();
  box.innerHTML='<h3>Excluir projetos</h3><p class="note">Selecione um ou mais projetos. As conversas, arquivos internos e relatórios serão removidos. Seus agentes e arquivos já exportados ficam.</p>'+
    '<div class="bulk-row"><input type="search" id="find-project" placeholder="Buscar pelo nome" aria-label="Buscar pelo nome"><button id="pick-done" class="small">Marcar concluídos</button></div>'+
    '<ul class="cleanup-list">'+list.map(m=>'<li><label><input type="checkbox" value="'+esc(m.id)+'"><span class="cleanup-title">'+esc(m.title)+'</span></label>'+
    '<span class="pill '+esc(m.status)+'">'+esc(MISSION_LABEL[m.status])+'</span><span class="cleanup-date">'+new Date(m.createdAt).toLocaleDateString('pt-BR')+'</span></li>').join('')+'</ul>'+
    '<div class="bulk-row"><button id="clean-selected" class="danger" disabled>Excluir selecionados</button><button id="clean-all" class="small">Apagar todo o histórico</button></div>';
  const boxes=[...box.querySelectorAll<HTMLInputElement>('.cleanup-list input')];
  const chosen=()=>boxes.filter(b=>b.checked).map(b=>b.value);
  const button=$<HTMLButtonElement>('#clean-selected');
  const sync=()=>{button.disabled=!chosen().length;button.textContent='Excluir selecionados ('+chosen().length+')';};
  for (const b of boxes) b.onchange=sync;
  const search=$<HTMLInputElement>('#find-project');
  search.oninput=()=>boxes.forEach((b,i)=>{b.closest('li')!.hidden=!list[i].title.toLowerCase().includes(search.value.trim().toLowerCase());});
  $('#pick-done').onclick=()=>{boxes.forEach((b,i)=>{if(!b.closest('li')!.hidden && list[i].status==='done') b.checked=true;});sync();};
  const remove=async(all:boolean)=>{
    const ids=all?list.map(m=>m.id):chosen();
    const targets=list.filter(m=>ids.includes(m.id));
    const names=targets.slice(0,5).map(m=>'• '+m.title).join('\n');
    const running=targets.filter(m=>m.status==='running').length;
    if(!confirm((all?'Apagar TODO o histórico, inclusive a conversa geral?':'Excluir os projetos selecionados ('+ids.length+')?')+'\n'+names+
      (targets.length>5?'\nE mais '+(targets.length-5)+' projetos.':'')+(running?'\nSessões em execução serão encerradas.':'')+'\nNão dá para desfazer.'))return;
    button.disabled=true;$<HTMLButtonElement>('#clean-all').disabled=true;
    if (ids.includes(currentMission)) closeReport();
    const r=await act(()=>rpc<{leftovers?:string[]}>('deleteMissions',all?{all:true}:{ids}));
    if(r){dlg.close();toast(r.leftovers?.length?'Histórico removido. Há pastas em uso. Consulte os eventos.':'Histórico atualizado. Agentes preservados.');}
    else showCleanup();
  };
  button.onclick=()=>void remove(false);
  $('#clean-all').onclick=()=>void remove(true);
  if (!dlg.open) dlg.showModal();
}
// ───────── Gerente Geral (single chat) ─────────
const tuning = mountTuning(() => agents, () => rpc('codexModels'));
let chatCount = -1;
let pendingProps: { id: string; taskId: string; fromAgentId: string; toAgentId?: string; reason: string; status: string }[] = [];
let chatMission = '';
$('#ask').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $<HTMLTextAreaElement>('#ask-text').value.trim();
  if (!text) return;
  const selection = executorSelection(text);
  if (!talkOnly && selection) {
    const selector = $<HTMLSelectElement>('#ask-executor');
    const option = [...selector.options].find(o => o.value === selection);
    if (!option || option.disabled) {
      toast('Executor indisponível. Confira Integrações. Nenhuma missão iniciada.');
    } else {
      selector.value = selection;
      selector.dispatchEvent(new Event('change'));
      toast('Selecionado para a próxima missão · ' + option.textContent + '. As missões em andamento continuam como estavam.');
    }
    $<HTMLTextAreaElement>('#ask-text').value = '';
    return;
  }
  const intent = talkOnly ? undefined : localRequest(text);
  if (intent) {
    if (intent === 'diagnosis') {
      // Older versions turned follow-up questions into empty missions. Prefer the original incident.
      const chosen = missions.find(m => m.id === currentMission);
      if (chosen && localRequest(chosen.goal) === 'diagnosis') {
        const original = missions.slice(0, missions.indexOf(chosen)).reverse().find(m => localRequest(m.goal) !== 'diagnosis');
        if (original) { currentMission = original.id; renderMissionBar(); renderDeliveries(); void refresh(); }
      }
      showDeliveryReport();
    } else if (intent === 'delivery') showDeliveryReport();
    else toast('Nenhuma missão criada. Use os botões da proposta ou descreva o que deseja fazer.');
    $<HTMLTextAreaElement>('#ask-text').value = '';
    return;
  }
  const btn = $<HTMLButtonElement>('#ask-send');
  if (btn.disabled) return;
  const execSel = $<HTMLSelectElement>('#ask-executor');
  if (!execSel.value || execSel.selectedOptions[0]?.disabled) {
    toast('Nenhuma IA pronta para executar. Abra Integrações: faça login numa CLI ou guarde uma chave de API.');
    return;
  }
  if (sending) return;
  if (!talkOnly && desktopRequest(text)) {
    if (!['codex-cli','claude-code','gemini-cli'].includes(execSel.value)) {
      toast('Escolha uma única CLI com controle de desktop. Use Codex, Claude ou Gemini com chave no cofre.');
      return;
    }
    if (!autonomyOn) {
      await setAutonomy(true);
      if (!autonomyOn) return;
    }
  }
  btn.disabled = true;
  sending=true;
  btn.textContent = talkOnly?'Respondendo…':'Enviando…';
  // The plan is made by the same AI that executes (no rule-based planner in normal use).
  const executor = execSel.value;
  const projectId=currentMission || undefined;
  const payload={text,executor,projectId,...tuning.current(),planner:executor==='simulated'?'simulated':'auto'};
  const r = await act(()=>rpc<{mission:Mission}|boolean>(talkOnly?'managerTalk':'managerSend',payload));
  sending=false;
  btn.disabled = false;
  btn.textContent = 'Enviar';
  if (r) {
    if (field.value.trim()===text) {field.value='';field.style.height='auto';}
    if (typeof r!=='boolean' && (currentMission||undefined)===projectId) {currentMission=r.mission.id;startingProject=false;}
    composeMode();
    await refresh();
  }
});
$('#ask-text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $<HTMLFormElement>('#ask').requestSubmit();
});

let lastDelivery = '', speechText = '', reading = false;
let audio:AudioContext|undefined, speechRun=0;
function stopSpeech() {
  speechRun++;
  void audio?.close().catch(()=>{});
  audio=undefined;
  reading=false;
  window.speechSynthesis?.cancel();
  $('#read-report').textContent='Ouvir';
}
$('#read-report').onclick=()=>{
  if (reading) return stopSpeech();
  if ((!window.speechSynthesis && !window.jlcon?.voice) || !speechText) return toast('Nenhuma voz disponível. Confira as configurações de fala do Windows.');
  const synth = window.speechSynthesis;
  const voices = synth?.getVoices().filter(v=>v.localService)??[];
  const voice = voices.find(v=>/^pt[-_]BR/i.test(v.lang)) ?? voices.find(v=>/^pt/i.test(v.lang));
  if (!voice && !window.jlcon?.voice) return toast('Use o aplicativo de desktop para ouvir a voz em português incluída.');
  const run = ++speechRun;
  if (!voice) audio = new AudioContext();
  const lines = speechText.match(/[\s\S]{1,180}(?:\s|$)|[\s\S]{1,180}/g) ?? [];
  reading = true;
  $('#read-report').textContent='Parar leitura';
  const next = () => {
    if (!reading || run!==speechRun) return;
    const line=lines.shift();
    if (!line) return stopSpeech();
    if (!voice) {
      const ctx=audio!;
      void window.jlcon!.voice!(line).then(async wav=>{
        if(run!==speechRun)return;
        if(!wav)throw new Error('Falha na síntese');
        const buf=await ctx.decodeAudioData(wav);
        if(run!==speechRun)return;
        const src=ctx.createBufferSource();
        src.buffer=buf;src.connect(ctx.destination);src.onended=next;src.start();
      }).catch(()=>{if(run===speechRun){stopSpeech();toast('Não foi possível reproduzir o áudio. Confira a saída de som.');}});
      return;
    }
    const u = new SpeechSynthesisUtterance(line);
    u.voice=voice; u.lang=voice.lang;
    u.onend=next;
    u.onerror=()=>{if(reading && run===speechRun){stopSpeech();toast('A voz do Windows não conseguiu ler este relatório.');}};
    synth.speak(u);
  };
  next();
};
function closeReport() {
  stopSpeech();
  $('#report-pane').hidden=true;
  $('.workspace').classList.remove('with-report');
  $('#report-toggle')?.setAttribute('aria-expanded','false');
}
function showDeliveryReport() {
  if (!currentMission) return toast('Selecione um projeto para consultar.');
  renderDeliveries();
  $('#report-pane').hidden=false;
  $('.workspace').classList.add('with-report');
  $('#report-toggle')?.setAttribute('aria-expanded','true');
}
$('#close-report').onclick=closeReport;
document.addEventListener('keydown',e=>{if(e.key==='Escape' && !document.querySelector('dialog[open]')) closeReport();});
function renderDeliveries() {
  const item=progress.find(x=>x.mission.id===currentMission);
  const summary=$('#delivery-summary'), panel=$('#report-content');
  if (!item) {
    if (lastDelivery) {lastDelivery='';summary.replaceChildren();panel.replaceChildren();closeReport();}
    return;
  }
  const tasks=item.tasks.slice(item.mission.turnStart??0);
  const names=[...new Set(item.tasks.filter(t=>t.status==='done' && t.result?.commit).flatMap(t=>t.result?.files.map(f=>f.path)??[]))];
  const key=JSON.stringify([currentMission,item.mission.status,tasks.map(t=>[t.id,t.status,t.error,t.result?.summary]),names,item.grants.map(g=>g.status)]);
  if (lastDelivery===key) return;
  lastDelivery=key;
  const who=(t:Task)=>agents.find(a=>a.id===t.agentId)?.name || 'Agente';
  const failed=tasks.filter(t=>t.status==='failed' || t.status==='blocked' && t.error);
  const labels:Record<string,string>={done:'Concluída',running:'Em execução',blocked:'Bloqueada',failed:'Falhou',paused:'Pausada',queued:'Na fila',cancelled:'Cancelada'};
  const notice = [failed.length ? who(failed[0])+(failed[0].status==='failed'?' falhou':' aguarda') : MISSION_LABEL[item.mission.status],
    names.length ? names.length+' arquivo'+(names.length===1?'':'s') : '', 'Relatório'].filter(Boolean).join(' · ');
  summary.innerHTML='<button type="button" id="report-toggle" aria-controls="report-pane" aria-expanded="'+!$('#report-pane').hidden+'" class="'+(failed.length?'attention':'')+'"><span>'+esc(notice)+'</span><span aria-hidden="true">↗</span></button>';
  $('#report-toggle').onclick=()=>$('#report-pane').hidden?showDeliveryReport():closeReport();
  const diagnosis=failed.length || item.grants.some(g=>g.status==='pending') ? explainMission(tasks,item.grants) : '';
  const ordered=[...failed,...tasks.filter(t=>!failed.includes(t))];
  const taskRow=(t:Task)=>'<article class="result-row '+esc(t.status)+'"><b>'+esc(who(t))+' · '+esc(labels[t.status])+'</b><h4>'+esc(t.title)+'</h4>'+
      (t.error?'<p class="minus">'+esc(t.error)+'</p>':'')+(t.result?.summary?'<p>'+esc(t.result.summary)+'</p>':'')+'</article>';
  const earlier=item.tasks.slice(0,item.mission.turnStart??0);
  const scroll=panel.dataset.project===currentMission?panel.scrollTop:0;
  panel.dataset.project=currentMission;
  panel.innerHTML='<h3>'+esc(item.mission.title)+'</h3>'+(diagnosis?'<p class="diagnosis">'+esc(diagnosis)+'</p>':'')+
    (names.length?'<div class="report-files"><button class="small primary" id="download-zip">Baixar ZIP</button><b>Arquivos entregues</b><ul>'+names.map(n=>'<li>'+esc(n)+'</li>').join('')+'</ul></div>':'')+
    ordered.map(taskRow).join('')+(earlier.length?'<details><summary>Etapas anteriores ('+earlier.length+')</summary>'+earlier.map(taskRow).join('')+'</details>':'');
  panel.scrollTop=scroll;
  speechText=[item.mission.title,diagnosis,names.length?names.length+' arquivos entregues. '+names.join(', '):'',
    ...ordered.map(t=>[who(t),labels[t.status],t.title,t.error,t.result?.summary].filter(Boolean).join('. '))].filter(Boolean).join('. ');
  const download=$<HTMLButtonElement>('#download-zip');
  if (!download) return;
  download.onclick=async()=>{
    download.disabled=true;
    try {
      const {data}=await rpc<{data:string}>('exportMission',{missionId:item.mission.id});
      const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
      const href=URL.createObjectURL(new Blob([bytes],{type:'application/zip'}));
      const a=document.createElement('a');a.href=href;a.download='jlcon-'+item.mission.id+'.zip';document.body.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(href),60000);
    }catch(e){toast((e as Error).message);}finally{download.disabled=false;}
  };
}
async function renderManager() {
  renderDeliveries();
  const selectedProject=currentMission;
  const chat = await rpc<{ id: string; from: string; author: string; text: string; ts: string }[]>('managerChat', { missionId: currentMission || undefined, threadOnly:true });
  if (selectedProject!==currentMission) return;
  if (chat.length !== chatCount || chatMission !== currentMission) {
    chatCount = chat.length;
    chatMission = currentMission;
    const box = $('#chat');
    box.innerHTML = chat.length
      ? chat.map((m) => `<div class="msg ${m.from} ${/SIMULAD|SEM IA|sem IA/.test(m.text) ? 'sim' : ''}"><div class="who">${esc(m.author)} · ${new Date(m.ts).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})}</div>${esc(m.text)}</div>`).join('')
      : '<p class="note empty-chat">Escreva sua primeira missão para começar.</p>';
    $('.chat-stream').scrollTop = $('.chat-stream').scrollHeight;
  }
  const props = !currentMission ? [] : (await rpc<typeof pendingProps>('proposals', { missionId: currentMission || undefined })).filter((p) => p.status === 'pending');
  if (selectedProject!==currentMission) return;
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
  const options=(startingProject||!missions.length?'<option value="">Novo projeto</option>':'')+[...missions].reverse().map(m=>'<option value="'+esc(m.id)+'">'+esc(m.title)+'</option>').join('');
  if (sel.innerHTML!==options && document.activeElement!==sel) sel.innerHTML=options;
  if (document.activeElement!==sel) sel.value=currentMission;
  composeMode();
  const m = missions.find((x) => x.id === currentMission);
  const st = $('#mission-status');
  st.textContent = m ? ({running:'Em execução', paused:'Pausada', cancelled:'Cancelada', draft:'Rascunho', failed:'Falhou', done:'Concluída'}[m.status]) : '';
  $<HTMLButtonElement>('#btn-start').disabled=!m||!['draft','paused'].includes(m.status);
  $<HTMLButtonElement>('#btn-pause').disabled=m?.status!=='running';
  $<HTMLButtonElement>('#btn-cancel').disabled=!m||!['draft','running','paused'].includes(m.status);
  $<HTMLInputElement>('#max-par').disabled=!m||['done','cancelled'].includes(m.status);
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
      const verb = g.status === 'pending' ? 'pede' : 'tem';
      const what =
        g.scope === 'pc'
          ? `<b>acesso total ao PC</b> nesta missão (arquivos, rede, comandos e o desktop)`
          : g.scope === 'desktop'
            ? `<b>controle do desktop inteiro</b> nesta missão`
            : `controle do desktop em: <b>${g.windows.map(esc).join(', ')}</b>`;
      const head = `<b data-fg="${esc(a?.color)}">${esc(a?.name)}</b> ${verb} ${what} <span class="note">— ${esc(g.reason)}</span>`;
      const yes = g.scope === 'pc' || g.scope === 'desktop' ? 'Autorizar nesta missão' : 'Autorizar só estas janelas';
      const btns = g.status === 'pending' ? `<button class="primary small" data-g="${g.id}" data-d="granted">${yes}</button><button class="small" data-g="${g.id}" data-d="denied">Negar</button>` : `<button class="danger small" data-g="${g.id}" data-d="revoked">Revogar</button>`;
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
  const planTag = m.plan ? (m.plan.simulated ? (m.plan.executor === 'simulated' ? '<span class="plan-tag">PLANO SIMULADO · sem IA</span>' : '<span class="badge">divisão padrão da equipe</span>') : `<span class="badge">plano: ${esc(m.plan.planner)}</span>`) : '';
  return `<section class="floor"><div class="floor-head"><h2>Quem ficou com o quê — ${esc(m.title)}${planTag}</h2><span class="meta">${tasks.filter((t) => t.status === 'done').length}/${tasks.length} entregues · ${tasks.filter((t) => t.status === 'blocked').length} bloqueadas</span></div>
    <div class="tasks" data-scroll-key="tasks" role="region" aria-label="Tarefas e resultados da missão" tabindex="0"><table><tr><th>Tarefa</th><th>Responsável e motivo</th><th>Status</th><th>Resultado (diff)</th><th>Testes (rodados pela JL CON)</th><th>Ações</th></tr>${rows}</table></div>
    ${tasks.some((t) => t.status === 'done') ? '<button class="small" id="btn-conflicts">Checar conflitos entre entregas</button>' : ''}</section>`;
}

// Polling replaces the table nodes. Keep the reading position per floor, including after switching tabs.
const tablePositions = new Map<string, number>();
let tableMission = '';
let taskMarkup = '';
function visibleTables() {
  return document.querySelectorAll<HTMLElement>('#tab-building.on .side-pane.on [data-scroll-key]');
}
function rememberTablePositions() {
  visibleTables().forEach((el) => tablePositions.set(el.dataset.scrollKey!, el.scrollLeft));
}
function restoreTablePositions(focusedKey?: string) {
  visibleTables().forEach((el) => {
    const key = el.dataset.scrollKey!;
    el.scrollLeft = tablePositions.get(key) ?? 0;
    if (key === focusedKey && el !== document.activeElement) el.focus({ preventScroll: true });
  });
}

function renderFloors() {
  const focusedKey = (document.activeElement as HTMLElement | null)?.dataset.scrollKey;
  if (tableMission !== currentMission) {
    tablePositions.clear();
    tableMission = currentMission;
    taskMarkup = '';
  } else rememberTablePositions();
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
          <div data-scroll-key="live:${esc(floor)}" role="region" aria-label="Atividade ao vivo de ${esc(floor)}" tabindex="0"><h3>Atividade ao vivo</h3><table><tr><th>Agente</th><th>Status</th><th>Tarefa</th><th>Ativo</th><th>Espera</th><th>Última ação</th><th>Quando</th></tr>${live}</table></div>
          <div data-scroll-key="deliveries:${esc(floor)}" role="region" aria-label="Entregas de ${esc(floor)}" tabindex="0"><h3>Entregas (Git, testes e eventos verificados)</h3><table><tr><th>Agente</th><th>Tarefas</th><th>Testes</th><th>Arquivos</th><th>Linhas</th><th>Artefatos</th><th>Cliques reais</th></tr>${deliv}</table>
          <p class="note">Linhas vêm do diff — volume não é nota de qualidade. "—" = ainda não medido.</p></div>
        </div>
      </section>`;
    })
    .join('');
  paint($('#floors'));
  const next = missionSection(pr?.mission, tasks) || '<p class="note">Nenhuma tarefa nesta missão ainda.</p>';
  if (taskMarkup === next) {
    restoreTablePositions(focusedKey);
    return;
  }
  taskMarkup = next;
  const pane = $('#side-tasks');
  pane.innerHTML = next;
  paint(pane);
  restoreTablePositions(focusedKey);
  pane.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((b) => b.addEventListener('click', () => showDiff(b.dataset.diff!)));
  pane.querySelectorAll<HTMLButtonElement>('[data-apply]').forEach((b) =>
    b.addEventListener('click', () => confirm('Juntar esta entrega na branch main do repositório DESCARTÁVEL da missão? O seu projeto original não é tocado.') && act(() => rpc('applyTask', { id: b.dataset.apply }))),
  );
  pane.querySelector('#btn-conflicts')?.addEventListener('click', showConflicts);
  pane.querySelectorAll<HTMLButtonElement>('[data-focus]').forEach((b) => b.addEventListener('click', () => (focusAgent(b.dataset.focus!), void openAgent(b.dataset.focus!))));
}

// ───────── 3D headquarters ─────────
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** State of a character, derived only from orchestrator data (task status, sessions, proposals) — never from its story. */
function agentState(a: AgentProfile, tasks: Task[], missionId = currentMission): [HqState, string | undefined] {
  const m = missionId === currentMission ? metrics.find((x) => x.agentId === a.id) : undefined; // metrics are per selected mission
  const mine = tasks.filter((t) => t.agentId === a.id);
  const title = (id: string) => tasks.find((t) => t.id === id)?.title ?? 'outra tarefa';
  const prop = missionId === currentMission ? pendingProps.find((p) => p.fromAgentId === a.id) : undefined;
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
let hq: HQ | undefined;
let follow = false;
let lastStates = new Map<string, HqState>();
const followQueue: string[] = [];
let followUntil = 0;
let hqAgents: HqAgent[] = [];
// One floor per project (default) or one per AI. Kept on this computer; the choice only changes the drawing.
let floorMode: FloorMode = (localStorage.getItem('jlcon.floorMode') as FloorMode) === 'ia' ? 'ia' : DEFAULT_FLOOR_MODE;
let plan: BuildingPlan = { mode: floorMode, floors: [], seat: {} };
let navSig = '';

/** The 3D headquarters is the only view. Without WebGL the app explains it instead of drawing a lesser copy. */
function mountHq() {
  if (!HQ.supported()) {
    $('#hq').innerHTML = '<div class="hq-unsupported"><b>A sede 3D precisa de aceleração gráfica (WebGL).</b><p>Atualize o driver de vídeo ou ative a aceleração de hardware. As missões, o gerente e as integrações continuam funcionando no painel ao lado.</p></div>';
    return;
  }
  hq = new HQ($('#hq'));
  hq.onPick = (id) => (id === 'manager' ? showSide('manager') : void openAgent(id));
  hq.onView = markView;
}
const viewLog: string[] = [];
function markView(v: HqView) {
  viewLog.push(`${JSON.stringify(v)} @ ${(new Error().stack ?? '').split('\n').slice(2, 6).map((l) => l.trim()).join(' < ')}`);
  if (viewLog.length > 30) viewLog.shift();
  const key = v.mode === 'overview' ? 'overview' : v.floor;
  document.querySelectorAll<HTMLButtonElement>('.floor-nav button').forEach((b) => b.classList.toggle('on', b.dataset.view === key));
}
/** Tabs follow the building: "Visão geral", T, 01, 02, …, D. Rebuilt only when the floors change. */
function renderFloorNav() {
  const sig = JSON.stringify(plan.floors.map((f) => [f.key, f.short, f.name]));
  if (sig === navSig) return;
  navSig = sig;
  const work = plan.floors.filter((f) => f.kind === 'trabalho');
  const keyOf = (k: string) => (k === 'terreo' ? 'T' : k === 'direcao' ? 'D' : String(work.findIndex((f) => f.key === k) + 1));
  $('#floor-nav').innerHTML =
    `<button data-view="overview" title="Tecla 0 ou Esc">Visão geral</button>` +
    [...plan.floors]
      .reverse()
      .map((f) => {
        const k = keyOf(f.key);
        const tip = `${f.short} · ${f.name}${k.length === 1 && Number(k) <= 9 ? ` (tecla ${k})` : ''}`;
        return `<button data-view="${esc(f.key)}" title="${esc(tip)}">${esc(f.kind === 'trabalho' ? f.short : f.kind === 'terreo' ? 'Térreo' : 'Direção')}</button>`;
      })
      .join('');
  $('#floor-nav').querySelectorAll<HTMLButtonElement>('button').forEach((b) =>
    b.addEventListener('click', () => (b.dataset.view === 'overview' ? hq?.overview() : hq?.focusFloor(b.dataset.view!))),
  );
  if (hq) markView(hq.getView());
}
function floorByKey(key: string) {
  if (key === 't') return 'terreo';
  if (key === 'd') return 'direcao';
  const n = Number(key);
  return n >= 1 && n <= 9 ? plan.floors.filter((f) => f.kind === 'trabalho')[n - 1]?.key : undefined;
}
const modeSel = document.querySelector<HTMLSelectElement>('#floor-mode');
if (modeSel) {
  modeSel.value = floorMode;
  modeSel.addEventListener('change', () => {
    floorMode = modeSel.value === 'ia' ? 'ia' : 'projeto';
    localStorage.setItem('jlcon.floorMode', floorMode);
    renderOfficeView();
  });
}
$<HTMLInputElement>('#follow').addEventListener('change', (e) => ((follow = (e.target as HTMLInputElement).checked), (followUntil = 0)));

function focusAgent(id: string) {
  hq?.focusAgent(id);
}
function cycleAgent(dir: 1 | -1) {
  if (!hq) return;
  const v = hq.getView();
  const list = ['manager', ...hqAgents.filter((a) => v.mode !== 'floor' || a.floor === v.floor).map((a) => a.id)];
  const cur = v.mode === 'agent' ? list.indexOf(v.id) : -1;
  const next = list[(cur + dir + list.length) % list.length];
  hq.focusAgent(next);
  if (next !== 'manager') void openAgent(next);
}
document.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('[data-scroll-key]') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
  if (!hq || e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(t.tagName) || document.querySelector('dialog[open]')) return;
  if (e.key === '0' || e.key === 'Escape') hq.overview();
  else if (floorByKey(e.key.toLowerCase())) hq.focusFloor(floorByKey(e.key.toLowerCase())!);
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
  if (!follow || !hq || Date.now() < followUntil || !followQueue.length) return;
  const id = followQueue.shift()!;
  if (hq.focusAgent(id)) followUntil = Date.now() + 3500;
}

function renderOfficeView() {
  const pr = progress.find((p) => p.mission.id === currentMission);
  const tasks = pr?.tasks ?? [];
  const m = pr?.mission;
  // The building: one floor per project (or per AI), agents seated where their real work is, free ones in the Térreo.
  const allTasks = progress.flatMap((p) => p.tasks);
  const pending: Record<string, string[]> = {};
  for (const p of pendingProps) if (currentMission) pending[p.fromAgentId] = [currentMission];
  plan = planBuilding({ mode: floorMode, missions, tasks: allTasks, agents, pending });
  hq?.setBuilding(plan.floors);
  renderFloorNav();
  const now = Date.now();
  hqAgents = agents.map((a) => {
    const home = homeMission(a.id, allTasks, now, pending[a.id]);
    const seat = plan.seat[a.id] ?? 'terreo';
    const [state, bubble] = home && seat !== 'terreo' ? agentState(a, progress.find((p) => p.mission.id === home)?.tasks ?? [], home) : agentState(a, [], home ?? '');
    const mt = metrics.find((x) => x.agentId === a.id);
    return { id: a.id, name: a.name, role: a.role, color: a.color, look: lookFor(a), state, bubble, simulated: a.provider === 'simulated' || !!mt?.simulated, floor: seat, deskClicks: mt?.deskActions ?? 0 };
  });
  $('#hq-status').textContent = statusLine(plan, Object.fromEntries(hqAgents.map((a) => [a.id, a.state])));
  followTick(hqAgents);
  const simCount = hqAgents.filter((a) => a.simulated).length;
  $('#hq-sim').textContent = simCount ? `SIMULAÇÃO · ${simCount} agente(s) rodam o roteiro de teste, sem IA` + (m?.plan?.simulated ? ' · plano por regras' : '') : m?.plan?.simulated ? 'SIMULAÇÃO · plano por regras, sem IA' : '';
  $('#hq-sim').classList.toggle('hidden', !$('#hq-sim').textContent);
  const done = tasks.filter((t) => t.status === 'done').length;
  const running = tasks.filter((t) => t.status === 'running').length;
  const waiting = tasks.filter((t) => ['blocked', 'queued', 'paused'].includes(t.status)).length;
  const mgr: { state: 'working' | 'alert' | 'done' | 'idle'; board: string[]; bubble?: string; planLabel?: string } = !m
    ? { state: 'idle', board: ['Sem missão ainda', 'Escreva no chat ao lado →'], bubble: 'qual é a missão?' }
    : {
        state: pendingProps.length ? 'alert' : m.status === 'running' ? 'working' : m.status === 'done' ? 'done' : m.status === 'failed' ? 'alert' : 'idle',
        board: [short(m.title, 40), `${done}/${tasks.length} entregues`, `${running} trabalhando · ${waiting} esperando`],
        planLabel: m.plan?.simulated && m.plan.executor === 'simulated' ? 'PLANO SIMULADO · sem IA' : undefined,
        bubble: pendingProps.length ? `${pendingProps.length} decisão(ões) pendente(s)` : m.status === 'running' ? `coordenando ${tasks.length} tarefas` : m.status === 'done' ? 'relatório pronto' : m.status === 'failed' ? 'preciso da sua decisão' : undefined,
      };
  hq?.update({ ...mgr, board: [...mgr.board, m ? `${tasks.length} tarefas · ${new Set(tasks.map((t) => t.agentId)).size} responsáveis` : ''].filter(Boolean) }, hqAgents);
}

function seatLabel(agentId: string) {
  const f = plan.floors.find((x) => x.key === (plan.seat[agentId] ?? 'terreo'));
  return !f || f.kind === 'terreo' ? 'no Térreo (livre)' : `andar ${f.short} · ${f.name}`;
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
    ${t.result?.tests ? `<p><b>Testes (${esc(t.result.tests.command)}, rodados pela JL CON):</b> ${t.result.tests.count===0?'nenhum teste encontrado':t.result.tests.passed ? 'passou' : 'falhou'}</p><pre class="patch">${esc(t.result.tests.output.slice(-1500))}</pre>` : ''}
    ${t.result?.usage ? `<p class="note">Uso informado pelo provedor: ${esc(JSON.stringify(t.result.usage))}</p>` : '<p class="note">Uso: não informado pela integração.</p>'}
    <table><tr><th>Arquivo</th><th>+</th><th>−</th></tr>${d.diff.files.map((f) => `<tr><td>${esc(f.path)}</td><td class="num plus">${f.added}</td><td class="num minus">${f.removed}</td></tr>`).join('')}</table>
    <pre class="patch" data-git-patch>${colorPatch(d.diff.patch || '(sem diff)')}</pre>`;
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
  ['pc.full', 'acesso total ao PC (com Autonomia total)'],
  ['desk.full', 'controlar o desktop inteiro (com Autonomia total)'],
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
        ? `<ul class="desk-log">${desk.map((e) => `<li><b data-fg="${esc(a.color)}">${esc(a.name)}</b> ${e.action === 'click' ? 'clicou' : e.action === 'refused' ? '<span class="minus">foi impedido de clicar</span>' : '<span class="minus">tentou clicar (falhou)</span>'} em “${esc(e.data.target)}” na janela “${esc(e.data.window)}” <span class="note">${new Date(e.ts).toLocaleTimeString('pt-BR')} · via Deskcrew</span></li>`).join('')}</ul>`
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
    <div class="agent-head">${a ? `<span class="dot-c" data-bg="${esc(a.color)}"></span>` : ''}<div><h3>${a ? esc(a.name) : 'Novo subagente'}</h3><div class="note">${a ? `${esc(a.role)} · ${esc(seatLabel(a.id))}` : 'contratar para a sede'}</div></div>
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
    <label>Cor da roupa e da etiqueta</label><input name="color" type="color" value="${v('color', '#a3e635')}">
    <p class="note">${a ? 'Mudanças de aparência aparecem na sede enquanto você edita; só valem depois de Salvar.' : 'O personagem aparece na sede 3D assim que for contratado.'}</p>
    <details class="adv"><summary>Execução e permissões</summary>
    <div class="row2"><div><label>Provedor</label><select name="provider">${Object.keys(providerNames).filter((p) => p !== 'simulated' || a?.provider === p).map((p) => `<option ${a?.provider === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div><div><label>Modelo (opcional)</label><input name="model" value="${v('model')}"></div></div>
    <label>Equipe</label><input name="floor" value="${v('floor', 'Térreo')}">
    <label>Ferramentas permitidas</label><div class="tools">${TOOLS.map(([t, d]) => `<label title="${d}"><input type="checkbox" name="tool" value="${t}" ${a?.tools.includes(t as never) ? 'checked' : ''}> ${t}</label>`).join('')}</div>
    <p class="note">O controle do PC depende das autorizações da missão. Verifique as opções Autonomia total e Aceitar tudo.</p></details>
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
    const color = String(f.get('color') || '#a3e635');
    if (a && hq) {
      clearTimeout(livePreview);
      livePreview = setTimeout(() => hq!.preview(a.id, l, color), 120);
    }
  });
  form.dispatchEvent(new Event('input'));
  pane.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((b) => b.addEventListener('click', () => showDiff(b.dataset.diff!)));
  document.querySelector('#btn-desk')?.addEventListener('click', () => a && focusAgent(a.id));
  $('#btn-close-agent').addEventListener('click', () => {
    panelAgent = undefined;
    showSide('manager');
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const data: Record<string, unknown> = Object.fromEntries([...f.entries()].filter(([k]) => k !== 'tool' && !k.startsWith('look_')));
    data.tools = f.getAll('tool');
    data.look = readLook();
    if (!data.model) data.model = '';
    const r = await act(() => (a ? rpc<AgentProfile>('updateAgent', { id: a.id, patch: data }) : rpc<AgentProfile>('createAgent', data)));
    if (r) {
      toast(a ? 'Perfil salvo.' : 'Subagente contratado.');
      void openAgent(r.id);
    }
  });
}

let conn: ReturnType<typeof mountConnections> | undefined;

// ───────── "Aceitar tudo" (owner opt-in, off by default, one click to turn off) ─────────
let acceptAll: boolean | undefined;
function showAcceptAll(on: boolean) {
  const changed = acceptAll !== on;
  acceptAll = on;
  const b = $<HTMLButtonElement>('#btn-accept-all');
  b.textContent = on ? 'Aceitar tudo: LIGADO' : 'Aceitar tudo: desligado';
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
  $('#accept-banner').classList.toggle('hidden', !on);
  if (changed) conn?.setAuto(on);
}
async function setAcceptAll(on: boolean) {
  const msg = [
    'Ligar “Aceitar tudo”?',
    '',
    'A JL CON passa a aceitar sozinha:',
    '• reatribuir uma tarefa travada para outro agente com o mesmo papel e as mesmas permissões;',
    '• pedidos de controle das janelas indicadas pelo agente. Com Autonomia total ligada, TODAS as missões recebem acesso ao PC inteiro automaticamente;',
    '• buscar CLIs em todos os discos locais. O registro MCP exige uma confirmação separada em Integrações.',
    '',
    'Com Autonomia total, as permissões do seu usuário do Windows ficam disponíveis aos agentes, inclusive acesso a dados pessoais.',
    'Você desliga com um clique, e desligar revoga o controle de janelas concedido automaticamente.',
  ].join('\n');
  if (on && !confirm(msg)) return;
  const r = await act(() => rpc<{ autoApprove?: { enabled: boolean } }>('setAutoApprove', { enabled: on }));
  if (r) showAcceptAll(r.autoApprove?.enabled === true);
}
$('#btn-accept-all').addEventListener('click', () => void setAcceptAll(!acceptAll));
$('#btn-accept-off').addEventListener('click', () => void setAcceptAll(false));
async function initializeConnections() {
  const settings=await rpc<{setupPending:boolean;autoApprove:{enabled:boolean};autonomy:{enabled:boolean}}>('getSettings');
  showAcceptAll(settings.autoApprove.enabled);
  showAutonomy(settings.autonomy.enabled);
  if (settings.setupPending) {
    const dlg=$<HTMLDialogElement>('#welcome');
    dlg.oncancel=e=>e.preventDefault();
    dlg.showModal();
    const pc=await new Promise<boolean>(resolve=>{
      $('#setup-pc').onclick=()=>resolve(true);
      $('#setup-limited').onclick=()=>resolve(false);
    });
    dlg.close();
    if (pc) await setAutonomy(true);
    else if (autonomyOn) await setAutonomy(false);
    await rpc('finishSetup');
  }
  conn=mountConnections(rpc,toast);
  conn.setAuto(!!acceptAll);
}
void initializeConnections().catch(()=>toast('Não foi possível carregar as permissões. Reabra a JL CON.'));

// ───────── "Autonomia total" (owner opt-in, off by default; "Parar tudo" takes everything back) ─────────
let autonomyOn = false;
function showAutonomy(on: boolean) {
  autonomyOn = on;
  const b = $<HTMLButtonElement>('#btn-autonomy');
  b.textContent = on ? 'Autonomia total: LIGADA' : 'Autonomia total: desligada';
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
  $('#autonomy-banner').classList.toggle('hidden', !on);
}
async function setAutonomy(on: boolean) {
  const msg = [
    'Ligar “Autonomia total” para todos os agentes até você desligar?',
    acceptAll ? 'Atenção! “Aceitar tudo” está ligado. Esta missão e as próximas terão acesso ao PC sem outra confirmação.' : 'Autorize o agente no painel de cada missão.',
    'O Windows continua exigindo confirmação para ações de administrador.',
    '',
    'Os agentes passam a poder fazer tudo neste computador:',
    '• trabalhar fora da cópia da missão, usar a internet e rodar comandos sem a sandbox do Codex, do Claude e do Gemini;',
    '• controlar o desktop inteiro com o Deskcrew: abrir programas, clicar, digitar e ler qualquer janela;',
    '• o gerente decide sozinho: contrata agentes e passa tarefas travadas para outro, sem perguntar.',
    '',
    'Cada missão ainda pede a sua aprovação na primeira vez. Com “Aceitar tudo” ligado, ela é aprovada sozinha.',
    'Atenção: com acesso total, o agente roda como o seu usuário do Windows. Ele consegue ler qualquer arquivo seu,',
    'inclusive o cofre de chaves e os acessos da JL CON. Só ligue com IAs em que você confia.',
    'Tudo o que os agentes fazem pelo Deskcrew fica nos eventos (textos digitados aparecem só pelo tamanho).',
    '“Parar tudo” desliga na hora: devolve as permissões de antes, revoga as aprovações e pausa as missões que usavam o acesso.',
  ].join('\n');
  if (on && !confirm(msg)) return;
  const r = await act(() => rpc<{ autonomy?: { enabled: boolean } }>('setAutonomy', { enabled: on }));
  if (r) showAutonomy(r.autonomy?.enabled === true);
}
$('#btn-autonomy').addEventListener('click', () => void setAutonomy(!autonomyOn));
$('#btn-autonomy-off').addEventListener('click', () => void setAutonomy(false));

async function renderEvents() {
  if (!$('#tab-events').classList.contains('on')) return;
  const evs = await rpc<JlEvent[]>('events', { missionId: currentMission || undefined, limit: 200 });
  $('#events').innerHTML = evs
    .slice()
    .reverse()
    .map((e) => {
      const a = agents.find((x) => x.id === e.agentId);
      return `<div class="ev"><span class="k">${new Date(e.ts).toLocaleTimeString('pt-BR')}</span><span>${esc(e.kind)}${e.simulated ? ' <span class="badge sim">sim</span>' : ''}</span><span><b data-fg="${esc(a?.color)}">${esc(a?.name ?? '')}</b> ${esc(e.action)}</span><span class="note">${esc(JSON.stringify(e.data).slice(0, 220))}</span></div>`;
    })
    .join('');
  paint($('#events'));
}

async function refresh() {
  [agents, missions] = await Promise.all([rpc<AgentProfile[]>('listAgents'), rpc<Mission[]>('listMissions')]);
  tuning.render();
  if (!startingProject && (!currentMission || !missions.some(m=>m.id===currentMission))) currentMission = missions.at(-1)?.id ?? '';
  [metrics, progress] = await Promise.all([rpc<AgentMetrics[]>('metrics', { missionId: currentMission || undefined }), rpc<typeof progress>('progress', {})]);
  renderMissionBar();
  renderGrants();
  if (!$<HTMLDialogElement>('#diff').open) renderFloors();
  await renderManager();
  renderOfficeView();
  await renderEvents();
  if (panelAgent && $('#side-agent').classList.contains('on')) await renderAgentLive();
}

mountHq();
void refresh();
setInterval(() => void refresh().catch(() => {}), 1000);

// Read-only hooks for the automated UI tour (scripts drive real clicks; these only report what is on screen).
window.__jl = {
  view: () => hq?.getView(),
  viewLog: () => viewLog.slice(),
  flying: () => hq?.isFlying() ?? false,
  screenOf: (id: string) => hq?.screenOf(id),
  agents: () => hqAgents.map((a) => ({ id: a.id, name: a.name, state: a.state, floor: a.floor, simulated: a.simulated, bubble: a.bubble })),
  floors: () => plan.floors.map((f) => ({ key: f.key, short: f.short, name: f.name, kind: f.kind, level: f.level })),
  panel: () => ({ agent: panelAgent, visible: $('#side-agent').classList.contains('on'), text: $('#side-agent').innerText.slice(0, 600) }),
  record: async (ms: number) => {
    const blob = await hq!.record(ms);
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  },
};
