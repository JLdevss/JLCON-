import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Store, newId, now, redact } from './store.js';
import { assertVerificationCommand, verificationSpec } from '../adapters/verification.js';
import { assertCan, TokenRegistry, PermissionError } from './permissions.js';
import type { AgentLook, AgentProfile, AgentTool, DeskGrant, Mission, MissionLimits, Principal, ProviderId, ScriptStep, Session, Task, TaskResult } from './types.js';
import { ALL_AGENT_TOOLS, SPAWN_DEFAULT_LIMIT } from './types.js';
import type { Adapter } from '../adapters/types.js';
import { addWorktree, applyBranch, branchDiff, commitWorktree, createDisposableRepo, headOf, mergeInto, predictConflicts } from '../git/workspace.js';
import { lastRuntimeError } from '../adapters/detect.js';
import { APIS } from './providers.js';

const HEX = /^#[0-9a-f]{6}$/i;
/** Only known values; anything else is dropped (the look is rendered into SVG). */
export function sanitizeLook(l: unknown): AgentLook {
  const o = (l ?? {}) as Record<string, unknown>;
  const pick = <T extends string>(v: unknown, allowed: readonly T[]) => (allowed.includes(v as T) ? (v as T) : undefined);
  return {
    skin: HEX.test(String(o.skin)) ? String(o.skin) : undefined,
    hair: HEX.test(String(o.hair)) ? String(o.hair) : undefined,
    pants: HEX.test(String(o.pants)) ? String(o.pants) : undefined,
    hairStyle: pick(o.hairStyle, ['curto', 'longo', 'coque', 'cacheado', 'careca', 'moicano'] as const),
    outfit: pick(o.outfit, ['camiseta', 'moletom', 'camisa', 'jaleco', 'terno'] as const),
    accessory: pick(o.accessory, ['nenhum', 'oculos', 'fone', 'bone'] as const),
  };
}

export class NotFound extends Error {
  status = 404;
}
export class BadRequest extends Error {
  status = 400;
}

export interface SecretSource {
  get(name: string): Promise<string | undefined>;
  has(name: string): Promise<boolean>;
}

/** Which provider may read which vault entry. Nothing else (agents, MCP, CLI, UI) can read a secret back. */
export const SECRET_FOR: Partial<Record<ProviderId, string[]>> = {
  'gemini-cli': ['gemini-api-key'],
  ...Object.fromEntries(APIS.map(([id]) => [id, [id+'-key', id+'-model']])),
};

export function deliveryIssue(t: Task, result: TaskResult): string | undefined {
  if (t.role === 'testes' && t.dependsOn.length && result.tests && !result.tests.passed)
    return result.tests.count === 0 ? 'A verificação conjunta não encontrou testes.' : 'A verificação conjunta falhou. Confira o resultado dos testes.';
  const expectsFiles = t.role === 'implementacao' || (t.role === 'testes' && !t.dependsOn.length) ||
    (t.requiredTools?.includes('fs.write') && t.role !== 'testes' && /escreva|salve|crie|grave|\.md\b/i.test(t.prompt));
  if (expectsFiles && !result.files.length) return 'O agente encerrou sem gravar os arquivos pedidos. Confira o resumo e as permissões de escrita.';
  return undefined;
}

export interface ServiceConfig {
  adapters: Partial<Record<ProviderId, Adapter>>;
  /** Base URL of the daemon API, handed to sessions with scoped tokens. */
  url?: string;
  /** How a session launches the JL CON MCP server (stdio). */
  mcp?: { command: string; args: string[] };
  /** OS vault (Electron safeStorage in the app). Values never enter state, events or logs. */
  secrets?: SecretSource;
  desk?: { click: (agentName: string, window: string, target: string) => Promise<{ ok: boolean; reply: string; handle?: string; startedAt: string; endedAt: string }> };
  tickMs?: number;
}

export interface AgentMetrics {
  agentId: string;
  status: 'idle' | 'queued' | 'running' | 'blocked' | 'paused';
  currentTask?: string;
  provider: ProviderId;
  simulated: boolean;
  activeMs: number;
  waitingMs: number;
  tasksDone: number;
  tasksFailed: number;
  testsPassed: number;
  testsFailed: number;
  files: number;
  linesAdded: number;
  linesRemoved: number;
  artifacts: number;
  deskActions: number;
  lastAction?: string;
  lastActionAt?: string;
}

const COLORS = ['#ff7a45', '#36cfc9', '#9254de', '#fadb14', '#52c41a', '#eb2f96', '#1890ff', '#fa8c16'];

export class Service {
  readonly store: Store;
  readonly tokens = new TokenRegistry();
  private cfg: ServiceConfig;
  private running = new Map<string, { abort: AbortController; reason?: 'paused' | 'cancelled' }>();
  private timer?: NodeJS.Timeout;
  private ticking = false;

  constructor(store: Store, cfg: ServiceConfig) {
    this.store = store;
    this.cfg = cfg;
    // Sessions that were running when the process died are marked as interrupted (honest history).
    for (const s of store.state.sessions) if (s.status !== 'ended') Object.assign(s, { status: 'ended', endedAt: now() });
    for (const t of store.state.tasks) if (t.status === 'running') Object.assign(t, { status: 'failed', error: 'interrompida: o processo da JL CON foi encerrado' });
    store.save();
  }

  configure(partial: Partial<ServiceConfig>) {
    this.cfg = { ...this.cfg, ...partial };
  }

  start() {
    this.timer = setInterval(() => void this.tick(), this.cfg.tickMs ?? 500);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    for (const r of this.running.values()) r.abort.abort();
  }

  /** Abort every session and wait until each one has recorded its end. */
  async shutdown(): Promise<void> {
    this.stop();
    await Promise.allSettled([...this.sessionPromises]);
  }

  private sessionPromises = new Set<Promise<void>>();

  get state() {
    return this.store.state;
  }

  /** Vault reader limited to the entries this provider is allowed to use (SECRET_FOR). */
  secretReader(provider: ProviderId) {
    return async (name: string) => (SECRET_FOR[provider]?.includes(name) ? this.cfg.secrets?.get(name) : undefined);
  }
  hasSecret(name: string) {
    return this.cfg.secrets?.has(name) ?? Promise.resolve(false);
  }

  /** How an AI CLI launches the JL CON MCP server (stdio). */
  mcpLaunchBase() {
    return this.cfg.mcp;
  }

