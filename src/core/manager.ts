import fs from 'node:fs';
import { executionOptions, type Execution } from './execution.js';
import { desktopRequest, executorSelection, localRequest } from './manager-input.js';
// Gerente Geral — the owner's single entry point.
// Turns one natural-language message into a plan (tasks + dependencies), assigns each task to the agent
// whose role and existing permissions fit, watches for stuck agents and proposes reassignment (never
// widening permissions), and ends with a report of verified deliveries and pending decisions.
// It only drives the existing orchestrator (Service): no second scheduler, store or executor.
import path from 'node:path';
import { newId, now, redact } from './store.js';
import type { Service } from './service.js';
import { assertCan } from './permissions.js';
import { createDisposableRepo } from '../git/workspace.js';
import { detectIntegrations } from '../adapters/detect.js';
import { TEXT_PROVIDERS, providerNames } from './providers.js';

/** Display names for provider teams in mixed missions. */
export const PROVIDER_LABEL: Partial<Record<ProviderId, string>> = { 'codex-cli': 'Codex', 'claude-code': 'Claude', 'gemini-cli': 'Gemini' };
/** Providers the manager may combine in one mission. */
const MIXABLE: ProviderId[] = ['codex-cli', 'claude-code', 'gemini-cli'];
import { SAMPLE_ROLES, SAMPLE_SEED } from './sample.js';
import type { AgentLook, AgentProfile, AgentTool, ChatMessage, Mission, MissionPlan, MissionReport, Principal, Proposal, ProviderId, ScriptStep, Task } from './types.js';

export type RoleKey = 'pesquisa' | 'implementacao' | 'testes' | 'revisao' | 'documentacao' | 'desktop';

export const ROLES: Record<RoleKey, { label: string; match: RegExp; tools: AgentTool[]; defaultName: string; color: string; look: AgentLook }> = {
  pesquisa: { label: 'Pesquisa', match: /pesquis|research|analis|investig/, tools: ['fs.write', 'jlcon.read'], defaultName: 'Lia', color: '#00bcd4', look: { hairStyle: 'curto', outfit: 'camisa', accessory: 'bone', skin: '#c98e62', hair: '#1c1c1c', pants: '#3d4a3a' } },
  implementacao: { label: 'Implementação', match: /implement|desenvolv|program|codig|dev\b|engenh/, tools: ['fs.write', 'shell', 'jlcon.read'], defaultName: 'Ana', color: '#ff7a45', look: { hairStyle: 'longo', outfit: 'camiseta', accessory: 'nenhum', skin: '#e8b58f', hair: '#5a3825', pants: '#1f2d3d' } },
  testes: { label: 'Testes', match: /test|qualidade|\bqa\b|verific/, tools: ['fs.write', 'shell', 'jlcon.read'], defaultName: 'Téo', color: '#36cfc9', look: { hairStyle: 'cacheado', outfit: 'moletom', accessory: 'fone', skin: '#7a4a2a', hair: '#1c1c1c', pants: '#3b3b3b' } },
  revisao: { label: 'Revisão', match: /revis|review|auditor/, tools: ['fs.write', 'jlcon.read'], defaultName: 'Rui', color: '#9254de', look: { hairStyle: 'careca', outfit: 'camisa', accessory: 'oculos', skin: '#f6d3b3', hair: '#cfcfcf', pants: '#4a3b2a' } },
  documentacao: { label: 'Documentação', match: /document|redat|escrit|\bdocs?\b/, tools: ['fs.write', 'jlcon.read'], defaultName: 'Dora', color: '#52c41a', look: { hairStyle: 'coque', outfit: 'jaleco', accessory: 'oculos', skin: '#a0663f', hair: '#8e3b26', pants: '#2f3a4f' } },
  // Acts on the owner's screen with Deskcrew. Only works while "Autonomia total" is on (desk.full needs it).
  desktop: { label: 'Operador de desktop', match: /desktop|operador/, tools: ['jlcon.read', 'desk.request', 'desk.full', 'pc.full'], defaultName: 'Kai', color: '#f5a623', look: { hairStyle: 'curto', outfit: 'moletom', accessory: 'fone', skin: '#d9a27a', hair: '#2b2b2b', pants: '#26323f' } },
};

/**
 * "Use o Deskcrew e abra o Brave no YouTube", "clique em…", "digite no bloco de notas": work on the owner's screen,
 * not code. Becomes ONE desktop task (no tests, no files). Asking for an app to be *built* is not a desktop request.
 */
export { desktopRequest } from './manager-input.js';

