import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Manager } from '../src/core/manager.js';
import { Service } from '../src/core/service.js';
import { Store } from '../src/core/store.js';
import type { AgentProfile, Principal } from '../src/core/types.js';
import { makeRpc } from '../src/daemon/rpc.js';
import { jlconMcpToolNames } from '../src/adapters/types.js';

// Each AI creates its own agents inside JL CON. Fixed rule: a created agent never gets more than its creator,
// and no agent widens its own permissions. Real scheduler, token files and RPC; no AI, Git or desktop process.
vi.mock('../src/git/workspace.js', () => ({
  createDisposableRepo: async () => {},
  addWorktree: async () => {},
  headOf: async () => 'initial',
  commitWorktree: async () => undefined,
  branchDiff: async () => ({ files: [], patch: '' }),
  predictConflicts: async () => [],
}));

const owner: Principal = { role: 'owner', name: 'ui' };
let svc: Service, rpc: ReturnType<typeof makeRpc>, me: Principal;
let dir: string, token: string, finish: () => void, parent: string, mission: string, task: string;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-spawn-'));
  token = '';
  svc = new Service(new Store(dir), {
    url: 'http://127.0.0.1:1',
    adapters: {
      simulated: {
        id: 'simulated', simulated: true,
        async run(ctx) {
          if (ctx.task.id === task) {
            token = fs.readFileSync(ctx.jlconMcp!.env.JLCON_TOKEN_FILE, 'utf8');
            await new Promise<void>((resolve) => {
              finish = resolve;
              ctx.signal.addEventListener('abort', () => resolve(), { once: true });
            });
          }
          return { exitCode: 0, summary: 'fixture' };
        },
      },
    },
  });
  rpc = makeRpc(svc, new Manager(svc));
  parent = svc.createAgent(owner, { name: 'Ana', floor: 'Equipe Claude', role: 'Dev', provider: 'simulated', model: 'm1', tools: ['fs.write', 'jlcon.read', 'jlcon.delegate', 'jlcon.spawn', 'desk.request'] }).id;
  mission = (await svc.createMission(owner, { title: 'A', goal: 'A', limits: { maxParallelSessions: 1, maxSpawnedAgents: 3 } })).id;
  task = svc.assignTask(owner, { missionId: mission, agentId: parent, title: 'A1', prompt: 'x' }).id;
  svc.startMission(owner, mission);
  await vi.waitFor(() => expect(token).toBeTruthy());
  me = svc.resolvePrincipal(token)!;
});

