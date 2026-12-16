// Pure layout rules for the 3D headquarters (no three.js here, so they are unit-testable in node).

/** Building floors, top to bottom. `level` is the storey (0 = ground). Keys 1..3 select them in this order. */
export const FLOORS = [
  { key: 'direcao', name: 'Direção', level: 2 },
  { key: 'engenharia', name: 'Engenharia', level: 1 },
  { key: 'operacoes', name: 'Operações/QA', level: 0 },
] as const;
export type FloorIndex = 0 | 1 | 2;

export const BUILDING = { width: 26, depth: 14, storey: 4.4 };

/** Which floor an agent works on. Derived from its role text, so profiles stay unchanged. Direção is the manager's. */
export function floorOf(a: { role?: string; description?: string }): FloorIndex {
  const t = `${a.role ?? ''} ${a.description ?? ''}`.toLowerCase();
  return /revis|review|audit|test|\bqa\b|qualidade|verific|document|docs?\b|redat|opera|suporte|deploy|release/.test(t) ? 2 : 1;
}

/** Desk positions (x, z in floor coordinates) for n agents. The floor never changes size: more agents → more,
 *  tighter rows. Character faces +z (towards the open, cut-away side of the building). */
export function deskSlots(n: number): { x: number; z: number }[] {
  if (n <= 0) return [];
  const cols = n <= 8 ? 4 : n <= 15 ? 5 : 6;
  const rows = Math.ceil(n / cols);
  const x0 = -6.2, x1 = 10.6; // left of x0 is the floor's own furniture
  const z0 = -2.2, z1 = 3.6;
  const dx = (x1 - x0) / (cols - 1);
  const dz = rows === 1 ? 0 : Math.min(4.2, (z1 - z0) / (rows - 1));
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols), c = i % cols;
    out.push({ x: +(x0 + c * dx).toFixed(3), z: +(rows === 1 ? 0.6 : z0 + r * dz).toFixed(3) });
  }
  return out;
}

// ───────── the growing building: one floor per project (or per AI) ─────────
// Bottom to top: Térreo (whoever is free goes there) · 01, 02, … (one per project, in creation order) · Direção (the
// manager). A new project adds a storey on top of the last one. Switch `FloorMode` to 'ia' for one floor per AI instead.

export type FloorMode = 'projeto' | 'ia';
export const DEFAULT_FLOOR_MODE: FloorMode = 'projeto';
/** Work floors drawn at most; beyond this the oldest finished projects leave the building (they stay in the history). */
export const MAX_WORK_FLOORS = 9;

export type FloorKind = 'terreo' | 'trabalho' | 'direcao';
export interface FloorDef {
  key: string; // 'terreo' | 'direcao' | 'p:<missionId>' | 'ia:<provider>'
  kind: FloorKind;
  /** storey (0 = ground) */
  level: number;
  /** tab label: 'T', '01', '02', …, 'D' */
  short: string;
  name: string;
  missionId?: string;
  provider?: string;
  status?: string; // mission status, for the sign
}

export interface LayoutMission {
  id: string;
  title: string;
  status: string;
  createdAt: string;
}
export interface LayoutTask {
  id: string;
  missionId: string;
  agentId: string;
  status: string;
  endedAt?: string;
}
export interface LayoutAgent {
  id: string;
  provider: string;
}

const ACTIVE = ['running', 'blocked', 'queued', 'paused'];
const ACTIVE_RANK: Record<string, number> = { running: 0, blocked: 1, paused: 2, queued: 3 };
const LIVE_MISSION = ['running', 'paused', 'draft'];
/** After finishing, an agent stays at its desk celebrating for a moment before going down to the Térreo. */
export const CELEBRATE_MS = 3 * 60_000;

const PROVIDER_NAME: Record<string, string> = {
  'codex-cli': 'Codex',
  'claude-code': 'Claude',
  'gemini-cli': 'Gemini',
  'grok-build': 'Grok',
  hermes: 'Hermes',
  'api-openai': 'OpenAI (API)',
  'api-anthropic': 'Anthropic (API)',
  'api-gemini': 'Gemini (API)',
  'api-deepseek': 'DeepSeek (API)',
  'api-xai': 'xAI (API)',
  simulated: 'Roteiro de teste',
};
export const providerLabel = (p: string) => PROVIDER_NAME[p] ?? p;

/** The mission an agent is busy with right now (active task first, then a task finished moments ago). */
export function homeMission(agentId: string, tasks: LayoutTask[], now: number, pendingMissionIds: string[] = []): string | undefined {
  const mine = tasks.filter((t) => t.agentId === agentId);
  const active = mine.filter((t) => ACTIVE.includes(t.status)).sort((a, b) => ACTIVE_RANK[a.status] - ACTIVE_RANK[b.status]);
  if (active[0]) return active[0].missionId;
  if (pendingMissionIds[0]) return pendingMissionIds[0]; // a decision waits on this agent's work: it stays upstairs
  const recent = mine
    .filter((t) => (t.status === 'done' || t.status === 'failed') && t.endedAt && now - Date.parse(t.endedAt) < CELEBRATE_MS)
    .sort((a, b) => Date.parse(b.endedAt!) - Date.parse(a.endedAt!));
  return recent[0]?.missionId;
}

