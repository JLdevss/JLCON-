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