  /** In-memory session tokens first, then the per-CLI tokens created by "Conectar MCP" (matched by hash). */
  resolvePrincipal(token: string | undefined): Principal | undefined {
    const p = this.tokens.resolve(token);
    if (p?.role === 'agent') return this.activeSession(p) ? p : undefined;
    if (p || !token) return p;
    const h = crypto.createHash('sha256').update(token).digest('hex');
    const c = (this.state.clients ?? []).find((x) => crypto.timingSafeEqual(Buffer.from(x.tokenHash, 'hex'), Buffer.from(h, 'hex')));
    return c ? { role: 'operator', name: c.name, bound: true } : undefined;
  }

  /** A stale token cannot be reused, even if the same task is restarted by the same agent. */
  private activeSession(p: Principal): Session | undefined {
    if (!p.sessionId || !p.taskId || !p.agentId || !p.missionId) return;
    const t = this.state.tasks.find((x) => x.id === p.taskId && x.sessionId === p.sessionId);
    if (!t || t.status !== 'running' || t.missionId !== p.missionId || t.agentId !== p.agentId) return;
    if (!this.state.missions.some((m) => m.id === p.missionId && m.status === 'running')) return;
    return this.state.sessions.find((s) => s.id === p.sessionId && s.taskId === t.id && s.agentId === t.agentId && s.missionId === t.missionId && s.status === 'running');
  }

  assertLivePrincipal(p: Principal): void {
    if (p.role === 'agent' && (!this.tokens.isCurrent(p) || !this.activeSession(p))) throw new PermissionError('inactive agent session');
  }

  /** New identity token for one AI CLI (replaces its previous one). Only the owner can do this. */
  issueClientToken(p: Principal, provider: string, name: string): string {
    assertCan(p, 'secrets');
    if (!/^ai:[a-z]+$/.test(name)) throw new BadRequest('identidade inválida');
    const token = 'jlc_' + crypto.randomBytes(24).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    // A new token never resets the ceiling the owner set for this AI.
    const tools = (this.state.clients ?? []).find((c) => c.provider === provider)?.tools;
    this.state.clients = [...(this.state.clients ?? []).filter((c) => c.provider !== provider), { provider, name, tokenHash, createdAt: now(), ...(tools ? { tools } : {}) }];
    this.store.save();
    this.store.emit({ kind: 'permission', action: 'client_connected', measured: true, data: { provider, name, by: p.name } });
    return token;
  }

  /** Owner only: the most this AI CLI may hand to the agents it creates (null = everything, the default).
   *  Narrowing also narrows what it already created, and their sub-agents. */
  setClientTools(p: Principal, provider: string, tools: string[] | null) {
    assertCan(p, 'settings');
    const c = (this.state.clients ?? []).find((x) => x.provider === provider);
    if (!c) throw new NotFound(`nenhuma IA conectada como ${provider}`);
    c.tools = tools === null ? undefined : this.validTools(tools);
    if (c.tools) {
      const ceiling = c.tools;
      for (const a of this.state.agents.filter((x) => x.createdBy === c.name)) this.narrow(a, a.tools.filter((t) => ceiling.includes(t)), a.provider, p.name);
    }
    this.store.save();
    this.store.emit({ kind: 'permission', action: 'client_tools', measured: true, data: { provider, name: c.name, tools: c.tools ?? 'todas', by: p.name } });
    return { provider, name: c.name, tools: c.tools ?? null };
  }

  listClients(p: Principal) {
    assertCan(p, 'read');
    if (p.role === 'agent') throw new PermissionError('global integration settings are outside the mission');
    return (this.state.clients ?? []).map((c) => ({ provider: c.provider, name: c.name, createdAt: c.createdAt, tools: c.tools ?? null }));
  }

  revokeClient(p: Principal, provider: string) {
    assertCan(p, 'secrets');
    this.state.clients = (this.state.clients ?? []).filter((c) => c.provider !== provider);
    this.store.save();
    this.store.emit({ kind: 'permission', action: 'client_disconnected', measured: true, data: { provider, by: p.name } });
  }

  adapterFor(provider: ProviderId): Adapter | undefined {
    return this.cfg.adapters[provider];
  }

  private assertProvider(provider: unknown) {
    if (provider !== undefined && !this.cfg.adapters[provider as ProviderId]) throw new BadRequest(`provedor sem executor nesta JL CON: ${String(provider)}`);
  }

  // ───────────────────────── "Aceitar tudo" (owner opt-in) ─────────────────────────

  /** On = reassignment proposals with a same-permission substitute are accepted, desktop requests are granted
   *  for exactly the windows the agent named, and the Integrations scan/MCP connect run without a click.
   *  Never: publishing, messages, transactions, keys outside the vault, or anyone widening their own permissions. */
  autoApprove(): boolean {
    return this.state.settings.autoApprove?.enabled === true;
  }

  setAutoApprove(p: Principal, enabled: boolean) {
    assertCan(p, 'settings'); // owner only: the UI or the paired web page, never an AI client
    this.state.settings.autoApprove = enabled ? { enabled: true, by: p.name, since: now() } : { enabled: false, by: p.name, since: now() };
    if (!enabled) {
      // Turning it off takes back what it gave: every desktop grant it approved is revoked now.
      for (const g of this.state.grants.filter((x) => x.autoGranted && (x.status === 'granted' || x.status === 'pending'))) {
        g.status = 'revoked';
        g.decidedAt = now();
        this.store.emit({ kind: 'permission', action: 'desk_revoked', missionId: g.missionId, agentId: g.agentId, measured: true, data: { grantId: g.id, windows: g.windows, by: p.name, reason: 'Aceitar tudo desligado' } });
      }
    }
    this.store.save();
    this.store.emit({ kind: 'permission', action: enabled ? 'auto_approve_on' : 'auto_approve_off', measured: true, data: { by: p.name } });
    return this.state.settings;
  }

  // ───────────────────────── agents ─────────────────────────

  agent(id: string): AgentProfile {
    const a = this.state.agents.find((x) => x.id === id || x.name.toLowerCase() === id.toLowerCase());
    if (!a) throw new NotFound(`agent ${id} not found`);
    return a;
  }

  /** Missing filters mean "my mission" for an agent. Only the UI and operators may read globally. */
  readScope(p: Principal, missionId?: string): string | undefined {
    assertCan(p, 'read', { missionId });
    if (p.role !== 'agent') return missionId;
    if (!this.agent(p.agentId!).tools.includes('jlcon.read')) throw new PermissionError('agent has no jlcon.read tool');
    return p.missionId;
  }

