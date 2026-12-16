// Pure rules for the "life" around the 3D headquarters: where the rest area is, how an agent walks there and back,
// and which numbers the wall screens show. No three.js here, so it is unit-testable in node.
// The screens only ever show numbers computed from the app's real state; when there is nothing to count they say so.

/** Rest area on every work floor (floor coordinates). It sits in the free strip left of the first desk column. */
export const REST_AREA = { x: -9.8, z: -0.1, minX: -12.0, maxX: -7.5, minZ: -3.0, maxZ: 2.8 } as const;
/** An agent with no work for this long (seconds) leaves the desk for the rest area. Short gaps between tasks don't. */
export const REST_AFTER_S = 6;
export const WALK_SPEED = 1.4; // metres per second

export interface Pt { x: number; z: number }

/** n standing places around the rest-area table, on rings that stay inside the rest area. Stable: place i is always the same. */
export function restSpots(n: number): (Pt & { face: number })[] {
  const out: (Pt & { face: number })[] = [];
  const { x: cx, z: cz, minX, maxX, minZ, maxZ } = REST_AREA;
  for (let ring = 0; out.length < n && ring < 8; ring++) {
    const r = 0.95 + ring * 0.8;
    const count = Math.max(6, Math.floor((2 * Math.PI * r) / 0.78));
    for (let k = 0; k < count && out.length < n; k++) {
      const a = (k / count) * Math.PI * 2 + ring * 0.4;
      const x = cx + Math.sin(a) * r, z = cz + Math.cos(a) * r;
      if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
      out.push({ x: +x.toFixed(3), z: +z.toFixed(3), face: Math.atan2(cx - x, cz - z) });
    }
  }
  // a very crowded floor: the rest share places instead of standing inside desks
  for (let i = out.length; i < n; i++) out.push(out[i % Math.max(1, out.length)] ?? { x: cx, z: cz, face: 0 });
  return out;
}

/** Path from the chair at `desk` (where the person sits, floor coordinates) to `spot`: step out beside the desk,
 *  go forward into the aisle in front of the own desk row, walk along it to the rest area, then to the place. */
export function walkPath(desk: Pt, spot: Pt): Pt[] {
  const side = { x: desk.x + 1.25, z: desk.z + 0.35 }; // same place a finished agent stands to celebrate
  const aisleZ = desk.z + 1.32; // in front of the own desk, behind the next row's chairs
  const pts = [desk, side, { x: side.x, z: aisleZ }, { x: Math.min(side.x, REST_AREA.maxX + 0.2), z: aisleZ }, spot];
  return pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) > 1e-6);
}

export function pathLength(pts: Pt[]) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  return len;
}

/** Point at distance `s` along the path, and the heading (rotation about y, 0 = facing +z) of that segment. */
export function pointAt(pts: Pt[], s: number): Pt & { heading: number } {
  let left = Math.max(0, s);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const seg = Math.hypot(b.x - a.x, b.z - a.z);
    const heading = Math.atan2(b.x - a.x, b.z - a.z);
    if (left <= seg || i === pts.length - 1) {
      const k = seg ? Math.min(1, left / seg) : 1;
      return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k, heading };
    }
    left -= seg;
  }
  return { ...pts[0], heading: 0 };
}

/** Moves `cur` towards `goal` by at most `step`. */
export function approach(cur: number, goal: number, step: number) {
  return cur < goal ? Math.min(goal, cur + step) : Math.max(goal, cur - step);
}

// ───────── wall screens ─────────
export type Tone = 'ok' | 'busy' | 'alert' | 'muted';
export interface StatPanel { title: string; value: string; sub: string; tone: Tone }
export interface HqStats { company: StatPanel[]; floors: Record<number, StatPanel[]> }

export interface StatsInput {
  /** characters on screen, with the state the app derived from real task data */
  agents: { id: string; floor: number; state: string }[];
  /** per-agent numbers for the current mission (from the orchestrator's metrics) */
  metrics: { agentId: string; tasksDone: number; tasksFailed: number; testsPassed: number; testsFailed: number; files: number; linesAdded: number; linesRemoved: number }[];
  missions: { status: string }[];
  /** tasks of the current mission; undefined when there is no mission yet */
  tasks?: { status: string }[];
  pendingDecisions: number;
  /** work floors that get their own screens even before anyone works there */
  workFloors?: number[];
}

