import { describe, expect, it } from 'vitest';
import { CELEBRATE_MS, MAX_WORK_FLOORS, homeMission, planBuilding, projectFloors, statusLine } from '../src/renderer/hq-layout.js';

// The building grows one storey per project: Térreo (free agents) · 01, 02, … · Direção on top.
const t0 = Date.parse('2026-12-16T00:00:00Z');
const at = (min: number) => new Date(t0 + min * 60_000).toISOString();
const mission = (id: string, min: number, status = 'running') => ({ id, title: `Projeto ${id}`, status, createdAt: at(min) });
const task = (id: string, missionId: string, agentId: string, status: string, endedMin?: number) => ({ id, missionId, agentId, status, endedAt: endedMin === undefined ? undefined : at(endedMin) });
const agents = [
  { id: 'ana', provider: 'codex-cli' },
  { id: 'rui', provider: 'claude-code' },
  { id: 'dora', provider: 'codex-cli' },
  { id: 'teo', provider: 'gemini-cli' },
];

describe('prédio com um andar por projeto', () => {
  it('sem projeto: só Térreo e Direção, todo mundo no Térreo', () => {
    const p = planBuilding({ missions: [], tasks: [], agents, now: t0 });
    expect(p.floors.map((f) => f.short)).toEqual(['T', 'D']);
    expect(Object.values(p.seat)).toEqual(['terreo', 'terreo', 'terreo', 'terreo']);
    expect(statusLine(p, {})).toBe('Ninguém trabalhando agora · 4 no Térreo');
  });

  it('cada projeto novo vira um andar em cima do anterior, na ordem de criação; Direção fica no topo', () => {
    const ms = [mission('b', 5), mission('a', 1), mission('c', 9)];
    const p = planBuilding({ missions: ms, tasks: [], agents, now: t0 });
    expect(p.floors.map((f) => `${f.short}:${f.missionId ?? f.kind}@${f.level}`)).toEqual(['T:terreo@0', '01:a@1', '02:b@2', '03:c@3', 'D:direcao@4']);
    const more = planBuilding({ missions: [...ms, mission('d', 12)], tasks: [], agents, now: t0 });
    expect(more.floors.at(-2)!.short).toBe('04');
    expect(more.floors.at(-1)!.level).toBe(5);
  });

  it('quem tem tarefa ativa senta no andar do projeto; quem está livre desce para o Térreo', () => {
    const ms = [mission('a', 1), mission('b', 2)];
    const tasks = [task('1', 'a', 'ana', 'running'), task('2', 'b', 'rui', 'queued'), task('3', 'a', 'rui', 'done', -60), task('4', 'b', 'dora', 'blocked')];
    const p = planBuilding({ missions: ms, tasks, agents, now: t0 });
    expect(p.seat).toEqual({ ana: 'p:a', rui: 'p:b', dora: 'p:b', teo: 'terreo' });
    expect(statusLine(p, { ana: 'working', rui: 'waiting', dora: 'blocked', teo: 'idle' })).toBe('1 trabalhando no 01 · 1 bloqueado · 1 aguardando · 1 no Térreo');
    expect(statusLine(p, { ana: 'working', rui: 'working', dora: 'reviewing' })).toBe('1 trabalhando no 01, 2 no 02 · 1 no Térreo');
  });

  it('tarefa rodando vale mais que fila em outro projeto; quem acabou de entregar comemora um pouco antes de descer', () => {
    const tasks = [task('1', 'a', 'ana', 'queued'), task('2', 'b', 'ana', 'running'), task('3', 'a', 'rui', 'done', -1), task('4', 'a', 'dora', 'done', -10)];
    expect(homeMission('ana', tasks, t0)).toBe('b');
    expect(homeMission('rui', tasks, t0)).toBe('a');
    expect(homeMission('rui', tasks, t0 + CELEBRATE_MS)).toBeUndefined();
    expect(homeMission('dora', tasks, t0)).toBeUndefined();
    expect(homeMission('teo', tasks, t0, ['b'])).toBe('b'); // a decision waits on its work
  });

  it('com muitos projetos, mantém os vivos e os terminados mais recentes, até o limite', () => {
    const ms = Array.from({ length: 14 }, (_, i) => mission(`m${i}`, i, i === 0 ? 'running' : 'done'));
    const shown = projectFloors(ms);
    expect(shown).toHaveLength(MAX_WORK_FLOORS);
    expect(shown[0].id).toBe('m0'); // still running, so it keeps its floor
    expect(shown.at(-1)!.id).toBe('m13');
    expect(projectFloors([mission('x', 1, 'cancelled'), mission('y', 2)]).map((m) => m.id)).toEqual(['y']);
    // a project that someone is still busy with keeps its floor even if it would fall off
    const busy = planBuilding({ missions: ms.map((m) => ({ ...m, status: 'done' })), tasks: [task('1', 'm1', 'ana', 'running')], agents, now: t0 });
    expect(busy.floors.some((f) => f.missionId === 'm1')).toBe(true);
    expect(busy.seat.ana).toBe('p:m1');
  });

  it('modo "um andar por IA" é só trocar a opção: um andar por provedor, livres no Térreo', () => {
    const tasks = [task('1', 'a', 'ana', 'running'), task('2', 'a', 'rui', 'running')];
    const p = planBuilding({ mode: 'ia', missions: [mission('a', 1)], tasks, agents, now: t0 });
    expect(p.floors.map((f) => f.name)).toEqual(['Térreo · descanso', 'Claude', 'Codex', 'Gemini', 'Direção']);
    expect(p.seat).toEqual({ ana: 'ia:codex-cli', rui: 'ia:claude-code', dora: 'terreo', teo: 'terreo' });
  });
});