/** Which projects get a floor: all live ones, then the most recent finished ones, up to `max`, in creation order. */
export function projectFloors(missions: LayoutMission[], max = MAX_WORK_FLOORS, keep: string[] = []): LayoutMission[] {
  const shown = missions.filter((m) => m.status !== 'cancelled' || keep.includes(m.id));
  const byAge = [...shown].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
  if (byAge.length <= max) return byAge;
  const must = byAge.filter((m) => LIVE_MISSION.includes(m.status) || keep.includes(m.id));
  const rest = byAge.filter((m) => !must.includes(m)).reverse(); // newest finished first
  const pick = new Set([...must.slice(-max), ...rest].slice(0, max).map((m) => m.id));
  return byAge.filter((m) => pick.has(m.id));
}

export interface BuildingPlan {
  mode: FloorMode;
  floors: FloorDef[]; // bottom to top
  /** agentId → floor key */
  seat: Record<string, string>;
}

/**
 * The whole building from real data only. Agents with work sit on the floor of that work (its project, or their AI in
 * 'ia' mode); agents with nothing to do go down to the Térreo.
 */
export function planBuilding(input: {
  mode?: FloorMode;
  missions: LayoutMission[];
  tasks: LayoutTask[];
  agents: LayoutAgent[];
  now?: number;
  /** missionId of each agent's pending decision (a failed task waiting for the owner) */
  pending?: Record<string, string[]>;
  max?: number;
}): BuildingPlan {
  const mode = input.mode ?? DEFAULT_FLOOR_MODE;
  const now = input.now ?? Date.now();
  const max = input.max ?? MAX_WORK_FLOORS;
  const home: Record<string, string | undefined> = {};
  for (const a of input.agents) home[a.id] = homeMission(a.id, input.tasks, now, input.pending?.[a.id]);

  let work: Omit<FloorDef, 'level' | 'short'>[];
  const seat: Record<string, string> = {};
  if (mode === 'ia') {
    const providers = [...new Set(input.agents.map((a) => a.provider))].sort((a, b) => providerLabel(a).localeCompare(providerLabel(b)));
    work = providers.slice(0, max).map((p) => ({ key: `ia:${p}`, kind: 'trabalho', name: providerLabel(p), provider: p }));
    for (const a of input.agents) seat[a.id] = home[a.id] && work.some((f) => f.provider === a.provider) ? `ia:${a.provider}` : 'terreo';
  } else {
    const busy = [...new Set(Object.values(home).filter((x): x is string => !!x))];
    work = projectFloors(input.missions, max, busy).map((m) => ({ key: `p:${m.id}`, kind: 'trabalho', name: m.title, missionId: m.id, status: m.status }));
    for (const a of input.agents) {
      const h = home[a.id];
      seat[a.id] = h && work.some((f) => f.missionId === h) ? `p:${h}` : 'terreo';
    }
  }
  const floors: FloorDef[] = [
    { key: 'terreo', kind: 'terreo', level: 0, short: 'T', name: 'Térreo · descanso' },
    ...work.map((f, i) => ({ ...f, level: i + 1, short: String(i + 1).padStart(2, '0') })),
    { key: 'direcao', kind: 'direcao', level: work.length + 1, short: 'D', name: 'Direção' },
  ];
  return { mode, floors, seat };
}

/** One line for the top of the scene: "2 trabalhando no 01, 1 no 03 · 4 no Térreo". */
export function statusLine(plan: BuildingPlan, states: Record<string, string>): string {
  const per = new Map<string, number>();
  let free = 0, waiting = 0, blocked = 0;
  for (const [id, key] of Object.entries(plan.seat)) {
    const st = states[id] ?? 'idle';
    if (st === 'working' || st === 'reviewing') per.set(key, (per.get(key) ?? 0) + 1);
    else if (st === 'blocked') blocked++;
    else if (st === 'waiting') waiting++;
    else if (key === 'terreo') free++;
  }
  const parts: string[] = [];
  const work = plan.floors.filter((f) => per.has(f.key));
  work.forEach((f, i) => parts.push(i === 0 ? `${per.get(f.key)} trabalhando no ${f.short}` : `${per.get(f.key)} no ${f.short}`));
  const tail: string[] = [];
  if (blocked) tail.push(`${blocked} ${blocked === 1 ? 'bloqueado' : 'bloqueados'}`);
  if (waiting) tail.push(`${waiting} aguardando`);
  if (free) tail.push(`${free} no Térreo`);
  if (!parts.length && !tail.length) return 'Ninguém contratado ainda';
  if (!parts.length) return ['Ninguém trabalhando agora', ...tail].join(' · ');
  return [parts.join(', '), ...tail].join(' · ');
}