afterEach(async () => {
  if (svc.state.missions.some((m) => m.id === mission && m.status === 'running')) svc.cancelMission(owner, mission);
  await svc.shutdown();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const spawn = (args: Record<string, unknown>) => rpc.call(me, 'createAgent', { role: 'Ajudante', ...args }) as Promise<AgentProfile>;

describe('agents created by an AI', () => {
  it('a live session creates its own sub-agent: same provider and team, least privilege, visible as a character', async () => {
    const child = await spawn({ name: 'Lia' });
    expect(child).toMatchObject({ provider: 'simulated', model: 'm1', floor: 'Equipe Claude', parentAgentId: parent, spawnedInMission: mission, spawnDepth: 1, createdBy: `agent:${parent}` });
    // default: the parent's work tools, never spawn or desktop requests unless asked for
    expect(child.tools.sort()).toEqual(['fs.write', 'jlcon.delegate', 'jlcon.read']);
    expect((await rpc.call(me, 'listAgents')) as AgentProfile[]).toEqual(expect.arrayContaining([expect.objectContaining({ id: child.id })]));
    expect(svc.listAgents(owner).map((a) => a.name)).toContain('Lia'); // the 3D scene draws every agent in state
    expect(svc.store.events().some((e) => e.kind === 'agent' && e.action === 'created' && e.agentId === child.id && e.data.parentAgentId === parent)).toBe(true);
  });

  it('never gives a sub-agent a tool or provider its creator does not have', async () => {
    await expect(spawn({ name: 'Lia', tools: ['fs.write', 'shell'] })).rejects.toMatchObject({ status: 403 });
    await expect(spawn({ name: 'Lia', provider: 'codex-cli' })).rejects.toMatchObject({ status: 403 });
    expect(svc.state.agents.some((a) => a.name === 'Lia')).toBe(false);
  });

  it('needs the jlcon.spawn tool and a live session', async () => {
    svc.updateAgent(owner, parent, { tools: ['fs.write', 'jlcon.read'] });
    await expect(spawn({ name: 'Lia' })).rejects.toThrow(/jlcon.spawn/);
    svc.updateAgent(owner, parent, { tools: ['fs.write', 'jlcon.read', 'jlcon.spawn'] });
    finish();
    await vi.waitFor(() => expect(svc.task(task).status).toBe('done'));
    await expect(spawn({ name: 'Lia' })).rejects.toMatchObject({ status: 403 });
  });

  it('no agent edits itself; it edits only its own sub-agents, and only within its own tools', async () => {
    await expect(rpc.call(me, 'updateAgent', { id: parent, patch: { tools: ['shell'] } })).rejects.toMatchObject({ status: 403 });
    await expect(rpc.call(me, 'updateAgent', { id: parent, patch: { story: 'eu' } })).rejects.toMatchObject({ status: 403 });
    const other = svc.createAgent(owner, { name: 'Eva', role: 'QA', provider: 'simulated' });
    await expect(rpc.call(me, 'updateAgent', { id: other.id, patch: { story: 'x' } })).rejects.toMatchObject({ status: 403 });
    const child = await spawn({ name: 'Lia', tools: ['fs.write'] });
    expect(await rpc.call(me, 'updateAgent', { id: child.id, patch: { tools: ['fs.write', 'jlcon.read'], story: 'nova' } })).toMatchObject({ tools: ['fs.write', 'jlcon.read'], story: 'nova' });
    await expect(rpc.call(me, 'updateAgent', { id: child.id, patch: { tools: ['shell'] } })).rejects.toMatchObject({ status: 403 });
    await expect(rpc.call(me, 'updateAgent', { id: child.id, patch: { provider: 'codex-cli' } })).rejects.toMatchObject({ status: 400 });
  });

  it('keeps the rule for everyone: not even the owner gives a sub-agent more than its parent; narrowing a parent narrows its line', async () => {
    const child = await spawn({ name: 'Lia', tools: ['fs.write', 'jlcon.read'] });
    expect(() => svc.updateAgent(owner, child.id, { tools: ['fs.write', 'shell'] })).toThrow(/não pode ter/);
    const grand = svc.createAgent(owner, { name: 'Bel', role: 'Ajudante', provider: 'simulated', tools: ['jlcon.read'] });
    Object.assign(grand, { parentAgentId: child.id, spawnDepth: 2 });
    svc.updateAgent(owner, parent, { tools: ['fs.write', 'jlcon.spawn'] });
    expect(svc.agent(child.id).tools).toEqual(['fs.write']);
    expect(svc.agent(grand.id).tools).toEqual([]);
    expect(svc.store.events().filter((e) => e.action === 'narrowed').map((e) => e.agentId)).toEqual([child.id, grand.id]);
  });

  it('delegates work to its own sub-agent, which then runs as a real session', async () => {
    const child = await spawn({ name: 'Lia' });
    const sub = (await rpc.call(me, 'assignTask', { agentId: child.id, title: 'Ajuda', prompt: 'faça a parte B' })) as { agentId: string; parentTaskId: string; depth: number };
    expect(sub).toMatchObject({ agentId: child.id, parentTaskId: task, depth: 1 });
    finish();
    await vi.waitFor(() => expect(svc.state.tasks.find((t) => t.agentId === child.id)?.status).toBe('done'));
    expect(svc.state.sessions.some((s) => s.agentId === child.id && s.provider === 'simulated')).toBe(true);
  });

  it('respects the mission caps on how many agents and how deep', async () => {
    await spawn({ name: 'L1' });
    await spawn({ name: 'L2' });
    await spawn({ name: 'L3' });
    await expect(spawn({ name: 'L4' })).rejects.toThrow(/limite/);
    svc.state.agents.splice(svc.state.agents.findIndex((a) => a.name === 'L3'), 1);
    Object.assign(svc.agent(parent), { spawnDepth: 2 }); // parent itself sits at the mission's max depth
    await expect(spawn({ name: 'L5' })).rejects.toThrow(/cadeia/);
  });

  it('only exposes the creation tools over MCP to sessions that hold jlcon.spawn', () => {
    expect(jlconMcpToolNames(['jlcon.read'])).not.toContain('create_agent');
    expect(jlconMcpToolNames(['jlcon.spawn'])).toEqual(expect.arrayContaining(['create_agent', 'edit_agent']));
  });
});

describe('agents created by a connected AI CLI', () => {
  it('stay within the ceiling the owner set for that AI; only the owner changes it and narrowing applies to what exists', async () => {
    const claude = svc.resolvePrincipal(svc.issueClientToken(owner, 'claude-code', 'ai:claude'))!;
    const made = svc.createAgent(claude, { name: 'Caio', role: 'Dev', provider: 'simulated', tools: ['fs.write', 'shell', 'jlcon.read'] });
    expect(() => svc.setClientTools(claude, 'claude-code', ['fs.write'])).toThrow(/may not/);
    svc.setClientTools(owner, 'claude-code', ['fs.write', 'jlcon.read']);
    expect(svc.agent(made.id).tools).toEqual(['fs.write', 'jlcon.read']);
    expect(() => svc.createAgent(claude, { name: 'Dani', role: 'Dev', provider: 'simulated', tools: ['shell'] })).toThrow(/não pode dar/);
    expect(svc.createAgent(claude, { name: 'Dani', role: 'Dev', provider: 'simulated' }).tools).toEqual(['fs.write', 'jlcon.read']);
    expect(() => svc.updateAgent(claude, made.id, { tools: ['fs.write', 'shell'] })).toThrow(/não pode dar/);
    // a new token for the same CLI keeps the ceiling
    const again = svc.resolvePrincipal(svc.issueClientToken(owner, 'claude-code', 'ai:claude'))!;
    expect(svc.toolCeiling(again)).toEqual(['fs.write', 'jlcon.read']);
    expect(await rpc.call(owner, 'listClients')).toEqual([expect.objectContaining({ provider: 'claude-code', name: 'ai:claude', tools: ['fs.write', 'jlcon.read'] })]);
    await expect(rpc.call(me, 'listClients')).rejects.toMatchObject({ status: 403 });
  });
});
