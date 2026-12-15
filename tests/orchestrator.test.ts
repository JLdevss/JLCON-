import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core/store.js';
import { Service } from '../src/core/service.js';
import { scriptedAdapter } from '../src/adapters/scripted.js';
import { createSampleMission } from '../src/core/sample.js';
import type { Principal } from '../src/core/types.js';

// These tests use the SCRIPTED provider (real OS processes, real git, real `node --test`, no AI).
process.env.JLCON_SCRIPTED_AGENT = path.resolve('dist/scripted-agent.mjs');

const op: Principal = { role: 'operator', name: 'test' };
let dir: string;
let svc: Service;

async function waitFor(pred: () => boolean, ms = 60000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-test-'));
  svc = new Service(new Store(dir), { adapters: { simulated: scriptedAdapter }, tickMs: 100 });
  svc.start();
});
afterEach(async () => {
  await svc.shutdown();
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch {
    /* Windows may still hold handles of killed processes; temp dir is left behind */
  }
});

describe('orchestrator with 4 parallel sessions', () => {
  it('runs 4 independent sessions at the same time, then the dependent verification', async () => {
    const { mission, tasks } = await createSampleMission(svc, op, 'simulated');
    let maxConcurrent = 0;
    const pids = new Set<number>();
    svc.store.onEvent((e) => {
      maxConcurrent = Math.max(maxConcurrent, svc.runningCount(mission.id));
      if (e.action === 'process') pids.add(Number(e.data.pid));
    });
    svc.startMission(op, mission.id);
    await waitFor(() => ['done', 'failed'].includes(svc.mission(mission.id).status), 90000);

    expect(maxConcurrent).toBeGreaterThanOrEqual(4);
    expect(pids.size).toBe(5); // 5 sessions = 5 distinct OS processes
    for (const t of tasks) expect(svc.task(t.id).status).toBe('done');

    const impl = svc.task(tasks[0].id).result!;
    expect(impl.files.map((f) => f.path).sort()).toEqual(['index.html', 'src/form.js']);
    expect(impl.linesAdded).toBeGreaterThan(10);
    // No test files in the implementer's copy: 0 tests is NOT reported as a pass.
    expect(impl.tests).toMatchObject({ count: 0, passed: false });

    // Tester's own worktree only has the stub implementation → its tests fail there (measured honestly)…
    expect(svc.task(tasks[2].id).result!.tests!.passed).toBe(false);
    // …and the dependent verification runs on impl + tests merged → passes.
    const verify = svc.task(tasks[4].id);
    expect(verify.result!.tests!.passed).toBe(true);
    expect(verify.result!.tests!.count).toBe(6);
    expect(verify.startedAt! >= svc.task(tasks[0].id).endedAt!).toBe(true);

    const conflicts = await svc.conflicts(op, mission.id);
    expect(conflicts.every((c) => c.conflicts.length === 0)).toBe(true);
    const m = svc.metrics(op, mission.id).find((x) => x.agentId === tasks[0].agentId)!;
    expect(m.tasksDone).toBe(1);
    expect(m.simulated).toBe(true);
  }, 120000);

  it('respects the configured session limit: the rest waits in the queue', async () => {
    const { mission } = await createSampleMission(svc, op, 'simulated', { maxParallel: 2 });
    let maxConcurrent = 0;
    let sawQueued = false;
    svc.store.onEvent(() => {
      maxConcurrent = Math.max(maxConcurrent, svc.runningCount(mission.id));
      if (svc.runningCount(mission.id) === 2 && svc.state.tasks.some((t) => t.missionId === mission.id && t.status === 'queued')) sawQueued = true;
    });
    svc.startMission(op, mission.id);
    await waitFor(() => ['done', 'failed'].includes(svc.mission(mission.id).status), 90000);
    expect(maxConcurrent).toBe(2);
    expect(sawQueued).toBe(true);
    expect(svc.mission(mission.id).status).toBe('done');
  }, 120000);

  it('cancel stops running sessions and revokes desktop grants', async () => {
    const owner: Principal = { role: 'owner', name: 'ui' };
    const { mission, agents } = await createSampleMission(svc, op, 'simulated');
    const g = svc.requestDesk(op, { missionId: mission.id, agentId: agents[0].id, windows: ['X'], reason: 'test' });
    svc.decideDesk(owner, g.id, 'granted');
    svc.startMission(op, mission.id);
    await waitFor(() => svc.runningCount(mission.id) >= 1);
    svc.cancelMission(op, mission.id);
    await waitFor(() => svc.runningCount(mission.id) === 0, 15000);
    expect(svc.state.grants.find((x) => x.id === g.id)!.status).toBe('revoked');
    expect(svc.state.tasks.filter((t) => t.missionId === mission.id).every((t) => t.status === 'cancelled')).toBe(true);
  }, 60000);

  it('agents can delegate inside limits but cannot escalate or click without a grant', async () => {
    const { mission, agents } = await createSampleMission(svc, op, 'simulated');
    const agentP: Principal = { role: 'agent', name: 'agent:Ana', agentId: agents[0].id, missionId: mission.id };
    const sub = svc.assignTask(agentP, { missionId: mission.id, agentId: agents[1].id, title: 'sub', prompt: 'x' });
    expect(sub.createdBy).toBe(`agent:${agents[0].id}`);
    expect(() => svc.updateAgent(agentP, agents[0].id, { tools: ['desk.request', 'fs.write'] })).toThrow(/may not/);
    await expect(svc.deskAct(agentP, { window: 'Anything', action: 'click', target: 'OK' })).rejects.toThrow(/no desktop grant/);
    svc.updateLimits(op, mission.id, { maxTasks: svc.state.tasks.length });
    expect(() => svc.assignTask(agentP, { missionId: mission.id, agentId: agents[1].id, title: 'sub2', prompt: 'x' })).toThrow(/limit/);
  });
});