const BUSY = new Set(['working', 'reviewing']);
const n = (v: number) => v.toLocaleString('pt-BR');
const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;

function team(list: StatsInput['agents'], title: string): StatPanel {
  const busy = list.filter((a) => BUSY.has(a.state)).length;
  const stuck = list.filter((a) => a.state === 'blocked').length;
  const free = list.filter((a) => a.state === 'idle' || a.state === 'done').length;
  if (!list.length) return { title, value: '0', sub: 'ninguém contratado ainda', tone: 'muted' };
  const parts = [`${n(busy)} trabalhando`, `${n(free)} ${free === 1 ? 'livre' : 'livres'}`];
  if (stuck) parts.push(`${n(stuck)} ${stuck === 1 ? 'bloqueado' : 'bloqueados'}`);
  return { title, value: n(list.length), sub: parts.join(' · '), tone: stuck ? 'alert' : busy ? 'busy' : 'muted' };
}

/** Numbers for every screen, computed only from what the app already knows. */
export function wallStats(i: StatsInput): HqStats {
  const hasMission = !!i.tasks;
  const tasks = i.tasks ?? [];
  const done = tasks.filter((t) => t.status === 'done').length;
  const failed = tasks.filter((t) => t.status === 'failed').length;
  const missionsDone = i.missions.filter((m) => m.status === 'done').length;
  const missionsRunning = i.missions.filter((m) => m.status === 'running').length;

  const company: StatPanel[] = [
    {
      title: 'MISSÕES',
      value: n(i.missions.length),
      sub: i.missions.length ? `${n(missionsDone)} concluídas · ${n(missionsRunning)} em andamento` : 'nenhuma missão ainda',
      tone: missionsRunning ? 'busy' : i.missions.length ? 'ok' : 'muted',
    },
    hasMission
      ? { title: 'MISSÃO ATUAL', value: `${n(done)}/${n(tasks.length)}`, sub: failed ? `tarefas entregues · ${plural(failed, 'falhou', 'falharam')}` : 'tarefas entregues', tone: failed ? 'alert' : tasks.length && done === tasks.length ? 'ok' : 'busy' }
      : { title: 'MISSÃO ATUAL', value: '—', sub: 'sem missão', tone: 'muted' },
    team(i.agents, 'AGENTES'),
    { title: 'DECISÕES', value: n(i.pendingDecisions), sub: i.pendingDecisions ? 'esperando você' : 'nada pendente', tone: i.pendingDecisions ? 'alert' : 'ok' },
  ];

  const floors: Record<number, StatPanel[]> = { 0: company };
  for (const f of new Set([...(i.workFloors ?? []), ...i.agents.map((a) => a.floor)])) {
    const mine = i.agents.filter((a) => a.floor === f);
    const ids = new Set(mine.map((a) => a.id));
    const m = i.metrics.filter((x) => ids.has(x.agentId));
    const sum = (k: keyof StatsInput['metrics'][number]) => m.reduce((acc, x) => acc + (x[k] as number), 0);
    const tDone = sum('tasksDone'), tFail = sum('tasksFailed'), pass = sum('testsPassed'), fail = sum('testsFailed');
    const add = sum('linesAdded'), rem = sum('linesRemoved'), files = sum('files');
    floors[f] = [
      team(mine, 'EQUIPE DO ANDAR'),
      hasMission
        ? { title: 'ENTREGUES', value: n(tDone), sub: tFail ? plural(tFail, 'tarefa falhou', 'tarefas falharam') : 'tarefas nesta missão', tone: tFail ? 'alert' : tDone ? 'ok' : 'muted' }
        : { title: 'ENTREGUES', value: '—', sub: 'sem missão', tone: 'muted' },
      add || rem || files
        ? { title: 'CÓDIGO', value: `+${n(add)} −${n(rem)}`, sub: plural(files, 'arquivo', 'arquivos'), tone: 'ok' }
        : { title: 'CÓDIGO', value: '0', sub: hasMission ? 'nenhuma linha ainda' : 'sem missão', tone: 'muted' },
      pass + fail
        ? { title: 'TESTES', value: `${n(pass)}/${n(pass + fail)}`, sub: fail ? plural(fail, 'falhou', 'falharam') : 'todos passaram', tone: fail ? 'alert' : 'ok' }
        : { title: 'TESTES', value: '—', sub: 'nenhum teste rodou', tone: 'muted' },
    ];
  }
  return { company, floors };
}
