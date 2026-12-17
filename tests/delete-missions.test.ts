import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core/store.js';
import { Service } from '../src/core/service.js';
import { makeRpc } from '../src/daemon/rpc.js';
import type { Adapter } from '../src/adapters/types.js';
import type { Principal } from '../src/core/types.js';

// "Apagar missões": the owner wipes old missions one by one or all at once, so the panel starts clean.
const owner: Principal = { role: 'owner', name: 'JG' };
const op: Principal = { role: 'operator', name: 'ai:codex', bound: true };
vi.setConfig({ testTimeout: 90_000 });

let dir: string | undefined;
let svc: Service | undefined;
let hold = false;

const adapter: Adapter = {
  id: 'codex-cli',
  simulated: false,
  async run(ctx) {
    if (hold) await new Promise((r) => ctx.signal.addEventListener('abort', r));
    fs.writeFileSync(path.join(ctx.workdir, 'feito.txt'), 'ok\n');
    return { exitCode: hold ? null : 0, summary: 'feito' };
  },
};

function setup() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-delete-'));
  hold = false;
  svc = new Service(new Store(dir), { adapters: { 'codex-cli': adapter }, tickMs: 100 });
  svc.start();
  return svc;
}
async function waitFor(pred: () => boolean, ms = 30000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 50));
  }
}
afterEach(async () => {
  await svc?.shutdown();
  try {
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch {
    /* windows handles */
  }
  dir = svc = undefined;
});

async function mission(s: Service, title: string) {
  const a = s.state.agents.find((x) => x.name === 'Ana') ?? s.createAgent(owner, { name: 'Ana', role: 'Implementação', provider: 'codex-cli' });
  const m = await s.createMission(owner, { title, goal: 'g', floor: 'f', seed: { 'README.md': 'x\n' } });
  const t = s.assignTask(owner, { missionId: m.id, agentId: a.id, title: 'Fazer', prompt: 'grave feito.txt', dependsOn: [] } as never);
  s.state.chat.push({ id: 'msg_' + m.id, ts: new Date().toISOString(), from: 'owner', author: 'JG', text: `pedido ${title}`, missionId: m.id });
  return { a, m, t };
}

const eventsOnDisk = (s: Service) => fs.readFileSync(path.join(s.store.dir, 'events.jsonl'), 'utf8');

describe('Apagar missões', () => {
  it('only the owner can delete (never an AI client), and it is not offered over MCP', async () => {
    const s = setup();
    const { m } = await mission(s, 'loja liquid glass');
    await expect(makeRpc(s).call(op, 'deleteMissions', { ids: [m.id] })).rejects.toThrow(/may not settings/);
    expect(s.state.missions).toHaveLength(1);
    expect(fs.readFileSync(path.resolve('src/mcp/server.ts'), 'utf8')).not.toMatch(/deleteMissions/);
  });

  it('one by one: removes the mission, its tasks, sessions, chat, events and folder; the others stay', async () => {
    const s = setup();
    const old = await mission(s, 'site de vendas antigo');
    const keep = await mission(s, 'missão que fica');
    s.startMission(owner, old.m.id);
    await waitFor(() => s.mission(old.m.id).status === 'done');
    const folder = path.join(s.store.dir, 'workspaces', old.m.id);
    expect(fs.existsSync(folder)).toBe(true);
    expect(eventsOnDisk(s)).toContain(old.m.id);

    const r = await makeRpc(s).call(owner, 'deleteMissions', { ids: [old.m.id] }) as { deleted: number };
    expect(r.deleted).toBe(1);
    expect(s.state.missions.map((m) => m.id)).toEqual([keep.m.id]);
    expect(s.state.tasks.every((t) => t.missionId === keep.m.id)).toBe(true);
    expect(s.state.sessions.some((x) => x.missionId === old.m.id)).toBe(false);
    expect(s.state.chat.map((c) => c.missionId)).toEqual([keep.m.id]);
    expect(fs.existsSync(folder)).toBe(false);
    expect(fs.existsSync(path.join(s.store.dir, 'workspaces', keep.m.id))).toBe(true);
    expect(s.store.events({ missionId: old.m.id })).toHaveLength(0);
    expect(eventsOnDisk(s)).not.toContain(old.m.id);
    // the backup copy doesn't keep it either
    expect(fs.readFileSync(path.join(s.store.dir, 'state.backup.json'), 'utf8')).not.toContain(old.m.id);
    expect(s.state.agents.map((a) => a.name)).toEqual(['Ana']); // agents stay
  });

  it('a running mission is stopped first, then deleted', async () => {
    const s = setup();
    const { m, t } = await mission(s, 'em execução');
    hold = true;
    s.startMission(owner, m.id);
    await waitFor(() => s.task(t.id).status === 'running');
    await s.deleteMissions(owner, [m.id]);
    expect(s.state.missions).toHaveLength(0);
    expect(s.runningCount()).toBe(0);
    expect(fs.existsSync(path.join(s.store.dir, 'workspaces', m.id))).toBe(false);
  });

  it('all: every mission, the whole chat with the manager and the planner scratch folders', async () => {
    const s = setup();
    await mission(s, 'um');
    await mission(s, 'dois');
    s.state.chat.push({ id: 'msg_geral', ts: new Date().toISOString(), from: 'manager', author: 'Gerente Geral', text: 'conversa geral' });
    const planner = path.join(s.store.dir, 'planner', 'pl_teste');
    fs.mkdirSync(planner, { recursive: true });
    const r = await s.deleteMissions(owner, 'all');
    expect(r.deleted).toBe(2);
    expect(s.state.missions).toHaveLength(0);
    expect(s.state.tasks).toHaveLength(0);
    expect(s.state.chat).toHaveLength(0);
    expect(fs.existsSync(planner)).toBe(false);
    expect(fs.readdirSync(path.join(s.store.dir, 'workspaces'))).toHaveLength(0);
    // the service still works after a full wipe
    const again = await mission(s, 'novo começo');
    s.startMission(owner, again.m.id);
    await waitFor(() => s.mission(again.m.id).status === 'done');
  });

  it('unknown ids are refused and nothing is deleted', async () => {
    const s = setup();
    await mission(s, 'fica');
    await expect(s.deleteMissions(owner, ['ms_naoexiste'])).rejects.toThrow(/not found/);
    expect(s.state.missions).toHaveLength(1);
  });
});
