import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core/store.js';
import { Service } from '../src/core/service.js';
import { Manager, rulePlan } from '../src/core/manager.js';
import { scriptedAdapter } from '../src/adapters/scripted.js';
import type { Adapter } from '../src/adapters/types.js';
import type { Principal } from '../src/core/types.js';

// Planner: rule-based (SIMULATED, no AI). Executor: scripted test provider (real processes, no AI).
process.env.JLCON_SCRIPTED_AGENT = path.resolve('dist/scripted-agent.mjs');
const owner: Principal = { role: 'owner', name: 'JG' };
const MESSAGE = 'Quero um formulário de contato local com validação, testes automatizados, revisão e documentação. Nada pode ir para a rede.';

let dir: string | undefined;
let svc: Service | undefined;
let mgr: Manager | undefined;

function setup(adapter: Adapter = scriptedAdapter, stallMs = 600000) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-mgr-'));
  svc = new Service(new Store(dir), { adapters: { simulated: adapter }, tickMs: 100 });
  mgr = new Manager(svc, { stallMs });
  svc.start();
  mgr.start();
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

describe('rule planner (simulated)', () => {
  it('turns a message into tasks with dependencies and is labelled as simulated', () => {
    const p = rulePlan(MESSAGE);
    expect(p.note).toMatch(/simulado.*sem IA/);
    expect(p.tasks.map((t) => t.role)).toEqual(['implementacao', 'testes', 'revisao', 'documentacao', 'testes']);
    expect(p.tasks.find((t) => t.key === 'verify')!.dependsOn).toEqual(['impl', 'tests']);
    const r = rulePlan('Pesquise e compare bibliotecas de gráficos e faça um protótipo');
    expect(r.tasks[0].role).toBe('pesquisa');
    expect(r.tasks.find((t) => t.key === 'impl')!.dependsOn).toEqual(['pesquisa']);
  });
});

