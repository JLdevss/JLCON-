import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Store, newId, now, redact } from './store.js';
import { assertVerificationCommand, verificationSpec } from '../adapters/verification.js';
import { assertCan, TokenRegistry, PermissionError } from './permissions.js';
import type { AgentLook, AgentProfile, AgentTool, DeskGrant, Mission, MissionLimits, Principal, ProviderId, ScriptStep, Session, Task, TaskResult } from './types.js';
import { ALL_AGENT_TOOLS, AUTONOMY_TOOLS } from './types.js';

/** Error prefix of a task that waits for the owner to approve full PC access for its mission. */
export const WAIT_FULL = 'aguardando autorização: acesso total ao PC';
/** A dependency failed: the task waits for a decision (e.g. the manager's reassignment proposal). */
const WAIT_DEP = 'aguardando decisão: uma dependência falhou ou foi cancelada';
/** A desktop task can't work without "Autonomia total" and the mission's full-access approval. Waits, spends no quota. */
const WAIT_DESKTOP_OFF = 'aguardando decisão: ligue a Autonomia total para o agente mexer no seu computador';
const WAIT_DESKTOP_NO = 'aguardando decisão: o acesso ao PC desta missão foi recusado ou revogado';
/** Providers whose CLI actually changes behaviour with full access (the others are text-only). */
const FULL_ACCESS_PROVIDERS = new Set<string>(['codex-cli', 'claude-code', 'gemini-cli']);
import type { Adapter } from '../adapters/types.js';
import { addWorktree, applyBranch, branchDiff, commitWorktree, createDisposableRepo, headOf, mergeInto, predictConflicts } from '../git/workspace.js';
import { lastRuntimeError } from '../adapters/detect.js';
import { checkDeskCommand, DESK_SYSTEM_VERBS, deskReplyForLog, isDeskAction } from '../adapters/deskcrew.js';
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

export function deliveryIssue(t: Task, result: TaskResult, deskActions = 0): string | undefined {
  // A desktop task delivers actions on the screen, not files: at least one must have worked (looking doesn't count).
  if (t.role === 'desktop') return deskActions > 0 ? undefined : 'O agente encerrou sem fazer nada na tela pelo Deskcrew (só olhou, ou as ações falharam).';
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
  desk?: {
    click: (agentName: string, window: string, target: string) => Promise<{ ok: boolean; reply: string; handle?: string; startedAt: string; endedAt: string }>;
    /** Any allowed Deskcrew command as this agent (scope 'desktop', Autonomia total). */
    run?: (agentName: string, verb: string, args: string[], window?: string, signal?: AbortSignal) => Promise<{ ok: boolean; reply: string; startedAt: string; endedAt: string }>;
  };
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

const LIMIT_MIN: Record<keyof MissionLimits, number> = { maxParallelSessions: 1, maxTasks: 1, maxDelegationDepth: 0 };

/** Keep only known limit keys, each a whole number within range; NaN or junk would silently disable a cap. */
export function cleanLimits(limits: unknown): Partial<MissionLimits> {
  const out: Partial<MissionLimits> = {};
  if (limits === undefined || limits === null) return out;
  if (typeof limits !== 'object' || Array.isArray(limits)) throw new BadRequest('limits must be an object');
  for (const [k, v] of Object.entries(limits as Record<string, unknown>)) {
    if (!(k in LIMIT_MIN)) continue;
    const key = k as keyof MissionLimits;
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < LIMIT_MIN[key] || n > 10_000) {
      throw new BadRequest(`invalid ${key}: expected a whole number >= ${LIMIT_MIN[key]}`);
    }
    out[key] = n;
  }
  return out;
}

