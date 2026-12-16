import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Manager } from '../src/core/manager.js';
import { Service } from '../src/core/service.js';
import { Store } from '../src/core/store.js';
import type { Principal } from '../src/core/types.js';
import { makeRpc } from '../src/daemon/rpc.js';

// These tests exercise the real scheduler, token files and RPC dispatch, with no AI, Git or desktop process.
vi.mock('../src/git/workspace.js', () => ({
  createDisposableRepo: async () => {},
  addWorktree: async () => {},
  headOf: async () => 'initial',
  commitWorktree: async () => undefined,
  branchDiff: async () => ({ files: [], patch: '' }),
  predictConflicts: async () => [],
}));

const owner: Principal = { role: 'owner', name: 'ui' };
const click = vi.fn(async () => ({ ok: true, reply: 'ok', handle: 'w1', startedAt: new Date().toISOString(), endedAt: new Date().toISOString() }));
let svc: Service, rpc: ReturnType<typeof makeRpc>, principal: Principal;
let dir: string, tokenFile: string, token: string, finish: () => void;
let mission: string, other: string, agent: string, peer: string, outsider: string, task: string, hiddenTask: string;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-scope-'));
  click.mockClear();
  token = '';
  svc = new Service(new Store(dir), {
    url: 'http://127.0.0.1:1',
    desk: { click },
    adapters: {
      simulated: {
        id: 'simulated', simulated: true,
        async run(ctx) {
          if (ctx.task.id === task) {
            tokenFile = ctx.jlconMcp!.env.JLCON_TOKEN_FILE;
            token = fs.readFileSync(tokenFile, 'utf8');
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
  agent = svc.createAgent(owner, { name: 'Ana', floor: 'A', role: 'Dev', provider: 'simulated', tools: ['jlcon.read', 'jlcon.delegate', 'desk.request'] }).id;
  peer = svc.createAgent(owner, { name: 'Bia', floor: 'A', role: 'QA', provider: 'simulated' }).id;
  outsider = svc.createAgent(owner, { name: 'Eva', floor: 'B', role: 'QA', provider: 'simulated' }).id;
  mission = (await svc.createMission(owner, { title: 'A', goal: 'A', floor: 'A', limits: { maxParallelSessions: 1 } })).id;
  other = (await svc.createMission(owner, { title: 'B', goal: 'B', floor: 'B' })).id;
  task = svc.assignTask(owner, { missionId: mission, agentId: agent, title: 'A1', prompt: 'x' }).id;
  svc.assignTask(owner, { missionId: mission, agentId: peer, title: 'A2', prompt: 'x' });
  hiddenTask = svc.assignTask(owner, { missionId: other, agentId: agent, title: 'B1', prompt: 'y' }).id;
  svc.assignTask(owner, { missionId: other, agentId: outsider, title: 'B2', prompt: 'y' });
  for (const id of [mission, other, undefined]) {
    svc.state.chat.push({ from: 'owner', author: 'ui', id: id ?? 'global', text: 'chat', ts: 'now', missionId: id });
    if (id) svc.state.proposals.push({ id, missionId: id, taskId: task, fromAgentId: agent, reason: 'x', status: 'pending', createdAt: 'now' });
  }
  svc.startMission(owner, mission);
  await vi.waitFor(() => expect(token).toBeTruthy());
  principal = svc.resolvePrincipal(token)!;
  expect(principal).toMatchObject({ taskId: task, sessionId: svc.task(task).sessionId, missionId: mission, agentId: agent });
});

afterEach(async () => {
  if (svc.state.missions.some((m) => m.id === mission && m.status === 'running')) svc.cancelMission(owner, mission);
  await svc.shutdown();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('session authority', () => {
  it('limits all default collections to the mission, including shared-agent history and manager data', async () => {
    const call = (method: string, args = {}) => rpc.call(principal, method, args);
    expect(await call('listTeams')).toEqual([{ floor: 'A', agents: [agent, peer], missions: [mission] }]);
    expect(await call('listAgents')).toMatchObject([{ id: agent }, { id: peer }]);
    expect(await call('listMissions')).toMatchObject([{ id: mission }]);
    expect(await call('metrics')).toMatchObject([{ agentId: agent }, { agentId: peer }]);
    expect(await call('agentHistory', { id: agent })).toMatchObject([{ id: task, missionId: mission }]);
    expect(await call('progress')).toMatchObject([{ mission: { id: mission } }]);
    expect(await call('managerChat')).toMatchObject([{ missionId: mission }]);
    expect(await call('proposals')).toMatchObject([{ missionId: mission }]);
    expect((await call('events') as { missionId: string }[]).every((e) => e.missionId === mission)).toBe(true);
    expect(await rpc.call(owner, 'agentHistory', { id: agent })).toHaveLength(2);
    await expect(call('getAgent', { id: outsider })).rejects.toMatchObject({ status: 404 });
    await expect(call('agentHistory', { id: outsider })).rejects.toMatchObject({ status: 404 });
  });

  it('rejects cross-mission and empty filters, other task diffs and global settings', async () => {
    for (const method of ['metrics', 'progress', 'events', 'conflicts', 'managerChat', 'proposals', 'getReport', 'agentHistory']) {
      for (const missionId of [other, '']) await expect(rpc.call(principal, method, { missionId, id: agent })).rejects.toMatchObject({ status: 403 });
    }
    for (const method of ['taskDiff', 'readDelivery']) await expect(rpc.call(principal, method, { id: hiddenTask })).rejects.toMatchObject({ status: 403 });
    for (const method of ['integrations', 'mcpStatus']) await expect(rpc.call(principal, method)).rejects.toMatchObject({ status: 403 });
    svc.updateAgent(owner, agent, { tools: [] });
    await expect(rpc.call(principal, 'metrics')).rejects.toThrow(/jlcon.read/);
    await expect(rpc.call(principal, 'requestDesk', { windows: ['A'] })).rejects.toThrow(/desk.request/);
  });

  it('binds delegation to the issuing task and prevents using a foreign agent, a wider-tool agent or an executable script', async () => {
    const args = { agentId: peer, title: 'QA', prompt: 'test', parentTaskId: hiddenTask };
    // Bia starts with shell and fs.write, which Ana lacks: delegating would widen Ana's permissions.
    await expect(rpc.call(principal, 'assignTask', args)).rejects.toMatchObject({ status: 403 });
    svc.updateAgent(owner, peer, { tools: ['jlcon.read'] });
    await expect(rpc.call(principal, 'assignTask', { ...args, requiredTools: ['shell'] })).rejects.toMatchObject({ status: 403 });
    expect(await rpc.call(principal, 'assignTask', args)).toMatchObject({ parentTaskId: task, missionId: mission, depth: 1 });
    await expect(rpc.call(principal, 'assignTask', { ...args, agentId: outsider })).rejects.toMatchObject({ status: 403 });
    await expect(rpc.call(principal, 'assignTask', { ...args, script: [] })).rejects.toMatchObject({ status: 403 });
  });

  it('attributes both executed and refused desktop actions to the real task and session', async () => {
    const g = svc.requestDesk(principal, { missionId: mission, agentId: agent, windows: ['A'], reason: 'test' });
    svc.decideDesk(owner, g.id, 'granted');
    const act = (window: string) => rpc.call(principal, 'deskAct', { window, action: 'click', target: 'Test', sessionId: 'spoof' });
    await act('A');
    await expect(act('B')).rejects.toMatchObject({ status: 403 });
    svc.decideDesk(owner, g.id, 'revoked');
    await expect(act('A')).rejects.toMatchObject({ status: 403 });
    expect(click).toHaveBeenCalledTimes(1);
    const events = svc.store.events().filter((e) => e.kind === 'desk');
    expect(events.map((e) => e.action)).toEqual(['click', 'refused', 'refused']);
    for (const event of events) expect(event).toMatchObject({ sessionId: principal.sessionId, taskId: task, agentId: agent, missionId: mission, simulated: true });
  });

  it.each(['pause', 'cancel', 'complete'] as const)('invalidates the credential and removes its file on %s', async (mode) => {
    const independent = svc.tokens.issue(owner);
    if (mode === 'pause') svc.pauseMission(owner, mission);
    else if (mode === 'cancel') svc.cancelTask(owner, task);
    else {
      finish();
      await vi.waitFor(() => expect(svc.task(task).status).toBe('done'));
    }
    expect(svc.tokens.resolve(token)).toBeUndefined();
    expect(svc.resolvePrincipal(token)).toBeUndefined();
    expect(fs.existsSync(tokenFile)).toBe(false);
    expect(svc.resolvePrincipal(independent)).toBe(owner);
    await expect(rpc.call(principal, 'whoami')).rejects.toMatchObject({ status: 403 });
  });
});
