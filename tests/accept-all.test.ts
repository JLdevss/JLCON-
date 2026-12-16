import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core/store.js';
import { Service } from '../src/core/service.js';
import { Manager } from '../src/core/manager.js';
import { scriptedAdapter } from '../src/adapters/scripted.js';
import { makeRpc } from '../src/daemon/rpc.js';
import type { Adapter } from '../src/adapters/types.js';
import type { Principal, Task } from '../src/core/types.js';

// "Aceitar tudo": owner-only, off by default, accepts only what keeps permissions the same, and turning it off
// takes back what it granted. The scripted adapter is the test executor (no AI).
process.env.JLCON_SCRIPTED_AGENT = path.resolve('dist/scripted-agent.mjs');
const owner: Principal = { role: 'owner', name: 'JG' };
const op: Principal = { role: 'operator', name: 'ai:codex', bound: true };
const MESSAGE = 'Quero um formulário de contato local com validação, testes automatizados, revisão e documentação. Nada pode ir para a rede.';

let dir: string | undefined;
let svc: Service | undefined;
let mgr: Manager | undefined;
function setup(adapter: Adapter = scriptedAdapter) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-accept-'));
  svc = new Service(new Store(dir), { adapters: { simulated: adapter }, tickMs: 100 });
  mgr = new Manager(svc, { stallMs: 600000 });
  svc.start();
  mgr.start();
  return svc;
}
async function waitFor(pred: () => boolean, ms = 60000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 100));
  }
}
afterEach(async () => {
  await mgr?.stop();
  await svc?.shutdown();
  try {
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch {
    /* windows handles */
  }
  dir = svc = mgr = undefined;
});

describe('Aceitar tudo — switch', () => {
  it('is off by default, only the owner can change it, and it is visible through getSettings', async () => {
    const s = setup();
    const rpc = makeRpc(s, mgr);
    expect(s.autoApprove()).toBe(false);
    expect(await rpc.call(op, 'getSettings', {})).toMatchObject({ autoApprove: { enabled: false } });
    await expect(rpc.call(op, 'setAutoApprove', { enabled: true })).rejects.toThrow(/may not settings/);
    await rpc.call(owner, 'setAutoApprove', { enabled: true });
    expect(s.autoApprove()).toBe(true);
    expect(s.store.events({}).some((e) => e.action === 'auto_approve_on')).toBe(true);
    // An old state.json without the field (shallow merge) still reads as OFF.
    s.state.settings = { maxGlobalSessions: 8 };
    expect(s.autoApprove()).toBe(false);
  });

  it('rejects agents on a provider without an executor (no hidden test provider in normal use)', () => {
    const s = setup();
    expect(() => s.createAgent(owner, { name: 'Zé', role: 'Implementação', provider: 'codex-cli' })).toThrow(/sem executor/);
    const a = s.createAgent(owner, { name: 'Lu', role: 'Implementação', provider: 'simulated' });
    expect(() => s.updateAgent(owner, a.id, { provider: 'grok-build' })).toThrow(/sem executor/);
  });
});

describe('Aceitar tudo — desktop requests', () => {
  async function liveAgent(s: Service) {
    const a = s.createAgent(owner, { name: 'Rui', role: 'Operações', provider: 'simulated', tools: ['desk.request'] });
    const m = await s.createMission(owner, { title: 'm', goal: 'g', floor: 'f', seed: { 'README.md': 'x\n' } });
    m.status = 'running';
    const t = { id: 'task_live', missionId: m.id, agentId: a.id, title: 't', prompt: 'p', dependsOn: [], depth: 0, status: 'running', createdBy: 'JG', createdAt: new Date().toISOString() } as Task;
    s.state.tasks.push(t);
    const agentP: Principal = { role: 'agent', name: `agent:${a.id}`, agentId: a.id, missionId: m.id, taskId: t.id, sessionId: 's1' };
    return { a, m, t, agentP };
  }

  it('off: a request stays pending for the owner', async () => {
    const s = setup();
    const { a, m, agentP } = await liveAgent(s);
    const g = s.requestDesk(agentP, { missionId: m.id, agentId: a.id, windows: ['Bloco de Notas'], reason: 'r' });
    expect(g.status).toBe('pending');
  });

  it('on: only the windows the live agent named are granted, and turning it off revokes them', async () => {
    const s = setup();
    s.setAutoApprove(owner, true);
    const { a, m, agentP } = await liveAgent(s);
    const g = s.requestDesk(agentP, { missionId: m.id, agentId: a.id, windows: [' Bloco de Notas ', 'Bloco de Notas'], reason: 'r' });
    expect(g).toMatchObject({ status: 'granted', autoGranted: true, windows: ['Bloco de Notas'] });
    // an operator (or an AI client) asking on the agent's behalf is never auto-granted
    const byOp = s.requestDesk(op, { missionId: m.id, agentId: a.id, windows: ['Calculadora'], reason: 'r' });
    expect(byOp.status).toBe('pending');
    s.setAutoApprove(owner, false);
    expect(g.status).toBe('revoked');
    expect(byOp.status).toBe('pending'); // untouched: it was never auto-granted
  });
});

describe('Aceitar tudo — reassignment proposals', () => {
  it('accepts a same-permission substitute by itself; the tools of every agent stay the same', async () => {
    const flaky: Adapter = {
      id: 'simulated',
      simulated: true,
      run: async (ctx) => (ctx.agent.name === 'Bia' ? { exitCode: 1, summary: '', error: 'Not logged in' } : scriptedAdapter.run(ctx)),
    };
    const s = setup(flaky);
    s.setAutoApprove(owner, true);
    const impl = ['fs.write', 'shell', 'jlcon.read'] as const;
    s.createAgent(owner, { name: 'Bia', role: 'Implementação', provider: 'simulated', tools: [...impl] });
    s.createAgent(owner, { name: 'Caio', role: 'Implementação', provider: 'simulated', tools: [...impl] });
    const toolsBefore = JSON.stringify(s.state.agents.map((a) => [a.name, a.tools]));
    const { mission, tasks } = await mgr!.handle(owner, { text: MESSAGE, executor: 'simulated' });
    await waitFor(() => s.state.proposals.some((p) => p.missionId === mission.id && p.status === 'accepted'));
    const pr = s.state.proposals.find((p) => p.missionId === mission.id)!;
    expect(pr.decidedBy).toBe('auto:aceitar-tudo');
    await waitFor(() => s.mission(mission.id).status === 'done', 90000);
    expect(s.agent(s.task(tasks[0].id).agentId).name).toBe('Caio');
    expect(JSON.stringify(s.state.agents.filter((a) => ['Bia', 'Caio'].includes(a.name)).map((a) => [a.name, a.tools]))).toBe(toolsBefore);
  }, 120000);
});

describe('normal use has no simulation', () => {
  it('the real planner is required for a real executor: no rule planner by request', async () => {
    const s = setup();
    const fake: Adapter = { id: 'codex-cli', simulated: false, run: async () => ({ exitCode: 1, summary: '', error: 'sem conta' }) };
    (s as unknown as { cfg: { adapters: Record<string, Adapter> } }).cfg.adapters['codex-cli'] = fake;
    await expect(mgr!.handle(owner, { text: 'faça algo', executor: 'codex-cli', planner: 'simulated' as never })).rejects.toThrow(/planejador por regras não está disponível/);
  });
});
