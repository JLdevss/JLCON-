// Normalized domain model for JL CON.
// Every adapter (CLI, API, desktop control) reports JlEvents with the same shape.

export type ProviderId =
  | 'codex-cli'
  | 'claude-code'
  | 'hermes'
  | 'gemini-cli'
  | 'grok-build'
  | 'api-openai'
  | 'api-anthropic'
  | 'api-gemini'
  | 'api-deepseek'
  | 'api-xai'
  | 'simulated';

/** Tools an agent may be granted. Desktop control is never implied by any other tool. */
export type AgentTool =
  | 'fs.write' // write inside its own worktree
  | 'shell' // run commands inside its sandbox (provider-enforced)
  | 'jlcon.delegate' // open subtasks inside its mission (scoped token)
  | 'jlcon.read' // read mission progress
  | 'jlcon.spawn' // create its own sub-agents (same provider, never more tools than it has)
  | 'desk.request'; // ask the human for desktop control (never grants itself)

export const ALL_AGENT_TOOLS: AgentTool[] = ['fs.write', 'shell', 'jlcon.delegate', 'jlcon.read', 'jlcon.spawn', 'desk.request'];

/** Visual identity in the office (fiction, editable). Never derived from or mixed with measured activity. */
export interface AgentLook {
  skin?: string;
  hair?: string;
  hairStyle?: 'curto' | 'longo' | 'coque' | 'cacheado' | 'careca' | 'moicano';
  outfit?: 'camiseta' | 'moletom' | 'camisa' | 'jaleco' | 'terno';
  accessory?: 'nenhum' | 'oculos' | 'fone' | 'bone';
  pants?: string;
}

export interface AgentProfile {
  id: string;
  name: string;
  role: string; // cargo
  description: string; // o que faz
  story: string; // história (ficção editável, separada da atividade medida)
  avatar: string; // emoji or 1-2 letters
  color: string; // #rrggbb — also the Deskcrew cursor identity colour
  look?: AgentLook;
  provider: ProviderId;
  model?: string;
  tools: AgentTool[];
  floor: string; // equipe / andar
  createdBy: string; // 'ui' | 'cli:<who>' | 'mcp:<client>' | 'ai:<cli>' | 'agent:<id>'
  createdAt: string;
  updatedAt: string;
  /** Set when another agent created this one: its tools stay a subset of the parent's, its provider is the parent's. */
  parentAgentId?: string;
  /** Mission whose live session created this agent (agents see and delegate to their own sub-agents there). */
  spawnedInMission?: string;
  /** 1 = created by an agent, 2 = by a sub-agent, … (bounded by the mission's maxDelegationDepth). */
  spawnDepth?: number;
}

export type MissionStatus = 'draft' | 'running' | 'paused' | 'cancelled' | 'done' | 'failed';

export interface MissionLimits {
  maxParallelSessions: number; // configurable; tasks beyond this wait in the queue
  maxTasks: number; // usage ceiling incl. subtasks
  maxDelegationDepth: number;
  /** How many agents the sessions of this mission may create (default SPAWN_DEFAULT_LIMIT). */
  maxSpawnedAgents?: number;
}

export const SPAWN_DEFAULT_LIMIT = 4;