  listAgents(p: Principal, floor?: string): AgentProfile[] {
    const scope = this.readScope(p);
    const members = scope ? new Set(this.state.tasks.filter((t) => t.missionId === scope).map((t) => t.agentId)) : undefined;
    return this.state.agents.filter((a) => (!floor || a.floor === floor) && (!members || members.has(a.id) || a.id === p.agentId || a.spawnedInMission === scope));
  }

  readAgent(p: Principal, id: string): AgentProfile {
    const agent = this.listAgents(p).find((a) => a.id === id || a.name.toLowerCase() === id.toLowerCase());
    if (!agent) throw new NotFound('agent not found in scope');
    return agent;
  }

  listTeams(p: Principal) {
    const scope = this.readScope(p);
    const floors = new Map<string, { floor: string; agents: string[]; missions: string[] }>();
    const get = (f: string) => floors.get(f) ?? (floors.set(f, { floor: f, agents: [], missions: [] }).get(f)!);
    for (const a of this.listAgents(p)) get(a.floor).agents.push(a.id);
    for (const m of this.state.missions) if (!scope || m.id === scope) get(m.floor).missions.push(m.id);
    return [...floors.values()];
  }

  /** The most an agent created or edited by `p` may hold. Owner and the local CLI: everything. An AI CLI
   *  connected through "Conectar MCP": what the owner allowed it (everything until narrowed). A live agent: its own tools. */
  toolCeiling(p: Principal): AgentTool[] {
    if (p.role === 'agent') return [...this.agent(p.agentId!).tools];
    if (p.role === 'operator' && p.bound) {
      const c = (this.state.clients ?? []).find((x) => x.name === p.name);
      if (c?.tools) return [...c.tools];
    }
    return [...ALL_AGENT_TOOLS];
  }

  /** Who creates can't hand out what it doesn't hold. Removing tools is always allowed. */
  private assertNoWidening(p: Principal, next: AgentTool[], current: AgentTool[] = []) {
    const ceiling = this.toolCeiling(p);
    const extra = next.filter((t) => !current.includes(t) && !ceiling.includes(t));
    if (extra.length) throw new PermissionError(`${p.name} não pode dar ferramentas que não tem: ${extra.join(', ')}`);
  }

  /** A sub-agent never holds more than its parent and always runs on the parent's provider (same vault access). */
  private assertWithinParent(a: Pick<AgentProfile, 'parentAgentId'>, tools: AgentTool[], provider: ProviderId) {
    const parent = a.parentAgentId ? this.state.agents.find((x) => x.id === a.parentAgentId) : undefined;
    if (!parent) return;
    const extra = tools.filter((t) => !parent.tools.includes(t));
    if (extra.length) throw new PermissionError(`subagente de ${parent.name} não pode ter o que ${parent.name} não tem: ${extra.join(', ')}`);
    if (provider !== parent.provider) throw new PermissionError(`subagente de ${parent.name} roda no mesmo provedor que ele (${parent.provider})`);
  }

  /** A live session that may create sub-agents: it holds jlcon.spawn and its run is still current. */
  private spawner(p: Principal): AgentProfile {
    assertCan(p, 'agent.spawn', { missionId: p.missionId });
    const self = this.agent(p.agentId!);
    if (!self.tools.includes('jlcon.spawn')) throw new PermissionError(`${self.name} não tem a ferramenta jlcon.spawn`);
    if (!this.activeSession(p)) throw new PermissionError('inactive agent session');
    return self;
  }

  /** Apply a narrower tool set / provider and keep the whole line below within it. */
  private narrow(a: AgentProfile, tools: AgentTool[], provider: ProviderId, by: string) {
    if (tools.length === a.tools.length && provider === a.provider) return;
    a.tools = tools;
    a.provider = provider;
    a.updatedAt = now();
    this.store.emit({ kind: 'agent', action: 'narrowed', agentId: a.id, measured: true, data: { tools, provider, by } });
    this.cascade(a, by);
  }

  private cascade(parent: AgentProfile, by: string) {
    for (const child of this.state.agents.filter((c) => c.parentAgentId === parent.id)) {
      this.narrow(child, child.tools.filter((t) => parent.tools.includes(t)), parent.provider, by);
    }
  }

  createAgent(p: Principal, input: Partial<AgentProfile> & { name: string; role: string }): AgentProfile {
    // An agent session creates its own sub-agents (jlcon.spawn); everyone else needs agent.create.
    const parent = p.role === 'agent' ? this.spawner(p) : (assertCan(p, 'agent.create'), undefined);
    if (!input.name?.trim()) throw new BadRequest('name required');
    if (this.state.agents.some((a) => a.name.toLowerCase() === input.name.trim().toLowerCase())) throw new BadRequest(`agent "${input.name}" already exists`);
    let depth: number | undefined;
    if (parent) {
      if (input.provider !== undefined && input.provider !== parent.provider) throw new PermissionError(`${parent.name} só cria subagentes no próprio provedor (${parent.provider})`);
      const m = this.mission(p.missionId!);
      depth = (parent.spawnDepth ?? 0) + 1;
      if (depth > m.limits.maxDelegationDepth) throw new BadRequest(`criação em cadeia ${depth} passa do limite ${m.limits.maxDelegationDepth} da missão`);
      const cap = m.limits.maxSpawnedAgents ?? SPAWN_DEFAULT_LIMIT;
      if (this.state.agents.filter((a) => a.spawnedInMission === m.id).length >= cap) throw new BadRequest(`a missão já criou ${cap} agentes (limite)`);
    }
    // Default: least privilege. A sub-agent gets its parent's work tools, never spawn or desktop requests by default.
    const ceiling = this.toolCeiling(p);
    const fallback: AgentTool[] = parent ? parent.tools.filter((t) => t !== 'jlcon.spawn' && t !== 'desk.request') : (['fs.write', 'shell', 'jlcon.read'] as AgentTool[]).filter((t) => ceiling.includes(t));
    const tools = this.validTools(input.tools ?? fallback);
    this.assertNoWidening(p, tools);
    const provider = parent ? parent.provider : (input.provider ?? 'codex-cli');
    this.assertProvider(parent ? undefined : input.provider); // a parent's provider was checked when it was created
    const a: AgentProfile = {
      id: newId('ag'),
      name: input.name.trim(),
      role: input.role,
      description: input.description ?? '',
      story: input.story ?? '',
      avatar: input.avatar ?? input.name.trim().slice(0, 2).toUpperCase(),
      color: input.color && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : parent?.color ?? COLORS[this.state.agents.length % COLORS.length],
      provider,
      model: input.model ?? parent?.model,
      look: input.look ? sanitizeLook(input.look) : undefined,
      tools,
      floor: parent ? parent.floor : (input.floor ?? 'Térreo'),
      createdBy: p.role === 'agent' ? `agent:${p.agentId}` : p.name,
      createdAt: now(),
      updatedAt: now(),
      ...(parent ? { parentAgentId: parent.id, spawnedInMission: p.missionId, spawnDepth: depth } : {}),
    };
    this.assertWithinParent(a, a.tools, a.provider);
    this.state.agents.push(a);
    this.store.save();
    this.store.emit({ kind: 'agent', action: 'created', agentId: a.id, missionId: a.spawnedInMission, measured: true, data: { name: a.name, role: a.role, by: a.createdBy, tools: a.tools, provider: a.provider, parentAgentId: a.parentAgentId } });
    return a;
  }