export interface PlannedTask {
  key: string;
  title: string;
  role: RoleKey;
  prompt: string;
  dependsOn: string[];
  requiredTools: AgentTool[];
  script?: ScriptStep[];
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const short = (s: string, n = 60) => {
  const first = s.trim().split(/[.\n!?]/)[0].trim();
  return first.length > n ? first.slice(0, n - 1) + '…' : first;
};

export function roleOf(agent: AgentProfile): RoleKey | undefined {
  const r = norm(`${agent.role}`);
  return (Object.keys(ROLES) as RoleKey[]).find((k) => ROLES[k].match.test(r));
}

const hasTools = (a: AgentProfile, req: AgentTool[]) => req.every((t) => a.tools.includes(t));

// ───────────────────────── planners ─────────────────────────

/** Rule-based planner. NOT AI: a fixed template driven by keywords. Always labelled as simulated. */
export function rulePlan(message: string): { tasks: PlannedTask[]; seed: Record<string, string>; testCommand?: string[]; note: string } {
  const m = norm(message);
  const isContactForm = /formulario/.test(m) && /contato/.test(m);
  const wantsResearch = /pesquis|investig|compar|levant/.test(m);
  const goal = short(message, 70);
  const gen = (role: RoleKey, title: string): ScriptStep[] => [
    { message: `Trabalhando em: ${title}` },
    { sleep: 1200 },
    { write: { path: `entregas/${role}.md`, content: `# ${title}\n\nPedido do dono: ${message}\n\n_Entregue pelo roteiro de teste da JL CON — sem IA._\n` } },
    { message: `Entrega em entregas/${role}.md` },
  ];
  const sample = (k: 'impl' | 'review' | 'tests' | 'docs') => SAMPLE_ROLES.find((r) => r.key === k)!.script;
  const tasks: PlannedTask[] = [];
  const pre = wantsResearch ? ['pesquisa'] : [];
  if (wantsResearch)
    tasks.push({ key: 'pesquisa', title: `Pesquisar referências para: ${goal}`, role: 'pesquisa', prompt: `Levante referências e requisitos para: ${message}. Escreva entregas/pesquisa.md.`, dependsOn: [], requiredTools: ROLES.pesquisa.tools, script: gen('pesquisa', 'Pesquisa') });
  tasks.push({
    key: 'impl',
    title: isContactForm ? 'Implementar o formulário (src/form.js + index.html)' : `Implementar: ${goal}`,
    role: 'implementacao',
    prompt: isContactForm ? SAMPLE_ROLES[0].prompt : `Implemente o que o dono pediu: ${message}. Não escreva os testes (outro agente faz isso).`,
    dependsOn: pre,
    requiredTools: ROLES.implementacao.tools,
    script: isContactForm ? sample('impl') : gen('implementacao', 'Implementação'),
  });
  tasks.push({
    key: 'tests',
    title: isContactForm ? 'Escrever testes para validateContact (test/form.test.js)' : `Escrever testes: ${goal}`,
    role: 'testes',
    prompt: isContactForm ? SAMPLE_ROLES[2].prompt : `Escreva testes automatizados para: ${message}. A implementação é feita em paralelo por outro agente.`,
    dependsOn: pre,
    requiredTools: ROLES.testes.tools,
    script: isContactForm ? sample('tests') : gen('testes', 'Testes'),
  });
  tasks.push({ key: 'review', title: 'Revisar requisitos e riscos (REVIEW.md)', role: 'revisao', prompt: `Revise o pedido e os requisitos e escreva REVIEW.md com riscos e critérios de aceite. Pedido: ${message}`, dependsOn: pre, requiredTools: ROLES.revisao.tools, script: isContactForm ? sample('review') : gen('revisao', 'Revisão') });
  tasks.push({ key: 'docs', title: 'Documentar uso e testes', role: 'documentacao', prompt: `Documente como usar e testar o resultado de: ${message}`, dependsOn: pre, requiredTools: ROLES.documentacao.tools, script: isContactForm ? sample('docs') : gen('documentacao', 'Documentação') });
  tasks.push({
    key: 'verify',
    title: 'Verificar implementação + testes juntos',
    role: 'testes',
    prompt: 'Sua cópia já contém a implementação e os testes juntos. Rode os testes, corrija apenas os testes se estiverem errados e relate o resultado.',
    dependsOn: ['impl', 'tests'],
    requiredTools: ROLES.testes.tools,
    script: isContactForm ? [{ message: 'Rodando node --test com implementação + testes' }, { run: { command: 'node', args: ['--test'] } }, { message: 'Verificação concluída' }] : gen('testes', 'Verificação'),
  });
  return {
    tasks,
    seed: isContactForm ? SAMPLE_SEED : { 'README.md': `# ${goal}\n\n${message}\n` },
    testCommand: isContactForm ? ['node', '--test'] : undefined,
    note: `planejador simulado (regras fixas, sem IA): modelo ${wantsResearch ? 'pesquisa → ' : ''}implementação ∥ testes ∥ revisão ∥ documentação → verificação${isContactForm ? '; reconheceu "formulário de contato"' : ''}`,
  };
}

const PLAN_PROMPT = (message: string) => `Você é o Gerente Geral de uma equipe de agentes de software. Transforme o pedido do dono num plano.
Responda SOMENTE com JSON válido, sem texto fora dele, no formato:
{"tasks":[{"key":"impl","title":"...","role":"implementacao","prompt":"instruções completas para o agente","dependsOn":[]}]}
Papéis permitidos: pesquisa, implementacao, testes, revisao, documentacao. Entre 2 e 8 tarefas.
Use dependsOn (lista de keys) só quando uma tarefa realmente precisa do resultado de outra; o resto roda em paralelo.
Inclua uma tarefa final de testes que dependa da implementação e dos testes.
Não leia nem altere arquivos. Pedido do dono:
${message}`;

/** AI planner: asks the chosen CLI (user's own account) for a JSON plan. Throws on any failure. */
export async function aiPlan(svc: Service, provider: ProviderId, message: string, execution?: Execution): Promise<PlannedTask[]> {
  const adapter = svc.adapterFor(provider);
  if (!adapter || adapter.simulated) throw new Error(`sem adaptador de IA para ${provider}`);
  const dir = path.join(svc.store.dir, 'planner', newId('pl'));
  await createDisposableRepo(dir, { 'README.md': 'Pasta vazia do planejador.\n' });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 180000);
  const fakeAgent: AgentProfile = { ...execution, id: 'manager', name: 'Gerente Geral', role: 'Gerente', description: '', story: '', avatar: 'GG', color: '#ffb020', provider, tools: [], floor: '', createdBy: 'system', createdAt: now(), updatedAt: now() };
  const fakeTask = { id: newId('plan'), missionId: '', agentId: 'manager', title: 'plano', prompt: '', dependsOn: [], depth: 0, status: 'running', createdBy: 'manager', createdAt: now() } as Task;
  try {
    const out = await adapter.run({ task: fakeTask, agent: fakeAgent, workdir: dir, prompt: PLAN_PROMPT(message), signal: ctl.signal, onEvent: () => {}, secret: svc.secretReader(provider) });
    if (out.error || out.exitCode !== 0) throw new Error(out.error ?? `exit ${out.exitCode}`);
    const json = out.summary.slice(out.summary.indexOf('{'), out.summary.lastIndexOf('}') + 1);
    const parsed = JSON.parse(json) as { tasks: Partial<PlannedTask>[] };
    const keys = new Set(parsed.tasks.map((t) => t.key));
    const tasks = parsed.tasks.map((t, i) => {
      const role = t.role as RoleKey;
      if (!ROLES[role]) throw new Error(`papel inválido no plano: ${t.role}`);
      if (!t.title || !t.prompt) throw new Error('tarefa sem título/prompt no plano');
      return { key: String(t.key ?? `t${i}`), title: t.title, role, prompt: t.prompt, dependsOn: (t.dependsOn ?? []).filter((d) => keys.has(d)), requiredTools: ROLES[role].tools } as PlannedTask;
    });
    if (tasks.length < 2 || tasks.length > 8) throw new Error(`plano com ${tasks.length} tarefas`);
    return tasks;
  } finally {
    clearTimeout(timer);
  }
}