export interface Mission {
  id: string;
  title: string;
  goal: string;
  floor: string;
  status: MissionStatus;
  repoPath: string; // disposable git repo owned by JL CON — never the user's original project
  limits: MissionLimits;
  testCommand?: string[]; // known binary + separate args, run by JL CON to verify each worktree
  plan?: MissionPlan;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type TaskStatus = 'queued' | 'blocked' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled';

export interface FileStat {
  path: string;
  added: number;
  removed: number;
}

export interface TaskResult {
  summary: string;
  exitCode: number | null;
  files: FileStat[];
  linesAdded: number;
  linesRemoved: number;
  tests?: { command: string; passed: boolean; count?: number; output: string; ranBy: 'jlcon' };
  artifacts: { kind: string; path: string }[];
  usage?: Record<string, number>; // only what the provider reports
  branch?: string;
  commit?: string;
  base?: string; // commit the agent started from (after merging dependencies)
}

export interface Task {
  id: string;
  missionId: string;
  agentId: string;
  title: string;
  prompt: string;
  dependsOn: string[];
  parentTaskId?: string;
  depth: number;
  status: TaskStatus;
  sessionId?: string;
  createdBy: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  result?: TaskResult;
  error?: string;
  /** Only for the scripted (non-AI) test provider: deterministic steps it executes. */
  script?: ScriptStep[];
  /** Set by the Gerente Geral: the role and the tools this task needs, and why this agent got it. */
  role?: string;
  requiredTools?: AgentTool[];
  rationale?: string;
}

export type ScriptStep =
  | { write: { path: string; content: string } }
  | { message: string }
  | { sleep: number }
  | { run: { command: string; args: string[] } }
  | { desk: { window: string; target: string } };

export interface Session {
  id: string;
  taskId: string;
  missionId: string;
  agentId: string;
  provider: ProviderId;
  simulated: boolean;
  workdir: string;
  branch: string;
  pid?: number;
  providerSessionId?: string;
  status: 'starting' | 'running' | 'ended';
  startedAt: string;
  endedAt?: string;
}

export type EventKind = 'mission' | 'session' | 'agent' | 'action' | 'result' | 'artifact' | 'permission' | 'queue' | 'desk';

export interface JlEvent {
  id: string;
  ts: string;
  kind: EventKind;
  action: string; // e.g. 'command', 'file_change', 'message', 'click', 'started'
  missionId?: string;
  sessionId?: string;
  agentId?: string;
  taskId?: string;
  /** true = came from the provider / git / filesystem; false = synthetic (e.g. simulated adapter) */
  measured: boolean;
  simulated?: boolean;
  data: Record<string, unknown>;
}

export interface DeskGrant {
  id: string;
  missionId: string;
  agentId: string;
  windows: string[]; // exact window titles authorised
  status: 'pending' | 'granted' | 'denied' | 'revoked';
  reason: string;
  requestedBy: string;
  createdAt: string;
  decidedAt?: string;
  /** granted automatically by "Aceitar tudo" (only the windows the agent named) */
  autoGranted?: boolean;
}

export interface ChatMessage {
  id: string;
  ts: string;
  from: 'owner' | 'manager';
  author: string;
  text: string;
  missionId?: string;
}

export interface MissionPlan {
  request: string;
  planner: ProviderId;
  simulated: boolean; // true = rule-based planner, no AI
  note: string;
  executor: ProviderId;
}

export interface Proposal {
  id: string;
  missionId: string;
  taskId: string;
  fromAgentId: string;
  toAgentId?: string; // undefined = no agent has the required permissions
  reason: string;
  status: 'pending' | 'accepted' | 'rejected';
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
}

export interface ReportTask {
  taskId: string;
  title: string;
  agent: string;
  role?: string;
  status: TaskStatus;
  error?: string;
  agentSummary?: string;
  verified: { files: number; linesAdded: number; linesRemoved: number; commit?: string; tests?: { count?: number; passed: boolean } } | null;
  applied: boolean;
}

export interface MissionReport {
  missionId: string;
  createdAt: string;
  request: string;
  outcome: MissionStatus;
  plannerSimulated: boolean;
  executionSimulated: boolean;
  tasks: ReportTask[];
  conflicts: { branch: string; conflicts: string[] }[];
  pendingDecisions: string[];
}

export interface State {
  version: 1;
  chat: ChatMessage[];
  proposals: Proposal[];
  reports: MissionReport[];
  agents: AgentProfile[];
  missions: Mission[];
  tasks: Task[];
  sessions: Session[];
  grants: DeskGrant[];
  settings: {
    maxGlobalSessions: number;
    toolPaths?: Record<string, string>;
    /** "Aceitar tudo" (owner opt-in, off by default). Missing = off. */
    autoApprove?: { enabled: boolean; by?: string; since?: string };
  };
  /** AI CLIs connected through "Conectar MCP": one operator identity each (only the token hash is kept). */
  clients?: { provider: string; name: string; tokenHash: string; createdAt: string; auto?: boolean; backup?: string; tools?: AgentTool[] }[];
}

export type Role = 'owner' | 'operator' | 'agent';

export interface Principal {
  role: Role;
  name: string; // client label for the audit trail
  agentId?: string; // for role=agent
  missionId?: string; // for role=agent
  taskId?: string; // set by the daemon, never supplied by the client
  sessionId?: string; // each run of a task has a different session
  /** Identity bound to a per-CLI token ("ai:gemini", …): its name can't be overridden by a header. */
  bound?: boolean;
}