export class Service {
  readonly store: Store;
  readonly tokens = new TokenRegistry();
  private cfg: ServiceConfig;
  private running = new Map<string, { abort: AbortController; reason?: 'paused' | 'cancelled' }>();
  private timer?: NodeJS.Timeout;
  private ticking = false;
  /** Successful desktop actions per session (not only looks): what a desktop task delivers. */
  private deskActs = new Map<string, number>();
  /** Tasks whose failure the manager is answering by itself right now: their mission must not settle meanwhile. */
  readonly settleHold = new Set<string>();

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
    this.state.clients = [...(this.state.clients ?? []).filter((c) => c.provider !== provider), { provider, name, tokenHash, createdAt: now() }];
    this.store.save();
    this.store.emit({ kind: 'permission', action: 'client_connected', measured: true, data: { provider, name, by: p.name } });
    return token;
  }

  revokeClient(p: Principal, provider: string) {
    assertCan(p, 'secrets');
    this.state.clients = (this.state.clients ?? []).filter((c) => c.provider !== provider);
    this.store.save();
    this.store.emit({ kind: 'permission', action: 'client_disconnected', measured: true, data: { provider, by: p.name } });
  }

  hasDesktop(): boolean { return !!this.cfg.desk?.run; }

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

  // ───────────────────────── "Autonomia total" (owner opt-in) ─────────────────────────

  /** On = every agent gets full PC and desktop tools (pc.full, desk.full…). Each mission still needs the owner's
   *  approval for full access, given automatically when "Aceitar tudo" is also on. Off = everything is taken back. */
  autonomy(): boolean {
    return this.state.settings.autonomy?.enabled === true;
  }

  setAutonomy(p: Principal, enabled: boolean) {
    assertCan(p, 'settings'); // owner only: never an AI client or an agent
    if (this.autonomy() === enabled) return this.state.settings;
    this.state.settings.autonomy = { enabled, by: p.name, since: now() };
    if (enabled) {
      for (const a of this.state.agents) this.widenForAutonomy(a);
    } else {
      // Take back exactly what it gave: tools, approvals, and sessions running without a sandbox.
      for (const a of this.state.agents) {
        if (a.toolsBeforeAutonomy) a.tools = a.toolsBeforeAutonomy;
        delete a.toolsBeforeAutonomy;
      }
      for (const g of this.state.grants.filter((x) => (x.scope === 'pc' || x.scope === 'desktop') && (x.status === 'granted' || x.status === 'pending'))) {
        g.status = 'revoked';
        g.decidedAt = now();
        this.store.emit({ kind: 'permission', action: 'desk_revoked', missionId: g.missionId, agentId: g.agentId, measured: true, data: { grantId: g.id, scope: g.scope, by: p.name, reason: 'Autonomia total desligada' } });
      }
      // "Parar tudo": missions working (or waiting) with full access or on the desktop are paused, not left half-running.
      // Their tasks don't restart in the sandbox by themselves; the owner resumes them with "Iniciar".
      const live = new Set(this.state.sessions.filter((x) => x.status !== 'ended' && (x.fullAccess || this.state.tasks.some((t) => t.id === x.taskId && t.role === 'desktop'))).map((x) => x.missionId));
      for (const t of this.state.tasks) if (t.status === 'blocked' && t.error?.startsWith(WAIT_FULL)) live.add(t.missionId);
      for (const id of live) this.haltMission(id, p.name, 'Autonomia total desligada');
    }
    this.store.save();
    this.store.emit({ kind: 'permission', action: enabled ? 'autonomy_on' : 'autonomy_off', measured: true, data: { by: p.name } });
    void this.tick();
    return this.state.settings;
  }

  /** Pause a mission without a permission check (internal safety stops). Same effect as pauseMission. */
  private haltMission(missionId: string, by: string, reason: string) {
    const m = this.mission(missionId);
    if (m.status !== 'running') return;
    m.status = 'paused';
    m.updatedAt = now();
    for (const t of this.state.tasks.filter((x) => x.missionId === missionId)) {
      if (t.status === 'queued' || t.status === 'blocked') {
        t.status = 'paused';
        if (t.error?.startsWith(WAIT_FULL) || t.error === WAIT_DESKTOP_OFF || t.error === WAIT_DESKTOP_NO) t.error = undefined;
      }
      const r = this.running.get(t.id);
      if (r) ((r.reason = 'paused'), r.abort.abort());
    }
    this.store.save();
    this.store.emit({ kind: 'mission', action: 'paused', missionId, measured: true, data: { by, reason } });
  }

  /** A revocation counts only if it happened after "Autonomia total" was last turned on (turning it off revokes everything). */
  private revokedNow(g: DeskGrant | undefined): boolean {
    if (!g || (g.status !== 'revoked' && g.status !== 'denied')) return false;
    const since = this.state.settings.autonomy?.since;
    return !since || !g.decidedAt || g.decidedAt >= since;
  }

  private widenForAutonomy(a: AgentProfile) {
    if (!a.toolsBeforeAutonomy) a.toolsBeforeAutonomy = [...a.tools];
    a.tools = [...new Set([...a.tools, ...AUTONOMY_TOOLS])];
  }

  /** Full access for this task's run: 'full' (approved), 'sandbox' (not applicable or refused) or 'wait' (asked the owner). */
  private fullGate(m: Mission, t: Task): 'full' | 'sandbox' | 'wait' {
    const agent = this.agent(t.agentId);
    if (!this.autonomy() || !agent.tools.includes('pc.full') || !FULL_ACCESS_PROVIDERS.has(agent.provider)) return 'sandbox';
    const g = this.state.grants.filter((x) => x.scope === 'pc' && x.missionId === m.id && x.agentId === agent.id).at(-1);
    if (g?.status === 'granted') return 'full';
    if (g?.status === 'pending') return 'wait';
    // Refused or revoked by the owner: the answer stands for this mission ("Aceitar tudo" doesn't overrule it).
    if (this.revokedNow(g)) return 'sandbox';
    const fresh: DeskGrant = { id: newId('dg'), missionId: m.id, agentId: agent.id, windows: [], scope: 'pc', status: 'pending', reason: `Acesso total ao PC para "${t.title}"`, requestedBy: 'gerente', createdAt: now() };
    this.state.grants.push(fresh);
    this.store.emit({ kind: 'permission', action: 'full_requested', missionId: m.id, agentId: agent.id, taskId: t.id, measured: true, data: { grantId: fresh.id, scope: 'pc' } });
    if (this.autoApprove()) {
      this.autoGrant(fresh);
      return 'full';
    }
    return 'wait';
  }

  private autoGrant(g: DeskGrant) {
    g.status = 'granted';
    g.autoGranted = true;
    g.decidedAt = now();
    this.store.emit({ kind: 'permission', action: g.scope === 'pc' ? 'full_granted' : 'desk_granted', missionId: g.missionId, agentId: g.agentId, measured: true, data: { grantId: g.id, scope: g.scope ?? 'windows', windows: g.windows, by: 'auto:aceitar-tudo' } });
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
    return this.state.agents.filter((a) => (!floor || a.floor === floor) && (!members || members.has(a.id) || a.id === p.agentId));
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

  createAgent(p: Principal, input: Partial<AgentProfile> & { name: string; role: string }): AgentProfile {
    assertCan(p, 'agent.create');
    if (!input.name?.trim()) throw new BadRequest('name required');
    if (this.state.agents.some((a) => a.name.toLowerCase() === input.name.trim().toLowerCase())) throw new BadRequest(`agent "${input.name}" already exists`);
    const tools = this.validTools(input.tools ?? ['fs.write', 'shell', 'jlcon.read']);
    this.assertProvider(input.provider);
    const a: AgentProfile = {
      id: newId('ag'),
      name: input.name.trim(),
      role: input.role,
      description: input.description ?? '',
      story: input.story ?? '',
      avatar: input.avatar ?? input.name.trim().slice(0, 2).toUpperCase(),
      color: input.color && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : COLORS[this.state.agents.length % COLORS.length],
      provider: input.provider ?? 'codex-cli',
      model: input.model,
      look: input.look ? sanitizeLook(input.look) : undefined,
      tools,
      floor: input.floor ?? 'Térreo',
      createdBy: p.role === 'agent' ? `agent:${p.agentId}` : p.name,
      createdAt: now(),
      updatedAt: now(),
    };
    if (this.autonomy()) this.widenForAutonomy(a); // restored when "Autonomia total" is turned off
    this.state.agents.push(a);
    this.store.save();
    this.store.emit({ kind: 'agent', action: 'created', agentId: a.id, measured: true, data: { name: a.name, role: a.role, by: a.createdBy } });
    return a;
  }

  private validTools(tools: string[]): AgentTool[] {
    for (const t of tools) if (!ALL_AGENT_TOOLS.includes(t as AgentTool)) throw new BadRequest(`unknown tool ${t}`);
    return [...new Set(tools)] as AgentTool[];
  }

  updateAgent(p: Principal, id: string, patch: Partial<AgentProfile>): AgentProfile {
    const a = this.agent(id);
    const permissionBearing = patch.tools !== undefined || patch.provider !== undefined || patch.model !== undefined;
    assertCan(p, permissionBearing ? 'agent.edit.tools' : 'agent.edit');
    this.assertProvider(patch.provider);
    // Agents created by an AI identity belong to it: another AI (or a header-labelled operator) can't edit them.
    if (p.role === 'operator' && a.createdBy.startsWith('ai:') && a.createdBy !== p.name) throw new PermissionError(`o agente "${a.name}" pertence a ${a.createdBy}; só ele ou o dono podem editá-lo`);
    const editable: (keyof AgentProfile)[] = ['name', 'role', 'description', 'story', 'avatar', 'color', 'floor', 'provider', 'model', 'tools', 'look'];
    for (const k of editable) {
      if (patch[k] === undefined) continue;
      if (k === 'tools') {
        a.tools = this.validTools(patch.tools as string[]);
        // Edited while "Autonomia total" is on: the form shows the widened list, so only what the owner unticked
        // leaves the saved one. Turning it off then returns the agent's own tools, never the widened ones.
        if (this.autonomy() && a.toolsBeforeAutonomy) a.toolsBeforeAutonomy = a.toolsBeforeAutonomy.filter((x) => a.tools.includes(x));
      }
      else if (k === 'color' && !/^#[0-9a-f]{6}$/i.test(String(patch.color))) throw new BadRequest('color must be #rrggbb');
      else if (k === 'look') a.look = sanitizeLook(patch.look);
      else (a as unknown as Record<string, unknown>)[k] = patch[k];
    }
    a.updatedAt = now();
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
      limits: { maxParallelSessions: 4, maxTasks: 50, maxDelegationDepth: 2, ...cleanLimits(input.limits) },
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
    m.limits = { ...m.limits, ...cleanLimits(limits) };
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

  /** Delete missions for good (owner only): stops what still runs, then removes their tasks, sessions, approvals,
   *  decisions, reports, chat, events and working folder (the disposable repo and its copies). Agents stay.
   *  'all' also clears the general chat with the manager and the planner's scratch folders. */
  async deleteMissions(p: Principal, ids: string[] | 'all'): Promise<{ deleted: number; events: number; leftovers: string[] }> {
    assertCan(p, 'settings'); // the owner's history: never an AI client or an agent
    const all = ids === 'all';
    if (!all && (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string'))) throw new BadRequest('ids must be a list of mission ids');
    const targets = all ? this.state.missions.map((m) => m.id) : [...new Set(ids.map((id) => this.mission(id).id))];
    if (targets.some(id => !/^ms_[a-z0-9_-]+$/i.test(id))) throw new BadRequest('Identificador de missão inválido.');
    for (const folder of all ? ['workspaces','planner'] : ['workspaces']) {
      const info = fs.lstatSync(path.join(this.store.dir,folder), {throwIfNoEntry:false});
      if (info && (!info.isDirectory() || info.isSymbolicLink())) throw new BadRequest('Diretório externo de missões. Limpeza cancelada.');
    }
    const set = new Set(targets);
    // 1. Stop everything first: running sessions write into the folders we are about to remove.
    for (const id of targets) {
      for (const t of this.state.tasks.filter((x) => x.missionId === id)) {
        const r = this.running.get(t.id);
        if (r) ((r.reason = 'cancelled'), r.abort.abort());
        if (!['done', 'failed', 'cancelled'].includes(t.status)) t.status = 'cancelled';
      }
      const m = this.mission(id);
      if (m.status !== 'done' && m.status !== 'failed') m.status = 'cancelled';
      this.tokens.revokeWhere((pr) => pr.missionId === id);
    }
    const busy = () => this.state.tasks.some((t) => set.has(t.missionId) && this.running.has(t.id));
    for (let i = 0; i < 300 && busy(); i++) await new Promise((r) => setTimeout(r, 100));
    if (busy()) throw new BadRequest('uma sessão ainda está encerrando; tente apagar de novo em alguns segundos');
    // 2. Remove every record that belongs to these missions.
    const taskIds = new Set(this.state.tasks.filter((t) => set.has(t.missionId)).map((t) => t.id));
    const st = this.state;
    st.missions = st.missions.filter((m) => !set.has(m.id));
    st.tasks = st.tasks.filter((t) => !set.has(t.missionId));
    st.sessions = st.sessions.filter((s) => !set.has(s.missionId));
    st.grants = st.grants.filter((g) => !set.has(g.missionId));
    st.proposals = st.proposals.filter((x) => !set.has(x.missionId));
    st.reports = st.reports.filter((r) => !set.has(r.missionId));
    st.chat = all ? [] : st.chat.filter((c) => !c.missionId || !set.has(c.missionId));
    for (const id of taskIds) this.settleHold.delete(id);
    const events = this.store.forgetEvents(
      (e) => (!!e.missionId && set.has(e.missionId)) || (!!e.taskId && taskIds.has(e.taskId)) || (all && e.action === 'manager_message'),
    );
    this.store.saveClean();
    // 3. Their folders. A file Windows still holds is retried; what can't go now is listed for the owner.
    const leftovers: string[] = [];
    const remove = (dir: string) => {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        leftovers.push(dir);
      }
    };
    for (const id of targets) remove(path.join(this.store.dir, 'workspaces', id));
    if (all) {
      const planner = path.join(this.store.dir, 'planner');
      if (fs.existsSync(planner)) for (const d of fs.readdirSync(planner)) remove(path.join(planner, d));
    }
    this.store.emit({ kind: 'mission', action: 'deleted', measured: true, data: { count: targets.length, all, events, by: p.name, leftovers } });
    return { deleted: targets.length, events, leftovers };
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
      if (!this.state.tasks.some((t) => t.missionId === m.id && t.agentId === agent.id)) throw new PermissionError('delegate must be a member of the mission');
      parentTaskId = p.taskId;
    }
    if (parentTaskId) {
      const parent = this.task(parentTaskId);
      if (parent.missionId !== m.id) throw new BadRequest('parent from another mission');
      depth = parent.depth + 1;
    }
    if (depth > m.limits.maxDelegationDepth) throw new BadRequest(`delegation depth ${depth} exceeds limit ${m.limits.maxDelegationDepth}`);
    const count = this.state.tasks.filter((t) => t.missionId === m.id).length - (m.turnStart ?? 0);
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
        const tasks = this.state.tasks.filter((t) => t.missionId === m.id).slice(m.turnStart ?? 0);
        for (const t of tasks.filter((t) => t.status === 'queued' || t.status === 'blocked')) {
          const deps = t.dependsOn.map((d) => this.task(d));
          if (deps.some((d) => ['failed', 'cancelled'].includes(d.status))) {
            // Not cancelled: it waits for a decision (e.g. the manager's reassignment proposal).
            if (t.status !== 'blocked' || !t.error) {
              t.status = 'blocked';
              t.error = WAIT_DEP;
              this.store.emit({ kind: 'queue', action: 'blocked_by_failure', missionId: m.id, taskId: t.id, agentId: t.agentId, measured: true, data: {} });
            }
            continue;
          }
          if (t.error === WAIT_DEP) t.error = undefined;
          const ready = deps.every((d) => d.status === 'done');
          // Ready, but full PC access for this mission still needs the owner's yes ("Aceitar tudo" answers by itself).
          const gate = ready ? this.fullGate(m, t) : 'sandbox';
          if (ready && gate === 'sandbox' && t.role === 'desktop') {
            // Without full access a desktop task can't do anything: it waits for the owner instead of burning a run.
            const why = this.autonomy() ? WAIT_DESKTOP_NO : WAIT_DESKTOP_OFF;
            if (t.status !== 'blocked' || t.error !== why) {
              t.status = 'blocked';
              t.error = why;
              this.store.emit({ kind: 'queue', action: 'waiting_owner', missionId: m.id, taskId: t.id, agentId: t.agentId, measured: true, data: { reason: why } });
            }
            continue;
          }
          const next = ready && gate !== 'wait' ? 'queued' : 'blocked';
          const waitError = gate === 'wait' ? WAIT_FULL : undefined;
          if (t.status !== next || (next === 'blocked' && (t.error ?? undefined) !== waitError)) {
            t.status = next;
            t.error = waitError;
            this.store.emit({ kind: 'queue', action: gate === 'wait' ? 'waiting_full_access' : next === 'blocked' ? 'waiting_dependencies' : 'ready', missionId: m.id, taskId: t.id, agentId: t.agentId, measured: true, data: {} });
          }
          if (!ready || gate === 'wait') continue;
          const busyAgent = this.state.tasks.some((x) => x.agentId === t.agentId && x.status === 'running');
          if (busyAgent) continue; // one live session per agent identity
          if (this.runningCount(m.id) >= m.limits.maxParallelSessions || this.runningCount() >= this.state.settings.maxGlobalSessions) {
            continue; // stays in queue
          }
          t.status = 'running';
          t.startedAt = now();
          const pr = this.runSession(m, t, gate === 'full');
          this.sessionPromises.add(pr);
          void pr.finally(() => this.sessionPromises.delete(pr));
        }
        const all = this.state.tasks.filter((t) => t.missionId === m.id).slice(m.turnStart ?? 0);
        // Settled = nothing can move without a human decision.
        const terminal = (t: Task) => ['done', 'failed', 'cancelled'].includes(t.status);
        const stuck = (t: Task) => t.status === 'blocked' && !!t.error?.startsWith('aguardando decisão');
        if (all.length && !all.some((t) => this.settleHold.has(t.id)) && all.every((t) => terminal(t) || stuck(t))) {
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

  private async runSession(m: Mission, t: Task, fullAccess = false): Promise<void> {
    const profile = this.agent(t.agentId);
    const agent = { ...profile, ...(m.plan?.executor === profile.provider ? m.plan.execution : undefined) };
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
      ...(fullAccess ? { fullAccess: true } : {}),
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
      const depBranches = t.dependsOn.map((d) => this.task(d).result).filter((r) => r?.commit).map((r) => r!.commit!);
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
      this.store.emit({ ...base, kind: 'session', action: 'started', measured: true, data: { provider: agent.provider, model: agent.model, effort: agent.effort, speed: agent.speed, workdir, branch, simulated: s.simulated, fullAccess } });
      const prompt = this.composePrompt(m, t, agent, fullAccess);
      const outcome = await adapter.run({
        task: t,
        agent,
        workdir,
        prompt,
        jlconMcp,
        secret: this.secretReader(agent.provider),
        signal: ctl.signal,
        fullAccess,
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
      const tests = m.testCommand && t.role !== 'desktop' && t.role !== 'direta' && sessionOk ? await this.runTests(workdir, m.testCommand) : undefined;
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
      const deskDone = this.deskActs.get(s.id) ?? 0;
      const issue = deliveryIssue(t, result, deskDone);
      const deskFailure = t.role === 'desktop' && !deskDone ? this.store.events({ taskId: t.id, limit: 100 })
        .filter(e => e.sessionId === s.id && e.kind === 'desk' && e.data.ok === false).at(-1) : undefined;
      if (reason === 'paused') t.status = 'paused';
      else if (reason === 'cancelled') t.status = 'cancelled';
      else if (outcome.error || outcome.exitCode !== 0) {
        t.status = 'failed';
        t.error = redact(outcome.error ?? `exit code ${outcome.exitCode}`);
        lastRuntimeError.set(agent.provider, t.error.slice(0, 160));
      } else if (issue) {
        t.status = 'failed';
        t.error = deskFailure ? String(deskFailure.data.reason || ('Deskcrew não executou ' + deskFailure.data.command + '. Verifique se a janela está aberta e se o Windows permite controlá-la.')) : issue;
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
      this.deskActs.delete(s.id);
      ctl.signal.removeEventListener('abort', revokeSession);
      revokeSession();
      this.store.emit({ ...base, kind: 'session', action: 'ended', measured: true, data: { status: t.status } });
      this.store.save();
      void this.tick();
    }
  }

  private composePrompt(m: Mission, t: Task, a: AgentProfile, fullAccess = false): string {
    const desktop = fullAccess && this.autonomy() && a.tools.includes('desk.full');
    return [
      `Você é ${a.name}, ${a.role} numa equipe da JL CON.`,
      a.description ? `Sua função: ${a.description}` : '',
      `Missão: ${m.title} — ${m.goal}`,
      `Sua tarefa: ${t.title}`,
      t.prompt,
      fullAccess
        ? 'O dono deste computador ligou a Autonomia total e aprovou acesso total para esta missão: você pode trabalhar fora do diretório atual, usar a rede e rodar comandos. Use isso só para o que a tarefa pede. Não faça compras nem transações financeiras e não envie mensagens em nome do dono, a menos que a tarefa peça isso explicitamente.'
        : 'Trabalhe apenas dentro do diretório atual (sua cópia de trabalho). Não publique nada, não envie mensagens, não faça transações.',
      desktop
        ? [
            'Você controla o desktop pela ferramenta MCP jlcon "desktop_act" (Deskcrew, com o seu próprio cursor). Cada chamada é um comando:',
            '- {"command":"launch","args":["brave","https://www.youtube.com/results?search_query=ai+engineering"]} abre um app (com argumentos, como uma URL);',
            '- Para executar um comando no CMD em segundo plano, use {"command":"run","args":["cmd.exe /d /c ver","--ms","30000"]}. Substitua ver pelo comando solicitado. Não abra um terminal interativo. Confira o retorno e informe o resultado.',
            '- {"command":"windows"} lista as janelas; {"command":"see","window":"<título>"} lê os controles de uma janela;',
            '- {"command":"click","window":"<título>","args":["Nome do controle"]}; {"command":"type","window":"<título>","args":["texto"]}; {"command":"key","args":["enter"]};',
            '- {"command":"wait","args":["texto que deve aparecer"]}. Outros comandos: scroll, select, set, focus, close, shot, apps.',
            'A autorização para esta missão já foi concedida na JL CON. Use desktop_act diretamente. Não use outro MCP de navegador. Se houver recusa, pare e informe o motivo. Confira o resultado com see antes de terminar.',
          ].join('\n')
        : '',
      a.tools.includes('jlcon.delegate') ? 'Se precisar dividir o trabalho, use a ferramenta MCP jlcon (assign_task) dentro dos limites da missão.' : '',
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

  requestDesk(p: Principal, input: { missionId: string; agentId: string; windows?: string[]; reason: string; scope?: 'windows' | 'desktop' }): DeskGrant {
    assertCan(p, 'desk.request', { missionId: input.missionId });
    if (p.role === 'agent' && p.agentId !== this.agent(input.agentId).id) throw new PermissionError('agents may only request desktop access for themselves');
    if (p.role === 'agent' && !this.agent(p.agentId!).tools.includes('desk.request')) throw new PermissionError('agent has no desk.request tool');
    if (input.scope === 'desktop') return this.requestWholeDesktop(p, this.mission(input.missionId), this.agent(input.agentId), String(input.reason ?? ''));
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

  /** One approval for the whole desktop (any window, every allowed Deskcrew command) for this agent in this mission.
   *  Needs "Autonomia total" and desk.full; "Aceitar tudo" grants it to a live session by itself. */
  private requestWholeDesktop(p: Principal, m: Mission, agent: AgentProfile, reason: string): DeskGrant {
    if (!this.autonomy()) throw new PermissionError('controle do desktop inteiro exige a Autonomia total ligada pelo dono');
    if (!agent.tools.includes('desk.full')) throw new PermissionError('agent has no desk.full tool');
    const open = this.state.grants.filter((g) => g.scope === 'desktop' && g.missionId === m.id && g.agentId === agent.id && (g.status === 'granted' || g.status === 'pending')).at(-1);
    if (open) return open;
    const g: DeskGrant = { id: newId('dg'), missionId: m.id, agentId: agent.id, windows: ['*'], scope: 'desktop', status: 'pending', reason: reason || 'Controlar o desktop nesta missão', requestedBy: p.name, createdAt: now() };
    this.state.grants.push(g);
    this.store.emit({ kind: 'permission', action: 'desk_requested', missionId: g.missionId, agentId: g.agentId, measured: true, data: { grantId: g.id, scope: 'desktop', reason: g.reason, by: p.name } });
    const live = p.role === 'agent' && p.agentId === agent.id && this.state.tasks.some((t) => t.agentId === agent.id && t.missionId === m.id && t.status === 'running');
    if (this.autoApprove() && live && m.status === 'running') this.autoGrant(g);
    this.store.save();
    return g;
  }

  decideDesk(p: Principal, grantId: string, decision: 'granted' | 'denied' | 'revoked'): DeskGrant {
    assertCan(p, 'desk.decide');
    const g = this.state.grants.find((x) => x.id === grantId);
    if (!g) throw new NotFound('grant not found');
    if (decision === 'granted' && this.mission(g.missionId).status === 'cancelled') throw new BadRequest('mission cancelled');
    if (decision === 'granted' && (g.scope === 'pc' || g.scope === 'desktop') && !this.autonomy()) throw new BadRequest('ligue a Autonomia total antes de aprovar acesso total');
    g.status = decision;
    g.decidedAt = now();
    this.store.save();
    this.store.emit({ kind: 'permission', action: `${g.scope === 'pc' ? 'full' : 'desk'}_${decision}`, missionId: g.missionId, agentId: g.agentId, measured: true, data: { grantId, scope: g.scope ?? 'windows', windows: g.windows, by: p.name } });
    // Taking back full access stops what runs with it now: the mission is paused (the owner resumes it with "Iniciar",
    // and then it runs in the sandbox). Taking back the desktop makes every further desktop command fail.
    if (g.scope === 'pc' && decision !== 'granted') {
      const live = this.state.sessions.some((s) => s.status !== 'ended' && s.missionId === g.missionId && s.agentId === g.agentId && (s.fullAccess || this.task(s.taskId).role === 'desktop'));
      if (live) this.haltMission(g.missionId, p.name, 'acesso total revogado');
    }
    // A task waiting for this answer starts now (with or without the sandbox).
    if (g.scope === 'pc') void this.tick();
    return g;
  }

  async deskAct(p: Principal, input: { window?: string; action?: string; command?: string; target?: string; args?: string[] }) {
    assertCan(p, 'desk.act', { agentId: p.agentId });
    const agent = this.agent(p.agentId!);
    const verb = input.command ?? input.action;
    // Anything but a named click in an exactly-authorised window goes through the whole-desktop path.
    if (verb !== 'click' || input.args !== undefined || input.target === undefined) return this.deskRunCommand(p, agent, String(verb ?? ''), input.args ?? [], input.window);
    const win = input.window;
    if (typeof win !== 'string') throw new BadRequest('window required');
    // Exact titles only: the '*' of a whole-desktop grant never matches here.
    const grant = this.state.grants.find((g) => g.agentId === agent.id && g.missionId === p.missionId && g.status === 'granted' && (g.scope ?? 'windows') === 'windows' && Array.isArray(g.windows) && g.windows.includes(win));
    const session = this.activeSession(p);
    const base = { missionId: p.missionId, agentId: agent.id, taskId: p.taskId, sessionId: p.sessionId, simulated: session?.simulated };
    if (!grant) {
      // No exact-window grant, but the whole desktop may be authorised (Autonomia total).
      if (this.autonomy() && agent.tools.includes('desk.full')) return this.deskRunCommand(p, agent, 'click', [String(input.target)], input.window);
      this.store.emit({ ...base, kind: 'desk', action: 'refused', measured: true, data: { window: input.window, target: input.target, reason: 'sem autorização para esta janela' } });
      throw new PermissionError(`no desktop grant for window "${input.window}"`);
    }
    this.assertLivePrincipal(p);
    if (!agent.tools.includes('desk.request')) throw new PermissionError('agent has no desk.request tool');
    if (typeof input.target !== 'string' || !input.target.trim()) throw new BadRequest('a named click target is required');
    if (!this.cfg.desk) throw new BadRequest('desktop control not available on this machine');
    const r = await this.cfg.desk.click(agent.name, win, input.target);
    if (r.ok && p.sessionId) this.deskActs.set(p.sessionId, (this.deskActs.get(p.sessionId) ?? 0) + 1);
    this.store.emit({ ...base, kind: 'desk', action: r.ok ? 'click' : 'click_failed', measured: true, data: { ok: r.ok, window: input.window, handle: r.handle, target: input.target, reply: r.reply, startedAt: r.startedAt, endedAt: r.endedAt, cursor: agent.name, color: agent.color } });
    return r;
  }

  /** Whole-desktop command (Autonomia total + desk.full + approval for this mission). Asks the owner on first use. */
  private async deskRunCommand(p: Principal, agent: AgentProfile, verb: string, args: string[], window?: string) {
    const session = this.activeSession(p);
    const base = { missionId: p.missionId, agentId: agent.id, taskId: p.taskId, sessionId: p.sessionId, simulated: session?.simulated };
    const refuse = (reason: string, Err: typeof PermissionError | typeof BadRequest = PermissionError): never => {
      this.store.emit({ ...base, kind: 'desk', action: 'refused', measured: true, data: { ok: false, command: verb, window, reason } });
      throw new Err(reason);
    };
    if (!this.autonomy()) refuse('controle do desktop inteiro exige a Autonomia total ligada pelo dono');
    if (!agent.tools.includes('desk.full')) refuse('o agente não tem a ferramenta desk.full');
    const problem = checkDeskCommand(verb, args);
    if (problem) refuse(problem, BadRequest);
    if (window !== undefined && (typeof window !== 'string' || !window.trim() || window.length > 300)) refuse('janela inválida', BadRequest);
    this.assertLivePrincipal(p);
    const m = this.mission(p.missionId!);
    // One approval per mission: approved full PC access also covers the desktop. The owner's "no" (refused or
    // revoked, on either approval) stands for the rest of the mission and is never re-asked or auto-granted.
    const last = (scope: 'pc' | 'desktop') => this.state.grants.filter((g) => g.scope === scope && g.missionId === m.id && g.agentId === agent.id).at(-1);
    const pc = last('pc');
    if (this.revokedNow(pc)) refuse('o dono recusou ou revogou o acesso total ao PC nesta missão');
    const pcOk = pc?.status === 'granted';
    // Programs, files, registry, network and settings are the PC itself, not the screen: only full access covers them.
    if (DESK_SYSTEM_VERBS.has(verb) && !pcOk) refuse(`"${verb}" mexe no sistema, não só na tela: precisa do acesso total ao PC aprovado nesta missão`);
    let grant = pcOk ? pc : last('desktop');
    if (this.revokedNow(grant)) refuse('o dono recusou ou revogou o controle do desktop nesta missão');
    if (!grant || grant.status === 'revoked' || grant.status === 'denied') grant = this.requestWholeDesktop(p, m, agent, 'Controlar o desktop nesta missão');
    if (grant.status !== 'granted') refuse('autorização do desktop pendente: o dono precisa aprovar na JL CON (ou ligar Aceitar tudo). Tente de novo em alguns segundos.');
    if (!this.cfg.desk?.run) refuse('controle do desktop indisponível neste computador', BadRequest);
    const signal = this.running.get(p.taskId!)?.abort.signal;
    if (verb === 'run') {
      if (!agent.tools.includes('shell')) refuse('Este agente não tem permissão para comandos.');
      this.store.emit({ ...base, kind: 'action', action: 'terminal_started', measured:true, data:{ command: 'CMD', phase: 'started' } });
    }
    const r = await this.cfg.desk!.run!(agent.name, verb, args, window, signal);
    const action = isDeskAction(verb, args);
    if (r.ok && action && p.sessionId) this.deskActs.set(p.sessionId, (this.deskActs.get(p.sessionId) ?? 0) + 1);
    // Typed text and clipboard values are not logged, only their length (same rule as Deskcrew's own log). Replies that
    // can carry screen text, the clipboard or command output are logged by size only.
    const shown = ['type', 'set', 'clip', 'do', 'run'].includes(verb) ? args.map((a) => `[${a.length} caracteres]`) : args.map((a) => a.slice(0, 200));
    this.store.emit({ ...base, kind: 'desk', action: r.ok ? verb : `${verb}_failed`, measured: true, data: { ok: r.ok, action, command: verb, args: shown, window, reply: deskReplyForLog(verb, r.reply), startedAt: r.startedAt, endedAt: r.endedAt, cursor: agent.name, color: agent.color } });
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
        deskActions: mine.filter((e) => e.kind === 'desk' && e.data?.ok === true).length,
        lastAction: last ? `${last.kind}:${last.action}` : undefined,
        lastActionAt: last?.ts,
      };
    });
  }
}