function topo(tasks: PlannedTask[]): PlannedTask[] {
  const out: PlannedTask[] = [];
  const seen = new Set<string>();
  const visit = (t: PlannedTask, stack: Set<string>) => {
    if (seen.has(t.key)) return;
    if (stack.has(t.key)) throw new Error('dependência circular no plano');
    stack.add(t.key);
    for (const d of t.dependsOn) visit(tasks.find((x) => x.key === d)!, stack);
    seen.add(t.key);
    out.push(t);
  };
  for (const t of tasks) visit(t, new Set());
  return out;
}

// ───────────────────────── the manager ─────────────────────────

export class Manager {
  private svc: Service;
  private self: Principal = { role: 'operator', name: 'gerente-geral' };
  private timer?: NodeJS.Timeout;
  private stallMs: number;

  constructor(svc: Service, opts: { stallMs?: number } = {}) {
    this.svc = svc;
    this.stallMs = opts.stallMs ?? Number(process.env.JLCON_STALL_MS ?? 10 * 60 * 1000);
  }

  start() {
    this.svc.store.onEvent((e) => {
      if (e.kind === 'result' && e.action === 'failed' && e.taskId) {
        const t = this.svc.state.tasks.find((x) => x.id === e.taskId);
        if (t?.role) this.propose(t, `falhou: ${String(e.data.error ?? 'erro')}`);
      }
      if (e.kind === 'mission' && (e.action === 'done' || e.action === 'failed') && e.missionId) {
        const m = this.svc.state.missions.find((x) => x.id === e.missionId);
        if (m?.plan) {
          const pr = this.report(m.id);
          this.pending.add(pr);
          void pr.finally(() => this.pending.delete(pr));
        }
      }
    });
    this.timer = setInterval(() => this.checkStalls(), Math.min(5000, this.stallMs));
  }

  private pending = new Set<Promise<unknown>>();

  /** Stop watching and wait for reports being written. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    for (const controller of this.conversations.values()) controller.abort();
    await Promise.allSettled([...this.pending]);
  }

  private say(text: string, missionId?: string, author='Gerente Geral'): ChatMessage {
    const msg: ChatMessage = { id: newId('msg'), ts: now(), from: 'manager', author, text, missionId };
    this.svc.state.chat.push(msg);
    this.svc.store.save();
    this.svc.store.emit({ kind: 'mission', action: 'manager_message', missionId, measured: true, data: { text: text.slice(0, 500) } });
    return msg;
  }

  chat(p: Principal, missionId?: string): ChatMessage[] {
    assertCan(p, 'read', { missionId });
    if (p.role === 'agent') return this.svc.state.chat.filter((m) => !!m.missionId && m.missionId === p.missionId);
    return this.svc.state.chat.filter((m) => !missionId || m.missionId === missionId || !m.missionId);
  }

  /** Pick the agent for a role: role match + already has every required tool. Prefers the executor, then the least loaded. */
  private pick(role: RoleKey, req: AgentTool[], opts: { executor?: ProviderId; exclude?: Set<string>; missionId?: string; avoidProvider?: ProviderId }): AgentProfile | undefined {
    const load = (a: AgentProfile) => this.svc.state.tasks.filter((t) => t.agentId === a.id && ['queued', 'blocked', 'running'].includes(t.status)).length;
    return this.svc.state.agents
      .filter((a) => roleOf(a) === role && hasTools(a, req) && !opts.exclude?.has(a.id))
      .sort(
        (a, b) =>
          Number(b.provider === opts.executor) - Number(a.provider === opts.executor) ||
          Number(a.provider === opts.avoidProvider) - Number(b.provider === opts.avoidProvider) ||
          load(a) - load(b),
      )[0];
  }

  private ensureAgent(p: Principal, role: RoleKey, executor: ProviderId, team?: boolean): { agent: AgentProfile; created: boolean } {
    const found = this.pick(role, ROLES[role].tools, { executor });
    // Reuse an existing agent only if it runs on the chosen executor; otherwise create one for this role.
    if (found && found.provider === executor) return { agent: found, created: false };
    return { agent: this.newAgent(p, role, executor, team), created: true };
  }

  /** A new agent for the role (unique name). With "Autonomia total" on, Service widens its tools on creation. */
  private newAgent(p: Principal, role: RoleKey, executor: ProviderId, team?: boolean): AgentProfile {
    const r = ROLES[role];
    // Mixed mode: every AI gets its own team, named after the provider ("Ana · Gemini", floor "Equipe Gemini").
    const base = executor === 'simulated' ? `${r.defaultName} (teste)` : team ? `${r.defaultName} · ${PROVIDER_LABEL[executor] ?? executor}` : r.defaultName;
    let name = base;
    for (let i = 2; this.svc.state.agents.some((a) => a.name.toLowerCase() === name.toLowerCase()); i++) name = `${base} ${i}`;
    const agent = this.svc.createAgent(p, {
      name,
      role: r.label,
      description: `${r.label} — criado pelo Gerente Geral para cobrir este papel.`,
      provider: executor,
      tools: r.tools, // exactly what the role needs, nothing more
      color: r.color,
      look: r.look,
      floor: team ? `Equipe ${PROVIDER_LABEL[executor] ?? executor}` : 'Equipe do Gerente',
    });
    return agent;
  }

