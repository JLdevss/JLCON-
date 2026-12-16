import { executorSelection, localRequest } from './manager-input.js';
// Gerente Geral — the owner's single entry point.
// Turns one natural-language message into a plan (tasks + dependencies), assigns each task to the agent
// whose role and existing permissions fit, watches for stuck agents and proposes reassignment (never
// widening permissions), and ends with a report of verified deliveries and pending decisions.
// It only drives the existing orchestrator (Service): no second scheduler, store or executor.
import path from 'node:path';
import { newId, now } from './store.js';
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

export type RoleKey = 'pesquisa' | 'implementacao' | 'testes' | 'revisao' | 'documentacao';

export const ROLES: Record<RoleKey, { label: string; match: RegExp; tools: AgentTool[]; defaultName: string; color: string; look: AgentLook }> = {
  pesquisa: { label: 'Pesquisa', match: /pesquis|research|analis|investig/, tools: ['fs.write', 'jlcon.read'], defaultName: 'Lia', color: '#00bcd4', look: { hairStyle: 'curto', outfit: 'camisa', accessory: 'bone', skin: '#c98e62', hair: '#1c1c1c', pants: '#3d4a3a' } },
  implementacao: { label: 'Implementação', match: /implement|desenvolv|program|codig|dev\b|engenh/, tools: ['fs.write', 'shell', 'jlcon.read'], defaultName: 'Ana', color: '#ff7a45', look: { hairStyle: 'longo', outfit: 'camiseta', accessory: 'nenhum', skin: '#e8b58f', hair: '#5a3825', pants: '#1f2d3d' } },
  testes: { label: 'Testes', match: /test|qualidade|\bqa\b|verific/, tools: ['fs.write', 'shell', 'jlcon.read'], defaultName: 'Téo', color: '#36cfc9', look: { hairStyle: 'cacheado', outfit: 'moletom', accessory: 'fone', skin: '#7a4a2a', hair: '#1c1c1c', pants: '#3b3b3b' } },
  revisao: { label: 'Revisão', match: /revis|review|auditor/, tools: ['fs.write', 'jlcon.read'], defaultName: 'Rui', color: '#9254de', look: { hairStyle: 'careca', outfit: 'camisa', accessory: 'oculos', skin: '#f6d3b3', hair: '#cfcfcf', pants: '#4a3b2a' } },
  documentacao: { label: 'Documentação', match: /document|redat|escrit|\bdocs?\b/, tools: ['fs.write', 'jlcon.read'], defaultName: 'Dora', color: '#52c41a', look: { hairStyle: 'coque', outfit: 'jaleco', accessory: 'oculos', skin: '#a0663f', hair: '#8e3b26', pants: '#2f3a4f' } },
};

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
export async function aiPlan(svc: Service, provider: ProviderId, message: string): Promise<PlannedTask[]> {
  const adapter = svc.adapterFor(provider);
  if (!adapter || adapter.simulated) throw new Error(`sem adaptador de IA para ${provider}`);
  const dir = path.join(svc.store.dir, 'planner', newId('pl'));
  await createDisposableRepo(dir, { 'README.md': 'Pasta vazia do planejador.\n' });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 180000);
  const fakeAgent: AgentProfile = { id: 'manager', name: 'Gerente Geral', role: 'Gerente', description: '', story: '', avatar: 'GG', color: '#ffb020', provider, tools: [], floor: '', createdBy: 'system', createdAt: now(), updatedAt: now() };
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
    await Promise.allSettled([...this.pending]);
  }

  private say(text: string, missionId?: string): ChatMessage {
    const msg: ChatMessage = { id: newId('msg'), ts: now(), from: 'manager', author: 'Gerente Geral', text, missionId };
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
    return { agent, created: true };
  }

  /** AI providers that are installed, logged in (or have a vault key) and have an adapter — for mixed missions. */
  async readyProviders(): Promise<ProviderId[]> {
    const st = await detectIntegrations({ hasSecret: (n) => this.svc.hasSecret(n) });
    return MIXABLE.filter((pv) => this.svc.adapterFor(pv) && st.some((s) => s.provider === pv && s.state === 'compatible'));
  }

  /** One message from the owner → plan → mission → assignments → start. */
  async handle(p: Principal, input: { text: string; executor?: ProviderId | 'mixed'; providers?: ProviderId[]; planner?: ProviderId | 'auto'; maxParallel?: number; autoStart?: boolean }) {
    assertCan(p, 'mission.create');
    const text = input.text?.trim();
    if (!text) throw new Error('mensagem vazia');
    if (executorSelection(text)) throw new Error('Escolha o executor em “Executar com” ou informe --executor junto com a tarefa. Nenhuma missão criada.');
    const local = localRequest(text);
    if (local === 'ack') throw new Error('Nenhuma missão criada. Use os botões da proposta ou descreva a tarefa.');
    if (local === 'delivery') throw new Error('Consulte a missão existente no painel de entregas ou use jlcon report <id>. Nenhuma nova missão foi criada.');
    // Mixed: tasks are spread over every ready AI (or the list given); each AI works with its own team.
    const mixed = input.executor === 'mixed';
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
        const ai = await aiPlan(this.svc, plannerProvider, text);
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
    const head = textOnly
      ? 'Entrega de texto com ' + providerNames[executor] + '.'
      : plan.simulated
        ? executor === 'simulated'
          ? '⚠ PLANO SIMULADO — feito por regras fixas, sem IA.'
          : 'Divisão padrão da equipe (a IA não devolveu um plano próprio).'
        : `Plano feito por ${plan.planner}.`;
    const exec = executor === 'simulated' ? ' Execução: roteiro de teste (sem IA).' : mixed ? ` Execução mista: ${team.map((pv) => PROVIDER_LABEL[pv] ?? pv).join(' + ')}, cada uma com a própria equipe.` : ` Execução: ${executor}.`;
    this.say(
      `${head}${exec}\n${plan.note}\n\n${tasks.length} tarefas, ${parallel} em paralelo no início (limite ${mission.limits.maxParallelSessions} sessões):\n${lines.join('\n')}` +
        (created.length ? `\n\nCriei ${created.length} agente(s) só com as ferramentas do papel: ${created.join(', ')}.` : ''),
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
    const to = role ? this.pick(role, req, { exclude: new Set(excluded.map(a=>a.id)) }) : undefined;
    const pr: Proposal = { id: newId('pr'), missionId: t.missionId, taskId: t.id, fromAgentId: from.id, toAgentId: to?.id, reason, status: 'pending', createdAt: now() };
    this.svc.state.proposals.push(pr);
    this.svc.store.emit({ kind: 'queue', action: 'reassign_proposed', missionId: t.missionId, taskId: t.id, agentId: from.id, measured: true, data: { to: to?.id, reason } });
    this.say(
      to
        ? `⚠ ${from.name} travou em "${t.title}" (${reason}).\nProposta: passar para ${to.name} (${to.role}, ${to.provider}), que já tem ${req.join(', ') || 'as mesmas ferramentas'}. Nenhuma permissão é ampliada. Aceitar?`
        : `⚠ ${from.name} travou em "${t.title}" (${reason}).\nNenhum outro agente com papel ${role ? ROLES[role].label : '?'} e as permissões ${req.join(', ')} está disponível. Decisão sua: criar um agente para o papel, trocar o provedor de ${from.name} ou cancelar a tarefa.`,
      t.missionId,
    );
    // "Aceitar tudo": a substitute with the same role and the same permissions is accepted automatically.
    // Deferred so the failing session finishes first; never when there is no substitute.
    if (to && this.svc.autoApprove() && !/out of credits|insufficient[_ ]quota|usage limit|rate limit|quota exceeded|billing|sem cr[eé]ditos|limite de uso|cota excedida/i.test(reason)) {
      setImmediate(() => {
        if (pr.status !== 'pending' || !this.svc.autoApprove()) return;
        this.decide({ role: 'operator', name: 'auto:aceitar-tudo' }, pr.id, 'accepted').catch((e) =>
          this.svc.store.emit({ kind: 'queue', action: 'auto_accept_failed', missionId: pr.missionId, taskId: pr.taskId, measured: true, data: { error: String((e as Error).message) } }),
        );
      });
    }
    return pr;
  }

  proposals(p: Principal, missionId?: string): Proposal[] {
    assertCan(p, 'read', { missionId });
    if (p.role === 'agent') return this.svc.state.proposals.filter((x) => x.missionId === p.missionId);
    return this.svc.state.proposals.filter((x) => !missionId || x.missionId === missionId);
  }

  async decide(p: Principal, id: string, decision: 'accepted' | 'rejected'): Promise<Proposal> {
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
    this.say(decision === 'accepted' ? `Reatribuído para ${to}. A fila continua; as tarefas dependentes seguem quando ela terminar.` : `Proposta recusada. A tarefa continua parada até sua decisão.`, pr.missionId);
    return pr;
  }

  // ───────── final report ─────────

  async report(missionId: string): Promise<MissionReport> {
    const m = this.svc.mission(missionId);
    const tasks = this.svc.state.tasks.filter((t) => t.missionId === missionId);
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
    this.svc.state.reports = this.svc.state.reports.filter((r) => r.missionId !== missionId).concat(report);
    const done = rt.filter((t) => t.status === 'done');
    const testsOk = rt.filter((t) => t.verified?.tests?.passed).length;
    this.say(
      `📋 Relatório — ${m.status === 'done' ? 'missão concluída' : 'missão parada aguardando decisões'}.\n` +
        `${done.length}/${rt.length} tarefas entregues; ${testsOk} com testes passando (rodados pela JL CON); ` +
        `${done.reduce((n, t) => n + (t.verified?.files ?? 0), 0)} arquivos alterados (+${done.reduce((n, t) => n + (t.verified?.linesAdded ?? 0), 0)}/−${done.reduce((n, t) => n + (t.verified?.linesRemoved ?? 0), 0)}).\n` +
        rt
          .map((t) => {
            const tt = t.verified?.tests;
            // A task whose tests fail in its isolated copy but pass in a dependent task built on it (e.g. tests
            // written before the implementation existed) is explained rather than shown as a bare failure.
            const laterPass = tasks.some((x) => x.dependsOn.includes(t.taskId) && x.status === 'done' && x.result?.tests?.passed);
            const testTxt = !tt ? '' : tt.count === 0 ? ' (nenhum teste nesta cópia)' : tt.passed ? ` (testes ok: ${tt.count})` : laterPass ? ' (testes falharam na cópia isolada; passaram na verificação conjunta)' : ' (testes falharam)';
            return `• ${t.title} — ${t.agent}: ${t.status}${testTxt}${t.error ? ` — ${t.error.slice(0, 90)}` : ''}`;
          })
          .join('\n') +
        `\n\nDecisões pendentes (${pending.length}):\n${pending.map((x) => `– ${x}`).join('\n') || '– nenhuma'}`,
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