  private validTools(tools: string[]): AgentTool[] {
    if (!Array.isArray(tools)) throw new BadRequest('tools must be a list');
    for (const t of tools) if (!ALL_AGENT_TOOLS.includes(t as AgentTool)) throw new BadRequest(`unknown tool ${t}`);
    return [...new Set(tools)] as AgentTool[];
  }

  updateAgent(p: Principal, id: string, patch: Partial<AgentProfile>): AgentProfile {
    const a = this.agent(id);
    const permissionBearing = patch.tools !== undefined || patch.provider !== undefined || patch.model !== undefined;
    if (p.role === 'agent') {
      // No agent edits itself; a live session with jlcon.spawn may edit only the sub-agents it created.
      if (a.id === p.agentId) throw new PermissionError(`agent "${p.name}" may not edit itself: nenhum agente edita o próprio perfil nem amplia as próprias permissões`);
      const self = this.spawner(p);
      if (a.parentAgentId !== self.id) throw new PermissionError('um agente só edita os subagentes que ele mesmo criou');
    } else assertCan(p, permissionBearing ? 'agent.edit.tools' : 'agent.edit');
    this.assertProvider(patch.provider);
    // Agents created by an AI identity belong to it: another AI (or a header-labelled operator) can't edit them.
    if (p.role === 'operator' && a.createdBy.startsWith('ai:') && a.createdBy !== p.name) throw new PermissionError(`o agente "${a.name}" pertence a ${a.createdBy}; só ele ou o dono podem editá-lo`);
    if (patch.color !== undefined && !/^#[0-9a-f]{6}$/i.test(String(patch.color))) throw new BadRequest('color must be #rrggbb');
    // Validate every permission-bearing change before writing anything.
    const tools = patch.tools !== undefined ? this.validTools(patch.tools as string[]) : a.tools;
    const provider = (patch.provider ?? a.provider) as ProviderId;
    if (patch.tools !== undefined) this.assertNoWidening(p, tools, a.tools);
    this.assertWithinParent(a, tools, provider);
    const editable: (keyof AgentProfile)[] = ['name', 'role', 'description', 'story', 'avatar', 'color', 'floor', 'model', 'look'];
    for (const k of editable) {
      if (patch[k] === undefined) continue;
      if (k === 'look') a.look = sanitizeLook(patch.look);
      else (a as unknown as Record<string, unknown>)[k] = patch[k];
    }
    a.tools = tools;
    a.provider = provider;
    a.updatedAt = now();
    this.cascade(a, p.name); // narrowing a parent narrows its sub-agents; they follow its provider
    this.store.save();
    this.store.emit({ kind: 'agent', action: 'updated', agentId: a.id, measured: true, data: { fields: Object.keys(patch), by: p.name } });
    return a;
  }

  // ───────────────────────── missions ─────────────────────────

  mission(id: string): Mission {
    const m = this.state.missions.find((x) => x.id === id);
    if (!m) throw new NotFound(`mission ${id} not found`);
    return m;
  }

  async createMission(
    p: Principal,
    input: { title: string; goal: string; floor?: string; limits?: Partial<MissionLimits>; seed?: Record<string, string>; testCommand?: string[] },
  ): Promise<Mission> {
    assertCan(p, 'mission.create');
    if (input.testCommand !== undefined) assertVerificationCommand(input.testCommand);
    const id = newId('ms');
    const repoPath = path.join(this.store.dir, 'workspaces', id, 'repo');
    await createDisposableRepo(repoPath, input.seed ?? { 'README.md': `# ${input.title}\n\n${input.goal}\n` });
    const m: Mission = {
      id,
      title: input.title,
      goal: input.goal,
      floor: input.floor ?? 'Térreo',
      status: 'draft',
      repoPath,
      limits: { maxParallelSessions: 4, maxTasks: 50, maxDelegationDepth: 2, ...input.limits },
      testCommand: input.testCommand,
      createdBy: p.name,
      createdAt: now(),
      updatedAt: now(),
    };
    this.state.missions.push(m);
    this.store.save();
    this.store.emit({ kind: 'mission', action: 'created', missionId: id, measured: true, data: { title: m.title, repoPath, by: p.name } });
    return m;
  }

  updateLimits(p: Principal, missionId: string, limits: Partial<MissionLimits>): Mission {
    assertCan(p, 'mission.control');
    const m = this.mission(missionId);
    m.limits = { ...m.limits, ...limits };
    this.store.save();
    this.store.emit({ kind: 'mission', action: 'limits', missionId, measured: true, data: m.limits as unknown as Record<string, unknown> });
    return m;
  }

  startMission(p: Principal, missionId: string): Mission {
    assertCan(p, 'mission.control');
    const m = this.mission(missionId);
    if (m.status === 'cancelled') throw new BadRequest('mission was cancelled');
    for (const t of this.state.tasks) if (t.missionId === missionId && t.status === 'paused') t.status = 'queued';
    m.status = 'running';
    m.updatedAt = now();
    this.store.save();
    this.store.emit({ kind: 'mission', action: 'started', missionId, measured: true, data: { by: p.name } });
    void this.tick();
    return m;
  }

  pauseMission(p: Principal, missionId: string): Mission {
    assertCan(p, 'mission.control');
    const m = this.mission(missionId);
    m.status = 'paused';
    for (const t of this.state.tasks.filter((t) => t.missionId === missionId)) {
      if (t.status === 'queued' || t.status === 'blocked') t.status = 'paused';
      const r = this.running.get(t.id);
      if (r) ((r.reason = 'paused'), r.abort.abort());
    }
    this.store.save();
    this.store.emit({ kind: 'mission', action: 'paused', missionId, measured: true, data: { by: p.name } });
    return m;
  }

  cancelMission(p: Principal, missionId: string): Mission {
    assertCan(p, 'mission.control');
    const m = this.mission(missionId);
    m.status = 'cancelled';
    for (const t of this.state.tasks.filter((t) => t.missionId === missionId)) {
      const r = this.running.get(t.id);
      if (r) ((r.reason = 'cancelled'), r.abort.abort());
      if (!['done', 'failed'].includes(t.status)) t.status = 'cancelled';
    }
    // close every control connection of this mission
    for (const g of this.state.grants) if (g.missionId === missionId && (g.status === 'granted' || g.status === 'pending')) ((g.status = 'revoked'), (g.decidedAt = now()));
    const n = this.tokens.revokeWhere((pr) => pr.missionId === missionId);
    this.store.save();
    this.store.emit({ kind: 'mission', action: 'cancelled', missionId, measured: true, data: { by: p.name, tokensRevoked: n } });
    return m;
  }

  // ───────────────────────── tasks ─────────────────────────

  task(id: string): Task {
    const t = this.state.tasks.find((x) => x.id === id);
    if (!t) throw new NotFound(`task ${id} not found`);
    return t;
  }

  assignTask(
    p: Principal,
    input: { missionId: string; agentId: string; title: string; prompt: string; dependsOn?: string[]; parentTaskId?: string; script?: ScriptStep[]; role?: string; requiredTools?: AgentTool[]; rationale?: string },
  ): Task {
    const isDelegation = p.role === 'agent' || !!input.parentTaskId;
    assertCan(p, isDelegation ? 'task.delegate' : 'task.assign', { missionId: input.missionId });
    for (const step of input.script ?? []) {
      if ('run' in step) assertVerificationCommand([step.run.command, ...step.run.args]);
    }
    const m = this.mission(input.missionId);
    if (m.status === 'cancelled' || m.status === 'done') throw new BadRequest(`mission is ${m.status}`);
    const agent = this.agent(input.agentId);
    let depth = 0;
    let parentTaskId = input.parentTaskId;
    if (p.role === 'agent') {
      const self = this.agent(p.agentId!);
      if (!self.tools.includes('jlcon.delegate')) throw new PermissionError(`${self.name} has no jlcon.delegate tool`);
      if (p.sessionId && !this.activeSession(p)) throw new PermissionError('inactive agent session');
      if (input.script !== undefined) throw new PermissionError('agents cannot delegate executable scripts');
      const ownSubAgent = agent.parentAgentId === self.id && agent.spawnedInMission === m.id;
      if (!ownSubAgent && !this.state.tasks.some((t) => t.missionId === m.id && t.agentId === agent.id)) throw new PermissionError('delegate must be a member of the mission');
      parentTaskId = p.taskId;
    }
    if (parentTaskId) {
      const parent = this.task(parentTaskId);
      if (parent.missionId !== m.id) throw new BadRequest('parent from another mission');
      depth = parent.depth + 1;
    }
    if (depth > m.limits.maxDelegationDepth) throw new BadRequest(`delegation depth ${depth} exceeds limit ${m.limits.maxDelegationDepth}`);
    const count = this.state.tasks.filter((t) => t.missionId === m.id).length;
    if (count >= m.limits.maxTasks) throw new BadRequest(`mission task limit ${m.limits.maxTasks} reached`);
    for (const d of input.dependsOn ?? []) if (this.task(d).missionId !== m.id) throw new BadRequest('dependency from another mission');
    const t: Task = {
      id: newId('tk'),
      missionId: m.id,
      agentId: agent.id,
      title: input.title,
      prompt: input.prompt,
      dependsOn: input.dependsOn ?? [],
      parentTaskId,
      depth,
      status: m.status === 'paused' ? 'paused' : 'queued',
      createdBy: p.role === 'agent' ? `agent:${p.agentId}` : p.name,
      createdAt: now(),
      script: input.script,
      role: input.role,
      requiredTools: input.requiredTools,
      rationale: input.rationale,
    };
    this.state.tasks.push(t);
    this.store.save();
    this.store.emit({ kind: 'queue', action: 'task_created', missionId: m.id, agentId: agent.id, taskId: t.id, measured: true, data: { title: t.title, by: t.createdBy, depth, dependsOn: t.dependsOn } });
    void this.tick();
    return t;
  }

  reassignTask(p: Principal, taskId: string, agentId: string): Task {
    assertCan(p, 'task.assign');
    const t = this.task(taskId);
    if (!['queued', 'blocked', 'paused', 'failed'].includes(t.status)) throw new BadRequest(`cannot reassign a ${t.status} task`);
    const from = t.agentId;
    t.agentId = this.agent(agentId).id;
    if (t.status === 'failed' || t.status === 'paused') {
      t.status = 'queued';
      t.error = undefined;
      t.result = undefined;
    }
    const m = this.mission(t.missionId);
    if (m.status === 'failed' || m.status === 'done') m.status = 'running'; // work resumes after the decision
    this.store.save();
    this.store.emit({ kind: 'queue', action: 'reassigned', missionId: t.missionId, taskId, agentId: t.agentId, measured: true, data: { from, to: t.agentId } });
    return t;
  }

  /** Stop a running session but keep the task (status 'paused') so it can be reassigned. */
  async interruptTask(p: Principal, taskId: string): Promise<Task> {
    assertCan(p, 'task.assign');
    const t = this.task(taskId);
    const r = this.running.get(taskId);
    if (r) {
      r.reason = 'paused';
      r.abort.abort();
      for (let i = 0; i < 100 && this.running.has(taskId); i++) await new Promise((res) => setTimeout(res, 100));
    }
    return t;
  }

  cancelTask(p: Principal, taskId: string): Task {
    assertCan(p, 'mission.control');
    const t = this.task(taskId);
    const r = this.running.get(taskId);
    if (r) ((r.reason = 'cancelled'), r.abort.abort());
    if (!['done', 'failed'].includes(t.status)) t.status = 'cancelled';
    this.store.save();
    return t;
  }

  // ───────────────────────── scheduler ─────────────────────────

  runningCount(missionId?: string): number {
    return this.state.tasks.filter((t) => t.status === 'running' && (!missionId || t.missionId === missionId)).length;
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const m of this.state.missions.filter((m) => m.status === 'running')) {
        const tasks = this.state.tasks.filter((t) => t.missionId === m.id);
        for (const t of tasks.filter((t) => t.status === 'queued' || t.status === 'blocked')) {
          const deps = t.dependsOn.map((d) => this.task(d));
          if (deps.some((d) => ['failed', 'cancelled'].includes(d.status))) {
            // Not cancelled: it waits for a decision (e.g. the manager's reassignment proposal).
            if (t.status !== 'blocked' || !t.error) {
              t.status = 'blocked';
              t.error = 'aguardando decisão: uma dependência falhou ou foi cancelada';
              this.store.emit({ kind: 'queue', action: 'blocked_by_failure', missionId: m.id, taskId: t.id, agentId: t.agentId, measured: true, data: {} });
            }
            continue;
          }
          if (t.error?.startsWith('aguardando decisão')) t.error = undefined;
          const ready = deps.every((d) => d.status === 'done');
          const next = ready ? 'queued' : 'blocked';
          if (t.status !== next) {
            t.status = next;
            this.store.emit({ kind: 'queue', action: next === 'blocked' ? 'waiting_dependencies' : 'ready', missionId: m.id, taskId: t.id, agentId: t.agentId, measured: true, data: {} });
          }
          if (!ready) continue;
          const busyAgent = this.state.tasks.some((x) => x.agentId === t.agentId && x.status === 'running');
          if (busyAgent) continue; // one live session per agent identity
          if (this.runningCount(m.id) >= m.limits.maxParallelSessions || this.runningCount() >= this.state.settings.maxGlobalSessions) {
            continue; // stays in queue
          }
          t.status = 'running';
          t.startedAt = now();
          const pr = this.runSession(m, t);
          this.sessionPromises.add(pr);
          void pr.finally(() => this.sessionPromises.delete(pr));
        }
        const all = this.state.tasks.filter((t) => t.missionId === m.id);
        // Settled = nothing can move without a human decision.
        const terminal = (t: Task) => ['done', 'failed', 'cancelled'].includes(t.status);
        const stuck = (t: Task) => t.status === 'blocked' && !!t.error?.startsWith('aguardando decisão');
        if (all.length && all.every((t) => terminal(t) || stuck(t))) {
          m.status = all.every((t) => t.status === 'done') ? 'done' : 'failed';
          m.updatedAt = now();
          this.store.emit({ kind: 'mission', action: m.status, missionId: m.id, measured: true, data: {} });
        }
      }
      this.store.save();
    } finally {
      this.ticking = false;
    }
  }

  private async runSession(m: Mission, t: Task): Promise<void> {
    const agent = this.agent(t.agentId);
    const adapter = this.cfg.adapters[agent.provider];
    const slug = agent.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const sessionId = newId('ss');
    const branch = `jlcon/${slug}-${sessionId}`;
    const workdir = path.join(this.store.dir, 'workspaces', m.id, 'worktrees', `${slug}-${sessionId}`);
    const s: Session = {
      id: sessionId,
      taskId: t.id,
      missionId: m.id,
      agentId: agent.id,
      provider: agent.provider,
      simulated: adapter?.simulated ?? false,
      workdir,
      branch,
      status: 'starting',
      startedAt: now(),
    };
    t.sessionId = s.id;
    const sessionDir = path.join(this.store.dir, 'workspaces', m.id, 'sessions', s.id);
    this.state.sessions.push(s);
    const base = { missionId: m.id, sessionId: s.id, agentId: agent.id, taskId: t.id, simulated: s.simulated };
    const ctl = new AbortController();
    this.running.set(t.id, { abort: ctl });
    const tokenFile = path.join(sessionDir, 'token');
    const revokeSession = () => {
      this.tokens.revokeWhere((pr) => pr.role === 'agent' && pr.sessionId === s.id);
      try {
        fs.rmSync(tokenFile, { force: true });
      } catch {
        // A Windows file lock can delay deletion. The credential is already invalid in memory.
      }
    };
    ctl.signal.addEventListener('abort', revokeSession, { once: true });
    let baseCommit: string | undefined;
    try {
      if (!adapter) throw new Error(`o provedor ${agent.provider} não tem executor nesta JL CON (troque o provedor do agente)`);
      fs.mkdirSync(sessionDir, { recursive: true });
      await addWorktree(m.repoPath, workdir, branch);
      const depBranches = t.dependsOn.map((d) => this.task(d).result).filter((r) => r?.commit).map((r) => r!.branch!);
      if (depBranches.length) {
        const mr = await mergeInto(workdir, depBranches);
        this.store.emit({ ...base, kind: "session", action: "based_on_dependencies", measured: true, data: { merged: mr.merged, conflict: mr.conflict } });
        if (mr.conflict) throw new Error(`conflito ao juntar dependências: ${mr.conflict}`);
      }
      baseCommit = await headOf(workdir);
      // Cancellation can arrive during Git setup, before any token or child process exists.
      if (ctl.signal.aborted) {
        t.status = this.running.get(t.id)?.reason ?? 'cancelled';
        return;
      }
      // A token belongs to this run only, never the next run of the same task.
      let jlconMcp: { command: string; args: string[]; env: Record<string, string> } | undefined;
      if (this.cfg.url) {
        const token = this.tokens.issue({ role: 'agent', name: `agent:${agent.name}`, agentId: agent.id, missionId: m.id, taskId: t.id, sessionId: s.id });
        fs.writeFileSync(tokenFile, token, { mode: 0o600, flag: 'wx' });
        jlconMcp = { command: this.cfg.mcp?.command ?? process.execPath, args: this.cfg.mcp?.args ?? [], env: { JLCON_URL: this.cfg.url, JLCON_TOKEN_FILE: tokenFile, JLCON_CLIENT: `session:${agent.name}`, ELECTRON_RUN_AS_NODE: '1' } };
      }
      s.status = 'running';
      this.store.save();
      this.store.emit({ ...base, kind: 'session', action: 'started', measured: true, data: { provider: agent.provider, workdir, branch, simulated: s.simulated } });
      const prompt = this.composePrompt(m, t, agent);
      const outcome = await adapter.run({
        task: t,
        agent,
        workdir,
        prompt,
        jlconMcp,
        secret: this.secretReader(agent.provider),
        signal: ctl.signal,
        onEvent: (e) => {
          if (e.kind === 'session' && e.action === 'process') s.pid = Number(e.data.pid);
          this.store.emit({ ...base, kind: e.kind, action: e.action, measured: e.measured ?? !s.simulated, data: e.data });
        },
      });
      revokeSession();
      s.providerSessionId = outcome.providerSessionId;
      const reason = this.running.get(t.id)?.reason;
      // Measure what actually changed (git), regardless of what the provider claims.
      await commitWorktree(workdir, `${agent.name}: ${t.title}`);
      const diff = await branchDiff(m.repoPath, branch, baseCommit);
      const commit = diff.files.length ? await headOf(workdir) : undefined;
      // Only verify sessions that finished cleanly: a failed/interrupted session has nothing to verify.
      const sessionOk = !reason && !outcome.error && outcome.exitCode === 0;
      const tests = m.testCommand && sessionOk ? await this.runTests(workdir, m.testCommand) : undefined;
      const result: TaskResult = {
        summary: redact(outcome.summary),
        exitCode: outcome.exitCode,
        files: diff.files,
        linesAdded: diff.files.reduce((n, f) => n + f.added, 0),
        linesRemoved: diff.files.reduce((n, f) => n + f.removed, 0),
        tests,
        artifacts: diff.files.filter((f) => /\.(png|jpe?g|gif|mp4|webm|pdf|svg)$/i.test(f.path)).map((f) => ({ kind: 'file', path: f.path })),
        usage: outcome.usage,
        branch,
        commit,
        base: baseCommit,
      };
      t.result = result;
      const issue = deliveryIssue(t, result);
      if (reason === 'paused') t.status = 'paused';
      else if (reason === 'cancelled') t.status = 'cancelled';
      else if (outcome.error || outcome.exitCode !== 0) {
        t.status = 'failed';
        t.error = redact(outcome.error ?? `exit code ${outcome.exitCode}`);
        lastRuntimeError.set(agent.provider, t.error.slice(0, 160));
      } else if (issue) {
        t.status = 'failed';
        t.error = issue;
      } else {
        t.status = 'done';
        lastRuntimeError.delete(agent.provider);
      }
      this.store.emit({ ...base, kind: 'result', action: t.status, measured: true, data: { summary: result.summary.slice(0, 2000), error: t.error, files: result.files.length, linesAdded: result.linesAdded, linesRemoved: result.linesRemoved, tests: tests ? { passed: tests.passed, command: tests.command } : undefined, usage: result.usage, commit } });
    } catch (err) {
      t.status = 'failed';
      t.error = redact(String((err as Error).message ?? err));
      this.store.emit({ ...base, kind: 'result', action: 'failed', measured: true, data: { error: t.error } });
    } finally {
      t.endedAt = now();
      s.status = 'ended';
      s.endedAt = now();
      this.running.delete(t.id);
      ctl.signal.removeEventListener('abort', revokeSession);
      revokeSession();
      this.store.emit({ ...base, kind: 'session', action: 'ended', measured: true, data: { status: t.status } });
      this.store.save();
      void this.tick();
    }
  }

  private composePrompt(m: Mission, t: Task, a: AgentProfile): string {
    return [
      `Você é ${a.name}, ${a.role} numa equipe da JL CON.`,
      a.description ? `Sua função: ${a.description}` : '',
      `Missão: ${m.title} — ${m.goal}`,
      `Sua tarefa: ${t.title}`,
      t.prompt,
      'Trabalhe apenas dentro do diretório atual (sua cópia de trabalho). Não publique nada, não envie mensagens, não faça transações.',
      a.tools.includes('jlcon.delegate') ? 'Se precisar dividir o trabalho, use a ferramenta MCP jlcon (assign_task) dentro dos limites da missão.' : '',
      a.tools.includes('jlcon.spawn')
        ? `Você pode criar seus próprios subagentes com a ferramenta MCP jlcon (create_agent): eles rodam no seu provedor (${a.provider}) e só recebem ferramentas que você tem (${a.tools.join(', ')}). Depois passe trabalho a eles com assign_task.`
        : '',
      'Ao terminar, responda com um resumo curto do que entregou.',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private runTests(cwd: string, cmd: string[]): Promise<NonNullable<TaskResult['tests']>> {
    const { command, args, env } = verificationSpec(cwd, cmd);
    return new Promise((resolve) =>
      execFile(command, args, { cwd, timeout: 120000, windowsHide: true, env }, (err, stdout, stderr) =>
        {
          const output = String(stderr) + String(stdout); // summary (stdout) last so it survives truncation
          const m = output.match(/(?:ℹ|#) tests (\d+)/);
          const count = m ? Number(m[1]) : undefined;
          // 0 tests is not a pass: nothing was verified.
          resolve({ command: cmd.join(' '), passed: !err && count !== undefined && count > 0, count, output: redact(output).slice(-4000), ranBy: 'jlcon' });
        },
      ),
    );
  }

  // ───────────────────────── review ─────────────────────────

  async taskDiff(p: Principal, taskId: string) {
    const t = this.task(taskId);
    this.readScope(p, t.missionId);
    if (!t.result?.branch) return { files: [], patch: '' };
    return branchDiff(this.mission(t.missionId).repoPath, t.result.branch, t.result.base);
  }

  async conflicts(p: Principal, missionId: string) {
    this.readScope(p, missionId);
    const m = this.mission(missionId);
    const branches = this.state.tasks.filter((t) => t.missionId === missionId && t.status === 'done' && t.result?.commit).map((t) => t.result!.branch!);
    return predictConflicts(m.repoPath, branches);
  }

  /** Merge into the DISPOSABLE repo's main — never into the user's original project. */
  async applyTask(p: Principal, taskId: string) {
    assertCan(p, 'mission.control');
    const t = this.task(taskId);
    if (t.status !== 'done' || !t.result?.commit) throw new BadRequest('only finished tasks with changes can be applied');
    await applyBranch(this.mission(t.missionId).repoPath, t.result.branch!);
    this.store.emit({ kind: 'result', action: 'applied', missionId: t.missionId, taskId, agentId: t.agentId, measured: true, data: { branch: t.result.branch, by: p.name } });
    return { applied: t.result.branch };
  }

  // ───────────────────────── desktop control ─────────────────────────

  requestDesk(p: Principal, input: { missionId: string; agentId: string; windows: string[]; reason: string }): DeskGrant {
    assertCan(p, 'desk.request', { missionId: input.missionId });
    if (p.role === 'agent' && p.agentId !== this.agent(input.agentId).id) throw new PermissionError('agents may only request desktop access for themselves');
    if (p.role === 'agent' && !this.agent(p.agentId!).tools.includes('desk.request')) throw new PermissionError('agent has no desk.request tool');
    if (!Array.isArray(input.windows) || !input.windows.length || !input.windows.every((w) => typeof w === 'string' && w.trim())) throw new BadRequest('list the exact window titles');
    const g: DeskGrant = {
      id: newId('dg'),
      missionId: this.mission(input.missionId).id,
      agentId: this.agent(input.agentId).id,
      windows: input.windows,
      status: 'pending',
      reason: input.reason,
      requestedBy: p.name,
      createdAt: now(),
    };
    g.windows = [...new Set(input.windows.map((w) => w.trim()))]; // exact titles only, no patterns
    this.state.grants.push(g);
    this.store.save();
    this.store.emit({ kind: 'permission', action: 'desk_requested', missionId: g.missionId, agentId: g.agentId, measured: true, data: { grantId: g.id, windows: g.windows, reason: g.reason, by: p.name } });
    // "Aceitar tudo": only a live agent session asking for itself, on a running mission. Its own windows, nothing more.
    const live = p.role === 'agent' && p.agentId === g.agentId && this.state.tasks.some((t) => t.agentId === g.agentId && t.missionId === g.missionId && t.status === 'running');
    if (this.autoApprove() && live && this.mission(g.missionId).status === 'running') {
      g.status = 'granted';
      g.autoGranted = true;
      g.decidedAt = now();
      this.store.save();
      this.store.emit({ kind: 'permission', action: 'desk_granted', missionId: g.missionId, agentId: g.agentId, measured: true, data: { grantId: g.id, windows: g.windows, by: 'auto:aceitar-tudo' } });
    }
    return g;
  }

  decideDesk(p: Principal, grantId: string, decision: 'granted' | 'denied' | 'revoked'): DeskGrant {
    assertCan(p, 'desk.decide');
    const g = this.state.grants.find((x) => x.id === grantId);
    if (!g) throw new NotFound('grant not found');
    if (decision === 'granted' && this.mission(g.missionId).status === 'cancelled') throw new BadRequest('mission cancelled');
    g.status = decision;
    g.decidedAt = now();
    this.store.save();
    this.store.emit({ kind: 'permission', action: `desk_${decision}`, missionId: g.missionId, agentId: g.agentId, measured: true, data: { grantId, windows: g.windows, by: p.name } });
    return g;
  }

  async deskAct(p: Principal, input: { window: string; action: 'click'; target: string }) {
    assertCan(p, 'desk.act', { agentId: p.agentId });
    const agent = this.agent(p.agentId!);
    const grant = this.state.grants.find((g) => g.agentId === agent.id && g.missionId === p.missionId && g.status === 'granted' && Array.isArray(g.windows) && g.windows.includes(input.window));
    const session = this.activeSession(p);
    const base = { missionId: p.missionId, agentId: agent.id, taskId: p.taskId, sessionId: p.sessionId, simulated: session?.simulated };
    if (!grant) {
      this.store.emit({ ...base, kind: 'desk', action: 'refused', measured: true, data: { window: input.window, target: input.target, reason: 'sem autorização para esta janela' } });
      throw new PermissionError(`no desktop grant for window "${input.window}"`);
    }
    this.assertLivePrincipal(p);
    if (!agent.tools.includes('desk.request')) throw new PermissionError('agent has no desk.request tool');
    if (input.action !== 'click' || typeof input.target !== 'string' || !input.target.trim()) throw new BadRequest('a named click target is required');
    if (!this.cfg.desk) throw new BadRequest('desktop control not available on this machine');
    const r = await this.cfg.desk.click(agent.name, input.window, input.target);
    this.store.emit({ ...base, kind: 'desk', action: r.ok ? 'click' : 'click_failed', measured: true, data: { window: input.window, handle: r.handle, target: input.target, reply: r.reply, startedAt: r.startedAt, endedAt: r.endedAt, cursor: agent.name, color: agent.color } });
    return r;
  }

  // ───────────────────────── progress ─────────────────────────

  progress(p: Principal, missionId?: string) {
    missionId = this.readScope(p, missionId);
    const missions = this.state.missions.filter((m) => !missionId || m.id === missionId);
    return missions.map((m) => {
      const tasks = this.state.tasks.filter((t) => t.missionId === m.id);
      return {
        mission: m,
        counts: Object.fromEntries(['queued', 'blocked', 'running', 'paused', 'done', 'failed', 'cancelled'].map((s) => [s, tasks.filter((t) => t.status === s).length])),
        tasks,
        grants: this.state.grants.filter((g) => g.missionId === m.id),
      };
    });
  }

  metrics(p: Principal, missionId?: string): AgentMetrics[] {
    missionId = this.readScope(p, missionId);
    const nowMs = Date.now();
    const events = this.store.events({ missionId, limit: 5000 });
    return this.listAgents(p).map((a) => {
      const tasks = this.state.tasks.filter((t) => t.agentId === a.id && (!missionId || t.missionId === missionId));
      const running = tasks.find((t) => t.status === 'running');
      let activeMs = 0;
      let waitingMs = 0;
      for (const t of tasks) {
        const created = Date.parse(t.createdAt);
        const started = t.startedAt ? Date.parse(t.startedAt) : undefined;
        const ended = t.endedAt ? Date.parse(t.endedAt) : undefined;
        if (started) {
          activeMs += (ended ?? nowMs) - started;
          waitingMs += started - created;
        } else if (['queued', 'blocked', 'paused'].includes(t.status)) waitingMs += nowMs - created;
      }
      const done = tasks.filter((t) => t.status === 'done');
      const mine = events.filter((e) => e.agentId === a.id && e.kind !== 'queue');
      const last = mine.at(-1);
      const status: AgentMetrics['status'] = running
        ? 'running'
        : tasks.some((t) => t.status === 'blocked')
          ? 'blocked'
          : tasks.some((t) => t.status === 'queued')
            ? 'queued'
            : tasks.some((t) => t.status === 'paused')
              ? 'paused'
              : 'idle';
      const results = tasks.map((t) => t.result).filter(Boolean) as TaskResult[];
      return {
        agentId: a.id,
        status,
        currentTask: running?.title,
        provider: a.provider,
        simulated: this.cfg.adapters[a.provider]?.simulated ?? false,
        activeMs,
        waitingMs,
        tasksDone: done.length,
        tasksFailed: tasks.filter((t) => t.status === 'failed').length,
        testsPassed: results.filter((r) => r.tests?.passed).length,
        testsFailed: results.filter((r) => r.tests && r.tests.count !== 0 && !r.tests.passed).length,
        files: new Set(results.flatMap((r) => r.files.map((f) => f.path))).size,
        linesAdded: results.reduce((n, r) => n + r.linesAdded, 0),
        linesRemoved: results.reduce((n, r) => n + r.linesRemoved, 0),
        artifacts: results.reduce((n, r) => n + r.artifacts.length, 0),
        deskActions: mine.filter((e) => e.kind === 'desk' && e.action === 'click').length,
        lastAction: last ? `${last.kind}:${last.action}` : undefined,
        lastActionAt: last?.ts,
      };
    });
  }
}