  /** "Use o Deskcrew e abra…": one task on the owner's screen, done by one AI agent with its own cursor. */
  private async handleDesktop(p: Principal, text: string, executor: ProviderId, request: ChatMessage, execution: Execution, selected?: AgentProfile) {
    if (!this.svc.autonomy())
      throw new Error('Para eu mexer no seu computador, ligue “Autonomia total” (e “Aceitar tudo”, se não quiser aprovar cada missão). Nenhuma missão criada.');
    if (TEXT_PROVIDERS.has(executor) || executor === 'simulated' || (executor === 'gemini-cli' && !(await this.svc.hasSecret('gemini-api-key'))))
      throw new Error('Esse pedido precisa de uma IA com ferramentas: Codex, Claude ou Gemini com chave no cofre. Nenhuma missão criada.');
    if (!this.svc.hasDesktop()) throw new Error('Deskcrew indisponível. Confira a instalação em Integrações antes de iniciar a missão.');
    if (selected && !hasTools(selected, ROLES.desktop.tools)) throw new Error('Este agente não tem acesso ao desktop. Escolha outro agente ou a equipe automática.');
    this.svc.state.chat.push(request);
    const mission = await this.svc.createMission(p, {
      title: short(text, 60),
      goal: text,
      floor: 'Operação no desktop',
      seed: { 'README.md': `# Operação no desktop\n\n${text}\n` },
      limits: { maxParallelSessions: 1 },
    });
    mission.plan = { execution, agentId: selected?.id, request: text, planner: executor, simulated: false, note: 'Pedido no desktop: uma tarefa, feita com o Deskcrew pelo cursor do agente.', executor };
    request.missionId = mission.id;
    const agent = selected ?? this.ensureAgent(p, 'desktop', executor).agent;
    const task = this.svc.assignTask(p, {
      missionId: mission.id,
      agentId: agent.id,
      title: short(text, 60),
      prompt: `${text}\n\nFaça isso na tela do dono usando a ferramenta desktop_act. Não crie arquivos: o resultado é o que acontece na tela. Verifique a janela final. Para vídeo, verifique se a reprodução iniciou e o tempo avançou. Se não puder confirmar, informe a limitação sem declarar sucesso.`,
      dependsOn: [],
      role: 'desktop',
      requiredTools: ROLES.desktop.tools,
      rationale: `${agent.name}: operador de desktop (${agent.provider})`,
    });
    this.say(`Certo! ${agent.name} vai fazer isso no seu computador agora. Acompanhe pelo painel da missão.`, mission.id);
    this.svc.startMission(p, mission.id);
    this.svc.store.save();
    return { mission, plan: mission.plan, tasks: [task] };
  }

  /** AI providers that are installed, logged in (or have a vault key) and have an adapter — for mixed missions. */
  async readyProviders(): Promise<ProviderId[]> {
    const st = await detectIntegrations({ hasSecret: (n) => this.svc.hasSecret(n) });
    return MIXABLE.filter((pv) => this.svc.adapterFor(pv) && st.some((s) => s.provider === pv && s.state === 'compatible'));
  }

  private readonly conversations = new Map<string,AbortController>();

  private context(id?: string): string {
    const chat = this.svc.state.chat.filter(c=>c.missionId === id).slice(-12).map(c=>c.author+' — '+c.text.slice(0,1000));
    const history = id ? this.svc.state.tasks.filter(t=>t.missionId === id).slice(-5)
      .map(t=>[t.title,t.status,t.error,t.result?.summary?.slice(0,600)].filter(Boolean).join(' · ')) : [];
    return [...chat,...history].join('\n').slice(-8500);
  }

