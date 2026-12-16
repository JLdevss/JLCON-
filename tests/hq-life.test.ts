import { describe, expect, it } from 'vitest';
import { REST_AREA, approach, pathLength, pointAt, restSpots, walkPath, wallStats } from '../src/renderer/hq-life-rules.js';
import { deskSlots } from '../src/renderer/hq-layout.js';

describe('rest area', () => {
  it('gives every agent a stable place inside the rest area, clear of the desks', () => {
    for (const n of [1, 6, 8, 15, 24]) {
      const spots = restSpots(n);
      expect(spots).toHaveLength(n);
      expect(restSpots(n)).toEqual(spots);
      for (const s of spots) {
        expect(s.x).toBeGreaterThanOrEqual(REST_AREA.minX);
        expect(s.x).toBeLessThanOrEqual(REST_AREA.maxX);
        expect(s.z).toBeGreaterThanOrEqual(REST_AREA.minZ);
        expect(s.z).toBeLessThanOrEqual(REST_AREA.maxZ);
      }
      // the first desk column (and its side monitor) stays to the right of the rest area
      const leftmostDesk = Math.min(...deskSlots(Math.max(8, n)).map((d) => d.x)) - 0.95;
      expect(REST_AREA.maxX).toBeLessThan(leftmostDesk);
    }
  });

  it('walks out beside the desk, along the aisle and ends at the place', () => {
    const desk = { x: 4.4, z: -2.8 };
    const spot = restSpots(4)[2];
    const path = walkPath(desk, spot);
    expect(path[0]).toEqual(desk);
    expect(path.at(-1)).toEqual(spot);
    expect(path[1]).toEqual({ x: desk.x + 1.25, z: desk.z + 0.35 });
    const len = pathLength(path);
    expect(pointAt(path, 0)).toMatchObject(desk);
    expect(pointAt(path, len)).toMatchObject({ x: spot.x, z: spot.z });
    expect(pointAt(path, len + 5)).toMatchObject({ x: spot.x, z: spot.z });
  });

  it('approaches a goal without overshooting', () => {
    expect(approach(0, 10, 3)).toBe(3);
    expect(approach(9, 10, 3)).toBe(10);
    expect(approach(5, 0, 2)).toBe(3);
    expect(approach(1, 0, 2)).toBe(0);
  });
});

describe('wall screens', () => {
  const metrics = (agentId: string, o: Partial<Record<string, number>> = {}) => ({ agentId, tasksDone: 0, tasksFailed: 0, testsPassed: 0, testsFailed: 0, files: 0, linesAdded: 0, linesRemoved: 0, ...o });

  it('says there is nothing to count instead of inventing numbers', () => {
    const s = wallStats({ agents: [], metrics: [], missions: [], pendingDecisions: 0, workFloors: [1, 2] });
    expect(s.company.map((p) => p.value)).toEqual(['0', '—', '0', '0']);
    expect(s.company[1].sub).toBe('sem missão');
    expect(s.floors[1].map((p) => p.value)).toEqual(['0', '—', '0', '—']);
    expect(s.floors[2][3].sub).toBe('nenhum teste rodou');
    expect(s.floors[0]).toBe(s.company);
  });

  it('counts only what the app reports, per floor', () => {
    const s = wallStats({
      agents: [
        { id: 'a', floor: 1, state: 'working' },
        { id: 'b', floor: 1, state: 'idle' },
        { id: 'c', floor: 2, state: 'blocked' },
      ],
      metrics: [metrics('a', { tasksDone: 2, linesAdded: 120, linesRemoved: 8, files: 3, testsPassed: 5 }), metrics('b', { tasksDone: 1 }), metrics('c', { tasksFailed: 1, testsFailed: 2 })],
      missions: [{ status: 'done' }, { status: 'running' }],
      tasks: [{ status: 'done' }, { status: 'done' }, { status: 'done' }, { status: 'running' }, { status: 'failed' }],
      pendingDecisions: 1,
    });
    expect(s.company[0]).toMatchObject({ value: '2', sub: '1 concluídas · 1 em andamento' });
    expect(s.company[1]).toMatchObject({ value: '3/5', tone: 'alert' });
    expect(s.company[2]).toMatchObject({ value: '3', sub: '1 trabalhando · 1 livre · 1 bloqueado' });
    expect(s.company[3]).toMatchObject({ value: '1', sub: 'esperando você', tone: 'alert' });
    expect(s.floors[1].map((p) => p.value)).toEqual(['2', '3', '+120 −8', '5/5']);
    expect(s.floors[2][1]).toMatchObject({ value: '0', sub: '1 tarefa falhou', tone: 'alert' });
    expect(s.floors[2][3]).toMatchObject({ value: '0/2', sub: '2 falharam' });
  });
});