describe('Gerente Geral from a single owner message', () => {
  it('plans, assigns by role, runs in parallel and reports verified deliveries + pending decisions', async () => {
    setup();
    const { mission, tasks, plan } = await mgr!.handle(owner, { text: MESSAGE, executor: 'simulated' });
    expect(plan.simulated).toBe(true);
    expect(tasks).toHaveLength(5);
    // each task went to an agent whose role matches and who already has the required tools
    for (const t of tasks) {
      const a = svc!.agent(t.agentId);
      expect(t.requiredTools!.every((x) => a.tools.includes(x))).toBe(true);
      expect(t.rationale).toContain(a.name);
    }
    expect(new Set(tasks.slice(0, 4).map((t) => t.agentId)).size).toBe(4);
    let maxConcurrent = 0;
    svc!.store.onEvent(() => (maxConcurrent = Math.max(maxConcurrent, svc!.runningCount(mission.id))));
    await waitFor(() => !!svc!.state.reports.find((r) => r.missionId === mission.id));

    expect(maxConcurrent).toBeGreaterThanOrEqual(4);
    const report = mgr!.getReport(owner, mission.id)!;
    expect(report.outcome).toBe('done');
    expect(report.plannerSimulated).toBe(true);
    expect(report.executionSimulated).toBe(true);
    const verify = report.tasks.find((t) => t.title.startsWith('Verificar'))!;
    expect(verify.verified!.tests).toEqual({ count: 6, passed: true });
    expect(report.pendingDecisions.some((d) => /SIMULADO/.test(d))).toBe(true);
    expect(report.pendingDecisions.filter((d) => /^Aplicar/.test(d))).toHaveLength(4);

    const chat = mgr!.chat(owner, mission.id);
    expect(chat[0]).toMatchObject({ from: 'owner', text: MESSAGE });
    // Short chat: the simulated plan is still flagged up front; the task list lives in the mission panel.
    expect(chat[1].text).toMatch(/^⚠ Plano de teste \(sem IA\)/);
    expect(chat[1].text.length).toBeLessThan(200);
    expect(chat.at(-1)!.text).toMatch(/Relatório/);
  }, 120000);

  it('a failing agent gets a reassignment proposal to a peer that already has the permissions — never widened', async () => {
    const flaky: Adapter = {
      id: 'simulated',
      simulated: true,
      run: async (ctx) => (ctx.agent.name === 'Bia' ? { exitCode: 1, summary: '', error: 'Not logged in' } : scriptedAdapter.run(ctx)),
    };
    setup(flaky);
    const impl = ['fs.write', 'shell', 'jlcon.read'] as const;
    svc!.createAgent(owner, { name: 'Bia', role: 'Implementação', provider: 'simulated', tools: [...impl] });
    svc!.createAgent(owner, { name: 'Duda', role: 'Implementação', provider: 'simulated', tools: ['fs.write'] }); // lacks shell
    svc!.createAgent(owner, { name: 'Caio', role: 'Implementação', provider: 'simulated', tools: [...impl] });
    const toolsBefore = JSON.stringify(svc!.state.agents.map((a) => [a.name, a.tools]));

    const { mission, tasks } = await mgr!.handle(owner, { text: MESSAGE, executor: 'simulated' });
    expect(svc!.agent(tasks[0].agentId).name).toBe('Bia');
    await waitFor(() => svc!.state.proposals.some((p) => p.missionId === mission.id));
    const pr = svc!.state.proposals.find((p) => p.missionId === mission.id)!;
    expect(svc!.agent(pr.toAgentId!).name).toBe('Caio'); // not Duda: she lacks "shell"
    await waitFor(() => svc!.mission(mission.id).status === 'failed' && !!svc!.state.reports.find((r) => r.missionId === mission.id)); // settled, waiting for the owner
    const verifyTask = svc!.task(tasks[4].id);
    expect(verifyTask.status).toBe('blocked'); // dependent waits instead of being cancelled
    const r1 = mgr!.getReport(owner, mission.id)!;
    expect(r1.pendingDecisions[0]).toMatch(/Reatribuir .* Bia para Caio/);

    await mgr!.decide(owner, pr.id, 'accepted');
    await waitFor(() => svc!.mission(mission.id).status === 'done');
    expect(svc!.agent(svc!.task(tasks[0].id).agentId).name).toBe('Caio');
    expect(svc!.task(tasks[4].id).result!.tests).toMatchObject({ count: 6, passed: true });
    expect(JSON.stringify(svc!.state.agents.filter((a) => ['Bia', 'Duda', 'Caio'].includes(a.name)).map((a) => [a.name, a.tools]))).toBe(toolsBefore);
    await waitFor(() => mgr!.getReport(owner, mission.id)!.outcome === 'done');
  }, 120000);

  it('an agent that goes silent is detected as stuck, interrupted and reassigned', async () => {
    const silent: Adapter = {
      id: 'simulated',
      simulated: true,
      run: (ctx) =>
        ctx.agent.name === 'Bia'
          ? new Promise((resolve) => ctx.signal.addEventListener('abort', () => resolve({ exitCode: null, summary: '' })))
          : scriptedAdapter.run(ctx),
    };
    setup(silent, 1500);
    svc!.createAgent(owner, { name: 'Bia', role: 'Implementação', provider: 'simulated', tools: ['fs.write', 'shell', 'jlcon.read'] });
    svc!.createAgent(owner, { name: 'Caio', role: 'Implementação', provider: 'simulated', tools: ['fs.write', 'shell', 'jlcon.read'] });
    const { mission, tasks } = await mgr!.handle(owner, { text: MESSAGE, executor: 'simulated' });
    await waitFor(() => svc!.state.proposals.some((p) => p.taskId === tasks[0].id), 20000);
    const pr = svc!.state.proposals.find((p) => p.taskId === tasks[0].id)!;
    expect(pr.reason).toMatch(/sem atividade/);
    expect(svc!.task(tasks[0].id).status).toBe('running');
    await mgr!.decide(owner, pr.id, 'accepted');
    await waitFor(() => svc!.mission(mission.id).status === 'done', 60000);
    expect(svc!.agent(svc!.task(tasks[0].id).agentId).name).toBe('Caio');
  }, 120000);
});