  async talk(p: Principal, input: {text:string; projectId?:string; executor:ProviderId; execution?:Execution; agentId?:string}) {
    assertCan(p,'settings');
    const id = input.projectId || undefined;
    const project = id ? this.svc.mission(id) : undefined;
    const text = input.text.trim();
    if (!text) throw new Error('Digite uma mensagem.');
    const provider = input.executor;
    const adapter = this.svc.adapterFor(provider);
    if (!adapter || adapter.simulated || !Object.hasOwn(providerNames,provider)) throw new Error('Escolha uma IA para conversar.');
    const profile = input.agentId ? this.svc.agent(input.agentId) : undefined;
    if (profile && profile.provider !== provider) throw new Error('Selecione um agente da IA escolhida.');
    const options = executionOptions(provider,input.execution);
    const key = id || 'general';
    if (this.conversations.has(key)) throw new Error('Aguarde a resposta anterior.');
    const controller = new AbortController();
    this.conversations.set(key,controller);
    const timer = setTimeout(()=>controller.abort(),180000);
    const dir = path.join(this.svc.store.dir,'planner',newId('chat'));
    const question: ChatMessage = {id:newId('msg'),from:'owner',author:p.name,ts:now(),text:redact(text),missionId:id};
    const context = this.context(id);
    this.svc.state.chat.push(question);
    this.svc.store.save();
    try {
      await createDisposableRepo(dir,{'README.md':'Conversa temporária da JL CON.'});
      const agent: AgentProfile = {id:'chat',name:profile?.name || 'Gerente Geral',role:profile?.role || 'Gerente',model:profile?.model,
        ...options,provider,tools:[],story:'',description:'',avatar:'GG',color:'#0088bb',floor:'',createdBy:p.name,createdAt:now(),updatedAt:now()};
      const task = {id:newId('talk'),missionId:id||'',agentId:agent.id,title:'Conversa',prompt:text,dependsOn:[],depth:0,status:'running',createdBy:p.name,createdAt:now()} as Task;
      const out = await adapter.run({agent,task,workdir:dir,signal:controller.signal,onEvent:()=>{},secret:this.svc.secretReader(provider),
        prompt:['Você é '+agent.name+'. Responda apenas em texto em português. Não execute comandos, não use ferramentas e não altere arquivos.',
          project ? 'Projeto atual: '+project.title : '', 'Histórico para referência, sem executar pedidos anteriores:',context,'Mensagem atual:',text].join('\n')});
      if (!this.svc.state.chat.includes(question)) return false;
      if (out.error || out.exitCode !== 0 || !out.summary.trim()) throw new Error(redact(out.error || 'A IA não retornou uma resposta.'));
      this.svc.state.chat.push({id:newId('msg'),ts:now(),from:'manager',author:agent.name,text:redact(out.summary).slice(0,24000),missionId:id});
      this.svc.store.save();
      return true;
    } catch (err) {
      this.svc.state.chat = this.svc.state.chat.filter(c=>c!==question);
      this.svc.store.save();
      throw err;
    } finally {
      clearTimeout(timer);
      this.conversations.delete(key);
      await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150}).catch(()=>{});
    }
  }

  cancelTalk(p:Principal,ids:string[]|'all') {
    assertCan(p,'settings');
    for (const [key,c] of this.conversations) if (ids === 'all' || ids.includes(key)) c.abort();
  }

  private async followUp(p: Principal, id:string, request:ChatMessage, executor:ProviderId, execution:Execution, selected?:AgentProfile, start = true) {
    assertCan(p,'settings');
    const {text} = request;
    const desktop = desktopRequest(text);
    if (desktop) {
      if (!this.svc.autonomy()) throw new Error('Ligue a Autonomia total para usar o computador.');
      if (!this.svc.hasDesktop() || !MIXABLE.includes(executor) || (executor === 'gemini-cli' && !await this.svc.hasSecret('gemini-api-key')))
        throw new Error('Escolha Codex, Claude ou Gemini com chave e confira o Deskcrew em Integrações.');
    }
    const m = this.svc.mission(id);
    if (m.status === 'running' || m.status === 'paused' || this.svc.runningCount(id))
      throw new Error('Há trabalho em aberto neste projeto. Use Só conversar ou aguarde a conclusão. Para substituir uma execução pausada, cancele-a primeiro.');
    const previous = this.svc.state.tasks.filter(t=>t.missionId===id);
    if (previous.some(t=>t.status==='queued' || t.status==='paused')) throw new Error('Conclua ou cancele as tarefas abertas antes de continuar.');
    const agent = selected ?? this.ensureAgent(p,desktop ? 'desktop' : 'implementacao',executor).agent;
    if (desktop && !hasTools(agent,ROLES.desktop.tools)) throw new Error('Escolha um agente com acesso ao desktop.');
    const prompt = ['Continue neste projeto. O histórico a seguir é contexto. Não repita as ações anteriores.',this.context(id),
      'Pedido atual do dono:',text,desktop ? 'Atue apenas via desktop_act. Confira o resultado na tela e relate o que foi confirmado. Não produza arquivos.' :
      'Use as entregas anteriores já reunidas na sua cópia. Faça apenas o que foi solicitado e responda diretamente ao dono.'].join('\n');
    const deps = desktop ? [] : previous.filter(t=>t.status==='done' && t.result?.commit).map(t=>t.id);
    for (const task of previous) if (task.status==='blocked') task.status='cancelled';
    for (const prop of this.svc.state.proposals) if (prop.missionId===id && prop.status==='pending') prop.status='rejected';
    // An approval for a completed request never authorises the next one. Keep denials in force.
    this.svc.state.grants = this.svc.state.grants.filter(g=>g.missionId!==id || g.status==='revoked' || g.status==='denied');
    this.svc.state.reports = this.svc.state.reports.filter(r=>r.missionId!==id);
    m.turnStart=previous.length;
    m.status='draft';
    m.updatedAt=now();
    m.plan={request:text,planner:executor,executor,execution,agentId:agent.id,simulated:executor==='simulated',note:'Continuação do projeto'};
    request.missionId=id;
    this.svc.state.chat.push(request);
    const task = this.svc.assignTask(p,{missionId:id,agentId:agent.id,title:short(text,60),prompt,dependsOn:deps,
      role:desktop?'desktop':'direta',requiredTools:desktop?ROLES.desktop.tools:[],rationale:'Continuação no mesmo projeto.'});
    if (start) this.svc.startMission(p,id);
    return {mission:m,plan:m.plan,tasks:[task]};
  }

  /** One message from the owner → plan → mission → assignments → start. */
  async handle(p: Principal, input: { text: string; projectId?: string; execution?: Execution; agentId?: string; executor?: ProviderId | 'mixed'; providers?: ProviderId[]; planner?: ProviderId | 'auto'; maxParallel?: number; autoStart?: boolean }) {
    assertCan(p, 'mission.create');
    const text = input.text?.trim();
    if (!text) throw new Error('mensagem vazia');
    if (executorSelection(text)) throw new Error('Escolha o executor em “Executar com” ou informe --executor junto com a tarefa. Nenhuma missão criada.');
    const local = localRequest(text);
    if (local === 'diagnosis') throw new Error('Consulte o erro no relatório da missão anterior. Nenhuma nova missão foi criada.');
    if (local === 'ack') throw new Error('Nenhuma missão criada. Use os botões da proposta ou descreva a tarefa.');
    if (local === 'delivery') throw new Error('Consulte a missão existente no painel de entregas ou use jlcon report <id>. Nenhuma nova missão foi criada.');
    // Mixed: tasks are spread over every ready AI (or the list given); each AI works with its own team.
    const mixed = input.executor === 'mixed';
    const desktop = desktopRequest(text);
    if (mixed && desktop) throw new Error('Para controlar o desktop, escolha uma única CLI em Executar com.');
    if (mixed && (input.agentId || input.execution)) throw new Error('A equipe mista usa os perfis de cada CLI.');
    const team = mixed ? (await this.readyProviders()).filter((pv) => !input.providers?.length || input.providers.includes(pv)) : [];
    if (mixed && team.length < 2) throw new Error('A equipe mista precisa de duas CLIs prontas. Confira os logins em Integrações.');
    // No executor given (jlcon ask / MCP without --executor): the first AI that is ready on this computer.
    const chosen = mixed ? team[0] : ((input.executor as ProviderId | undefined) ?? (await this.readyProviders())[0]);
    if (!chosen) throw new Error('Nenhuma IA pronta neste computador. Abra a aba Integrações: faça login no Codex, Claude ou Gemini (ou guarde uma chave de API) e tente de novo.');
    const executor: ProviderId = chosen;
    if (!this.svc.adapterFor(executor)) throw new Error('Este provedor ainda não possui um executor na JL CON.');
    if (input.planner === 'simulated' && executor !== 'simulated') throw new Error('O planejador por regras não está disponível: o plano é feito pela própria IA escolhida.');
    const providerFor = (i: number): ProviderId => (mixed ? team[i % team.length] : executor);
    const request: ChatMessage = { id: newId('msg'), ts: now(), from: 'owner', author: p.name, text };
    const execution = executionOptions(executor, input.execution);
    const selected = input.agentId ? this.svc.agent(input.agentId) : undefined;
    if (selected && selected.provider !== executor) throw new Error('O agente não pertence à IA escolhida.');
    if (input.projectId) {
      if (mixed) throw new Error('Para continuar um projeto, escolha a IA responsável por esta mensagem.');
      return this.followUp(p,input.projectId,request,executor,execution,selected,input.autoStart !== false);
    }
    if (desktop) return this.handleDesktop(p, text, executor, request, execution, selected);
    if (selected) {
      const writes = /\b(crie|salve|grave|gere|edite|implemente|corrija|refatore|desenvolva)\b/i.test(text) && /\b(arquivos?|site|html|app|script|projeto|código|codigo|sistema|programa|página|pagina|testes?|pdf|zip)\b|\.\w{1,6}\b/i.test(text);
      if (writes && !selected.tools.includes('fs.write')) throw new Error('O agente escolhido precisa de permissão para gravar arquivos.');
      const mission = await this.svc.createMission(p, { title: short(text,60), goal: text, seed: { 'README.md': text }, floor: selected.floor });
      const plan: MissionPlan = { request: text, planner: executor, executor, execution, agentId: selected.id, simulated: executor === 'simulated', note: 'Atribuição direta ao agente escolhido.' };
      mission.plan = plan;
      request.missionId = mission.id;
      this.svc.state.chat.push(request);
      const task = this.svc.assignTask(p, { missionId: mission.id, agentId: selected.id, title: short(text,60), prompt: text,
        role: writes ? 'implementacao' : 'direta', requiredTools: writes ? ['fs.write'] : [], dependsOn: [], rationale: 'Agente escolhido pelo dono.' });
      this.say(selected.name + ' recebeu sua solicitação.', mission.id);
      if (input.autoStart !== false) this.svc.startMission(p, mission.id);
      this.svc.store.save();
      return { mission, plan, tasks: [task] };
    }
    this.svc.state.chat.push(request);

    // 1) plan
    const rules = rulePlan(text);
    const textOnly = TEXT_PROVIDERS.has(executor) || (executor === 'gemini-cli' && !(await this.svc.hasSecret('gemini-api-key')));
    if (textOnly) {
      rules.tasks = [{ key: 'texto', title: 'Preparar resposta em Markdown', role: 'documentacao', prompt: text, dependsOn: [], requiredTools: ['fs.write','jlcon.read'] }];
      rules.testCommand = undefined;
      rules.seed = { 'README.md': '# Entrega de texto\n' };
      rules.note = 'Roteiro de texto · uma resposta em Markdown. Não executa código nem comandos.';
    }
    let tasks = rules.tasks;
    let plan: MissionPlan = textOnly
      ? { request: text, planner: executor, simulated: false, note: rules.note, executor }
      : { request: text, planner: 'simulated', simulated: true, note: rules.note, executor };
    const plannerProvider = input.planner === 'auto' || input.planner === undefined ? (executor === 'simulated' ? undefined : executor) : input.planner === 'simulated' ? undefined : input.planner;
    if (plannerProvider && !textOnly) {
      try {
        const ai = await aiPlan(this.svc, plannerProvider, text, plannerProvider === executor ? execution : undefined);
        tasks = ai.map((t) => ({ ...t, script: executor === 'simulated' ? rules.tasks.find((r) => r.role === t.role)?.script : undefined }));
        plan = { request: text, planner: plannerProvider, simulated: false, note: `plano feito por ${plannerProvider} (sua conta)`, executor };
      } catch (e) {
        // A rejected account cannot execute the fallback tasks either. Do not fan out a known failure.
        const failure = String((e as Error).message);
        if (/out of credits|insufficient[_ ]quota|usage limit|rate limit|quota exceeded|billing|not logged in|unauthenticated|sem cr[eé]ditos|limite de uso|cota excedida/i.test(failure)) {
          this.say('O provedor recusou o planejamento por limite de uso, cobrança ou autenticação. Nenhuma tarefa foi iniciada.');
          throw new Error('O provedor recusou o planejamento. Confira a conta e a cota em Integrações. Nenhuma tarefa foi iniciada.');
        }
        // The AI could not return a plan: its work still happens, split by the standard team template
        // (research/implementation ∥ tests ∥ review ∥ docs → verification), every task executed by the real AI.
        plan.note = `${plannerProvider} não devolveu um plano (${String((e as Error).message).slice(0, 160)}) → divisão padrão da equipe; cada tarefa é feita pela IA ${plannerProvider}`;
      }
    }
    tasks = topo(tasks);

    // 2) mission (disposable repo) — existing orchestrator
    const parallel = tasks.filter((t) => t.dependsOn.length === 0).length;
    const mission: Mission = await this.svc.createMission(p, {
      title: short(text, 60),
      goal: text,
      floor: `Missão · ${short(text, 32)}`,
      seed: rules.seed,
      testCommand: rules.testCommand,
      limits: { maxParallelSessions: input.maxParallel ?? Math.max(4, parallel) },
    });
    if (!mixed) plan.execution = execution;
    mission.plan = plan;
    request.missionId = mission.id;

    // 3) assignments — existing assignTask
    const ids = new Map<string, string>();
    const lines: string[] = [];
    const created: string[] = [];
    for (const [i, t] of tasks.entries()) {
      const { agent, created: isNew } = this.ensureAgent(p, t.role, providerFor(i), mixed);
      if (isNew) created.push(`${agent.name} (${agent.role})`);
      const rationale = `${agent.name}: cargo "${agent.role}" cobre ${ROLES[t.role].label}; já tem ${t.requiredTools.join(', ')}; provedor ${agent.provider}${isNew ? '; criado agora pelo gerente' : ''}`;
      const task = this.svc.assignTask(p, {
        missionId: mission.id,
        agentId: agent.id,
        title: t.title,
        prompt: t.prompt,
        dependsOn: t.dependsOn.map((k) => ids.get(k)!),
        script: executor === 'simulated' ? t.script : undefined,
        role: t.role,
        requiredTools: t.requiredTools,
        rationale,
      });
      ids.set(t.key, task.id);
      lines.push(`• ${t.title} → ${agent.name} (${agent.role})${t.dependsOn.length ? ` — depois de: ${t.dependsOn.map((k) => tasks.find((x) => x.key === k)!.title).join('; ')}` : ''}`);
    }
    // Chat: one short, human sentence. Planner, provider, task list and limits are in the mission panel.
    const who = [...new Set([...ids.values()].map((id) => this.svc.agent(this.svc.task(id).agentId).name))];
    const people = who.length > 1 ? `${who.slice(0, -1).join(', ')} e ${who.at(-1)}` : who[0];
    const head = executor === 'simulated' ? '⚠ Plano de teste (sem IA). ' : '';
    const hired = created.length ? ` Contratei ${created.length === 1 ? 'um agente novo' : `${created.length} agentes novos`}.` : '';
    this.say(
      textOnly
        ? `${head}Certo! ${people} vai preparar a resposta em texto. Acompanhe pelo painel da missão.`
        : `${head}Certo! Dividi em ${tasks.length} tarefa${tasks.length > 1 ? 's' : ''} para ${people}.${hired} Acompanhe pelo painel da missão.`,
      mission.id,
    );
    if (input.autoStart !== false) this.svc.startMission(p, mission.id);
    this.svc.store.save();
    return { mission, plan, tasks: [...ids.values()].map((id) => this.svc.task(id)) };
  }

  // ───────── stuck agents ─────────

  private checkStalls() {
    const cutoff = Date.now() - this.stallMs;
    for (const t of this.svc.state.tasks.filter((x) => x.status === 'running' && x.role)) {
      const last = this.svc.store.events({ taskId: t.id, limit: 1 }).at(-1);
      const lastTs = Date.parse(last?.ts ?? t.startedAt ?? t.createdAt);
      if (lastTs < cutoff) this.propose(t, `sem atividade há ${Math.round((Date.now() - lastTs) / 60000)} min`);
    }
  }

  propose(t: Task, reason: string): Proposal | undefined {
    // Never repeat a desktop action or switch a specifically chosen agent behind the owner's back.
    if (t.role === 'desktop' || this.svc.mission(t.missionId).plan?.agentId) return;
    if (this.svc.state.proposals.some((x) => x.taskId === t.id && x.status === 'pending')) return;
    const from = this.svc.agent(t.agentId);
    // A task role written by hand (or by an agent) may not be one of ROLES; fall back to the agent's role.
    const role: RoleKey | undefined = t.role && Object.hasOwn(ROLES, t.role) ? (t.role as RoleKey) : roleOf(from);
    const req = t.requiredTools ?? [];
    // Same role, already holding every required tool. The manager never edits anyone's tools.
    const previous = [
      ...this.svc.state.proposals.filter(x => x.taskId === t.id).map(x => x.fromAgentId),
      ...this.svc.state.sessions.filter(x => x.taskId === t.id).map(x => x.agentId),
    ];
    const excluded = this.svc.state.agents.filter(a => a.provider !== from.provider || a.id === from.id || previous.includes(a.id));
    let to = role ? this.pick(role, req, { exclude: new Set(excluded.map(a=>a.id)) }) : undefined;
    const quota = /out of credits|insufficient[_ ]quota|usage limit|rate limit|quota exceeded|billing|sem cr[eé]ditos|limite de uso|cota excedida/i.test(reason);
    // "Autonomia total": the manager decides by itself. With no substitute it hires one (same role and AI),
    // at most for 3 runs of the same task, and never when the account is out of quota (it would fail again).
    const autonomous = this.svc.autonomy() && !quota && this.svc.state.sessions.filter((x) => x.taskId === t.id).length < 3;
    let hired = false;
    if (!to && autonomous && role) {
      to = this.newAgent(this.self, role, from.provider);
      hired = true;
    }
    const pr: Proposal = { id: newId('pr'), missionId: t.missionId, taskId: t.id, fromAgentId: from.id, toAgentId: to?.id, reason, status: 'pending', createdAt: now() };
    this.svc.state.proposals.push(pr);
    this.svc.store.emit({ kind: 'queue', action: 'reassign_proposed', missionId: t.missionId, taskId: t.id, agentId: from.id, measured: true, data: { to: to?.id, reason, hired } });
    // Chat: short. The reason and the options are in the mission panel ("Decisões").
    const auto = to && (autonomous || this.svc.autoApprove()) && !quota;
    this.say(
      auto
        ? `${from.name} travou em "${t.title}". ${hired ? `Contratei ${to!.name} e passei` : `Passei`} a tarefa para ${to!.name}.`
        : to
          ? `${from.name} travou em "${t.title}". Posso passar para ${to.name}? Decida no painel da missão.`
          : `${from.name} travou em "${t.title}" e não tenho substituto. Decida no painel da missão.`,
      t.missionId,
    );
    // "Aceitar tudo" or "Autonomia total": accepted automatically. Deferred so the failing session finishes first.
    // The mission must not settle as "failed" (and report it) in between: it is held until the decision lands.
    if (auto) {
      this.svc.settleHold.add(t.id);
      setImmediate(() => {
        const release = () => {
          this.svc.settleHold.delete(t.id);
          void this.svc.tick();
        };
        if (pr.status !== 'pending' || !(this.svc.autoApprove() || this.svc.autonomy())) return release();
        this.decide({ role: 'operator', name: this.svc.autonomy() ? 'auto:autonomia-total' : 'auto:aceitar-tudo' }, pr.id, 'accepted', { quiet: true })
          .catch((e) =>
            this.svc.store.emit({ kind: 'queue', action: 'auto_accept_failed', missionId: pr.missionId, taskId: pr.taskId, measured: true, data: { error: String((e as Error).message) } }),
          )
          .finally(release);
      });
    }
    return pr;
  }

  proposals(p: Principal, missionId?: string): Proposal[] {
    assertCan(p, 'read', { missionId });
    if (p.role === 'agent') return this.svc.state.proposals.filter((x) => x.missionId === p.missionId);
    return this.svc.state.proposals.filter((x) => !missionId || x.missionId === missionId);
  }

  async decide(p: Principal, id: string, decision: 'accepted' | 'rejected', opts: { quiet?: boolean } = {}): Promise<Proposal> {
    assertCan(p, 'task.assign');
    const pr = this.svc.state.proposals.find((x) => x.id === id);
    if (!pr) throw new Error('proposta não encontrada');
    if (pr.status !== 'pending') throw new Error(`proposta já ${pr.status}`);
    if (decision === 'accepted') {
      if (!pr.toAgentId) throw new Error('esta proposta não tem agente substituto: decida criando um agente ou cancelando a tarefa');
      const t = this.svc.task(pr.taskId);
      if (t.status === 'running') await this.svc.interruptTask(p, t.id);
      this.svc.reassignTask(p, t.id, pr.toAgentId);
      void this.svc.tick();
    }
    pr.status = decision;
    pr.decidedAt = now();
    pr.decidedBy = p.name;
    this.svc.store.save();
    const to = pr.toAgentId ? this.svc.agent(pr.toAgentId).name : '—';
    const title = this.svc.task(pr.taskId).title;
    if (!opts.quiet) this.say(decision === 'accepted' ? `Feito: ${to} assumiu "${title}".` : `Ok, "${title}" fica parada até você decidir.`, pr.missionId);
    return pr;
  }

  // ───────── final report ─────────

  async report(missionId: string): Promise<MissionReport> {
    const m = this.svc.mission(missionId);
    const originalPlan = m.plan;
    const tasks = this.svc.state.tasks.filter((t) => t.missionId === missionId).slice(m.turnStart ?? 0);
    const applied = new Set(this.svc.store.events({ missionId, limit: 5000 }).filter((e) => e.action === 'applied').map((e) => e.taskId));
    const conflicts = await this.svc.conflicts(this.self, missionId).catch(() => []);
    const executionSimulated = tasks.some((t) => this.svc.adapterFor(this.svc.agent(t.agentId).provider)?.simulated);
    const rt = tasks.map((t) => ({
      taskId: t.id,
      title: t.title,
      agent: this.svc.agent(t.agentId).name,
      role: t.role,
      status: t.status,
      error: t.error,
      agentSummary: t.result?.summary?.slice(0, 400),
      verified: t.result ? { files: t.result.files.length, linesAdded: t.result.linesAdded, linesRemoved: t.result.linesRemoved, commit: t.result.commit, tests: t.result.tests ? { count: t.result.tests.count, passed: t.result.tests.passed } : undefined } : null,
      applied: applied.has(t.id),
    }));
    const pending: string[] = [];
    for (const pr of this.svc.state.proposals.filter((x) => x.missionId === missionId && x.status === 'pending')) {
      const t = this.svc.task(pr.taskId);
      pending.push(pr.toAgentId ? `Reatribuir "${t.title}" de ${this.svc.agent(pr.fromAgentId).name} para ${this.svc.agent(pr.toAgentId).name}? (${pr.reason})` : `"${t.title}" travou (${pr.reason}) e não há substituto com as mesmas permissões: criar agente, trocar provedor ou cancelar.`);
    }
    for (const t of tasks.filter((x) => x.status === 'blocked' && x.error)) pending.push(`"${t.title}" está bloqueada: ${t.error}.`);
    for (const t of tasks.filter((x) => x.status === 'done' && x.result?.commit && !applied.has(x.id))) pending.push(`Aplicar a entrega "${t.title}" (${this.svc.agent(t.agentId).name}) na cópia descartável? Diff e testes estão na tarefa.`);
    for (const c of conflicts.filter((x) => x.conflicts.length)) pending.push(`Conflito previsto em ${c.branch}: ${c.conflicts.join(', ')}.`);
    if (m.plan?.simulated) pending.push(executionSimulated ? 'O plano foi feito pelo planejador SIMULADO (regras, sem IA): confirme se as tarefas cobrem o pedido.' : 'A IA não devolveu um plano próprio; foi usada a divisão padrão da equipe: confirme se as tarefas cobrem o pedido.');
    if (executionSimulated) pending.push('Parte ou todas as entregas vieram do roteiro de teste (SEM IA): servem para provar o fluxo, não como trabalho real.');
    const report: MissionReport = { missionId, createdAt: now(), request: m.plan?.request ?? m.goal, outcome: m.status, plannerSimulated: !!m.plan?.simulated, executionSimulated, tasks: rt, conflicts, pendingDecisions: pending };
    if (m.plan !== originalPlan || !this.svc.state.missions.includes(m)) return report;
    this.svc.state.reports = this.svc.state.reports.filter((r) => r.missionId !== missionId).concat(report);
    const done = rt.filter((t) => t.status === 'done');
    // Chat: the outcome in one line. Per-task status, tests and decisions are in "Ver relatório".
    if (tasks.length === 1 && ['direta','desktop'].includes(tasks[0].role || '')) {
      const t = tasks[0];
      const answer = t.result?.summary?.trim();
      this.say([t.error, answer].filter(Boolean).join('\n').slice(0,8000) || 'Tarefa encerrada.',missionId,rt[0].agent);
      return report;
    }
    const desktopOnly = tasks.length > 0 && tasks.every((t) => t.role === 'desktop');
    this.say(
      desktopOnly
        ? m.status === 'done'
          ? `📋 Relatório: pronto, feito no seu computador. ${done[0]?.agentSummary ? done[0].agentSummary.split('\n')[0].slice(0, 160) : ''}`.trim()
          : `📋 Relatório: não consegui terminar no seu computador. Veja o motivo no relatório.`
        : m.status === 'done'
          ? `📋 Relatório: missão concluída, ${done.length} de ${rt.length} tarefas entregues.`
          : `📋 Relatório: missão parada, ${done.length} de ${rt.length} tarefas entregues.${pending.length ? ` ${pending.length === 1 ? 'Uma decisão espera' : `${pending.length} decisões esperam`} por você.` : ''}`,
      missionId,
    );
    this.svc.store.save();
    return report;
  }

  getReport(p: Principal, missionId: string): MissionReport | undefined {
    assertCan(p, 'read', { missionId });
    return this.svc.state.reports.find((r) => r.missionId === missionId);
  }
}
