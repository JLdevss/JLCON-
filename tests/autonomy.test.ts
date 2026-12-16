import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/core/store.js';
import { deliveryIssue, Service, WAIT_FULL } from '../src/core/service.js';
import { desktopRequest, Manager } from '../src/core/manager.js';
import { makeRpc } from '../src/daemon/rpc.js';
import { codexAdapter } from '../src/adapters/codex.js';
import { claudeAdapter } from '../src/adapters/claude.js';
import { checkDeskCommand } from '../src/adapters/deskcrew.js';
import type { Adapter, RunContext } from '../src/adapters/types.js';
import type { Principal, Task, TaskResult } from '../src/core/types.js';

// "Autonomia total": owner-only switch, per-mission approval (automatic with "Aceitar tudo"), every AI without its
// sandbox once approved, the whole desktop through Deskcrew, an autonomous manager, and "Parar tudo" takes it all back.
const owner: Principal = { role: 'owner', name: 'JG' };
const op: Principal = { role: 'operator', name: 'ai:codex', bound: true };
const YOUTUBE = 'use o descrew e abra o meu brave e abra o youtube em um video sobre ai enginhering';
// Real git worktrees and sessions: give each test room when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 90_000 });

let dir: string | undefined;
let svc: Service | undefined;
let mgr: Manager | undefined;
const deskCalls: { agent: string; verb: string; args: string[]; window?: string }[] = [];
const seen: { fullAccess?: boolean; prompt: string }[] = [];

/** Stands in for an AI CLI: records how it was launched and, like a real one, calls JL CON with its session token. */
function fakeAi(behaviour: (ctx: RunContext, p: Principal) => Promise<void> = async () => {}): Adapter {
  return {
    id: 'codex-cli',
    simulated: false,
    async run(ctx) {
      seen.push({ fullAccess: ctx.fullAccess, prompt: ctx.prompt });
      const token = fs.readFileSync(ctx.jlconMcp!.env.JLCON_TOKEN_FILE, 'utf8').trim();
      const p = svc!.resolvePrincipal(token)!;
      await behaviour(ctx, p);
      fs.writeFileSync(path.join(ctx.workdir, 'feito.txt'), 'ok\n');
      return { exitCode: 0, summary: 'Abri o Brave no vídeo.' };
    },
  };
}

function setup(adapter: Adapter = fakeAi()) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-autonomy-'));
  deskCalls.length = 0;
  seen.length = 0;
  svc = new Service(new Store(dir), {
    adapters: { 'codex-cli': adapter },
    tickMs: 100,
    url: 'http://127.0.0.1:9', // tokens are issued; nothing listens (the fake AI calls the service directly)
    desk: {
      click: async () => ({ ok: true, reply: 'ok', startedAt: '', endedAt: '' }),
      run: async (agent, verb, args, window) => (deskCalls.push({ agent, verb, args, window }), { ok: true, reply: `ok ${verb}`, startedAt: '', endedAt: '' }),
    },
  });
  mgr = new Manager(svc, { stallMs: 600000 });
  svc.start();
  mgr.start();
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
  await mgr?.stop();
  await svc?.shutdown();
  try {
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch {
    /* windows handles */
  }
  dir = svc = mgr = undefined;
});

async function oneTaskMission(s: Service, tools = ['fs.write', 'shell', 'jlcon.read'] as never[]) {
  const a = s.createAgent(owner, { name: 'Ana', role: 'Implementação', provider: 'codex-cli', tools });
  const m = await s.createMission(owner, { title: 'm', goal: 'g', floor: 'f', seed: { 'README.md': 'x\n' } });
  const t = s.assignTask(owner, { missionId: m.id, agentId: a.id, title: 'Fazer', prompt: 'grave feito.txt', dependsOn: [], role: 'implementacao' } as never);
  return { a, m, t };
}

describe('Autonomia total — switch', () => {
  it('is off by default, only the owner turns it on, and off restores every agent exactly', async () => {
    const s = setup();
    const rpc = makeRpc(s, mgr);
    expect(s.autonomy()).toBe(false);
    expect(await rpc.call(op, 'getSettings', {})).toMatchObject({ autonomy: { enabled: false } });
    await expect(rpc.call(op, 'setAutonomy', { enabled: true })).rejects.toThrow(/may not settings/);
    const before = s.createAgent(owner, { name: 'Rui', role: 'Revisão', provider: 'codex-cli', tools: ['fs.write', 'jlcon.read'] });
    await rpc.call(owner, 'setAutonomy', { enabled: true });
    expect(before.tools).toEqual(expect.arrayContaining(['pc.full', 'desk.full', 'shell']));
    const during = s.createAgent(owner, { name: 'Lia', role: 'Pesquisa', provider: 'codex-cli', tools: ['jlcon.read'] });
    expect(during.tools).toContain('pc.full');
    await rpc.call(owner, 'setAutonomy', { enabled: false });
    expect(before.tools).toEqual(['fs.write', 'jlcon.read']);
    expect(during.tools).toEqual(['jlcon.read']);
    expect(before.toolsBeforeAutonomy).toBeUndefined();
  });

  it('pc.full alone does nothing while the switch is off: the session keeps its sandbox', async () => {
    const s = setup();
    const { m } = await oneTaskMission(s, ['fs.write', 'shell', 'jlcon.read', 'pc.full'] as never[]);
    s.startMission(owner, m.id);
    await waitFor(() => s.mission(m.id).status === 'done');
    expect(seen[0].fullAccess).toBe(false);
    expect(s.state.grants).toHaveLength(0);
  });
});

describe('Autonomia total — approval per mission', () => {
  it('without "Aceitar tudo" the task waits for the owner, then runs without sandbox once approved', async () => {
    const s = setup();
    s.setAutonomy(owner, true);
    const { m, t } = await oneTaskMission(s);
    s.startMission(owner, m.id);
    await waitFor(() => s.task(t.id).error === WAIT_FULL);
    expect(s.task(t.id).status).toBe('blocked');
    expect(seen).toHaveLength(0);
    const g = s.state.grants.find((x) => x.scope === 'pc' && x.missionId === m.id)!;
    expect(g.status).toBe('pending');
    // waiting is not "settled": the mission stays running
    await new Promise((r) => setTimeout(r, 400));
    expect(s.mission(m.id).status).toBe('running');
    await expect(makeRpc(s, mgr).call(op, 'decideDesk', { id: g.id, decision: 'granted' })).rejects.toThrow(/may not desk.decide/);
    s.decideDesk(owner, g.id, 'granted');
    await waitFor(() => s.mission(m.id).status === 'done');
    expect(seen[0].fullAccess).toBe(true);
    expect(seen[0].prompt).toMatch(/acesso total/);
    expect(s.state.sessions[0].fullAccess).toBe(true);
  });

  it('with "Aceitar tudo" the approval is automatic; a refusal runs the task inside the sandbox', async () => {
    const s = setup();
    s.setAutonomy(owner, true);
    s.setAutoApprove(owner, true);
    const one = await oneTaskMission(s);
    s.startMission(owner, one.m.id);
    await waitFor(() => s.mission(one.m.id).status === 'done');
    expect(seen.at(-1)!.fullAccess).toBe(true);
    expect(s.state.grants.find((g) => g.missionId === one.m.id)).toMatchObject({ scope: 'pc', status: 'granted', autoGranted: true });

    s.setAutoApprove(owner, false);
    const m2 = await s.createMission(owner, { title: 'm2', goal: 'g', floor: 'f', seed: { 'README.md': 'x\n' } });
    const t2 = s.assignTask(owner, { missionId: m2.id, agentId: one.a.id, title: 'De novo', prompt: 'grave', dependsOn: [], role: 'implementacao' } as never);
    s.startMission(owner, m2.id);
    await waitFor(() => s.task(t2.id).error === WAIT_FULL);
    s.decideDesk(owner, s.state.grants.find((g) => g.missionId === m2.id)!.id, 'denied');
    await waitFor(() => s.mission(m2.id).status === 'done');
    expect(seen.at(-1)!.fullAccess).toBe(false);
  });

  it('"Parar tudo" revokes approvals and pauses a session running without sandbox', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const s = setup({ id: 'codex-cli', simulated: false, run: async (ctx) => (seen.push({ fullAccess: ctx.fullAccess, prompt: '' }), await Promise.race([hold, new Promise((r) => ctx.signal.addEventListener('abort', r))]), { exitCode: null, summary: '', error: 'interrompida' }) });
    s.setAutonomy(owner, true);
    s.setAutoApprove(owner, true);
    const { m, t } = await oneTaskMission(s);
    s.startMission(owner, m.id);
    await waitFor(() => seen.length === 1 && s.task(t.id).status === 'running');
    s.setAutonomy(owner, false);
    await waitFor(() => s.task(t.id).status === 'paused');
    expect(s.state.grants.find((g) => g.missionId === m.id)!.status).toBe('revoked');
    release();
  });
});

describe('Autonomia total — the whole desktop through Deskcrew', () => {
  it('a live agent runs any allowed command as itself; typed text is not logged; identity flags are refused', async () => {
    const results: unknown[] = [];
    const s = setup(
      fakeAi(async (_ctx, p) => {
        results.push(await s.deskAct(p, { command: 'launch', args: ['brave', 'https://www.youtube.com/results?search_query=ai+engineering'] }));
        results.push(await s.deskAct(p, { command: 'type', window: 'YouTube - Brave', args: ['segredo123'] }));
        await expect(s.deskAct(p, { command: 'click', args: ['--agent', 'Outro', 'Play'] })).rejects.toThrow(/age como ele mesmo/);
        await expect(s.deskAct(p, { command: 'setup', args: [] })).rejects.toThrow(/não permitido/);
      }),
    );
    s.setAutonomy(owner, true);
    s.setAutoApprove(owner, true);
    const { m } = await oneTaskMission(s);
    s.startMission(owner, m.id);
    await waitFor(() => s.mission(m.id).status === 'done');
    expect(deskCalls.map((c) => [c.agent, c.verb])).toEqual([['Ana', 'launch'], ['Ana', 'type']]);
    const typed = s.store.events({ missionId: m.id, limit: 500 }).find((e) => e.kind === 'desk' && e.action === 'type')!;
    expect(JSON.stringify(typed.data)).not.toContain('segredo123');
    expect(typed.data.args).toEqual(['[10 caracteres]']);
  });

  it('without "Aceitar tudo" the first command asks the owner and is refused until approved', async () => {
    let refusal = '';
    const s = setup(
      fakeAi(async (_ctx, p) => {
        await s.deskAct(p, { command: 'windows', args: [] }).catch((e) => (refusal = String(e.message)));
      }),
    );
    s.setAutonomy(owner, true);
    const { a, m, t } = await oneTaskMission(s);
    // approve the PC gate for this test but not the desktop: a separate desktop request must appear
    s.startMission(owner, m.id);
    await waitFor(() => s.task(t.id).error === WAIT_FULL);
    s.decideDesk(owner, s.state.grants.find((g) => g.scope === 'pc')!.id, 'denied');
    await waitFor(() => s.mission(m.id).status !== 'running');
    expect(refusal).toMatch(/pendente/);
    expect(s.state.grants.find((g) => g.scope === 'desktop' && g.agentId === a.id)!.status).toBe('pending');
    expect(deskCalls).toHaveLength(0);
  });

  it('checkDeskCommand only accepts real Deskcrew verbs and string arguments', () => {
    expect(checkDeskCommand('launch', ['brave'])).toBeUndefined();
    expect(checkDeskCommand('mcp', [])).toMatch(/não permitido/);
    expect(checkDeskCommand('click', [1 as never])).toMatch(/inválidos/);
    expect(checkDeskCommand('click', ['--session=abc'])).toMatch(/ele mesmo/);
  });
});

describe('Gerente — pedidos de desktop', () => {
  it('recognises desktop requests (the user\'s own words) but not requests to build an app', () => {
    expect(desktopRequest(YOUTUBE)).toBe(true);
    expect(desktopRequest('abra o bloco de notas e digite oi')).toBe(true);
    expect(desktopRequest('controle o meu pc e feche o spotify')).toBe(true);
    expect(desktopRequest('crie um app desktop em electron que abra o navegador')).toBe(false);
    expect(desktopRequest('Quero um formulário de contato local com validação e testes')).toBe(false);
  });

  it('autonomy off: explains what to turn on and creates nothing (no quota spent)', async () => {
    const s = setup();
    await expect(mgr!.handle(owner, { text: YOUTUBE, executor: 'codex-cli' })).rejects.toThrow(/Autonomia total/);
    expect(s.state.missions).toHaveLength(0);
    expect(seen).toHaveLength(0);
  });

  it('autonomy on: ONE desktop task, no tests, no files required, short chat; done when Deskcrew was used', async () => {
    const s = setup(
      fakeAi(async (_ctx, p) => {
        await s.deskAct(p, { command: 'launch', args: ['brave', 'https://www.youtube.com/results?search_query=ai+engineering'] });
      }),
    );
    s.setAutonomy(owner, true);
    s.setAutoApprove(owner, true);
    const { mission, tasks } = await mgr!.handle(owner, { text: YOUTUBE, executor: 'codex-cli' });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].role).toBe('desktop');
    expect(mission.testCommand).toBeUndefined();
    await waitFor(() => s.mission(mission.id).status === 'done');
    const chat = s.state.chat.filter((c) => c.missionId === mission.id && c.from !== 'owner').map((c) => c.text);
    for (const line of chat) {
      expect(line.length).toBeLessThan(260);
      expect(line).not.toMatch(/codex-cli|plano feito|→|limite \d+ sess/i);
    }
    expect(seen[0].prompt).toMatch(/desktop_act/);
  });

  it('a desktop task that never used Deskcrew is not marked as done', () => {
    const t = { role: 'desktop' } as Task;
    const r = { files: [] } as unknown as TaskResult;
    expect(deliveryIssue(t, r, 0)).toMatch(/sem usar o Deskcrew/);
    expect(deliveryIssue(t, r, 2)).toBeUndefined();
  });
});

describe('Gerente autônomo', () => {
  it('with no substitute, hires one by itself and moves the task (no question to the owner)', async () => {
    const s = setup({
      id: 'codex-cli',
      simulated: false,
      run: async (ctx) => {
        seen.push({ fullAccess: ctx.fullAccess, prompt: '' });
        if (ctx.agent.name === 'Ana') return { exitCode: 1, summary: '', error: 'travou' };
        fs.writeFileSync(path.join(ctx.workdir, 'feito.txt'), 'ok\n');
        return { exitCode: 0, summary: 'ok' };
      },
    });
    s.setAutonomy(owner, true);
    s.setAutoApprove(owner, true);
    const { m, t } = await oneTaskMission(s);
    s.startMission(owner, m.id);
    await waitFor(() => s.mission(m.id).status === 'done');
    const pr = s.state.proposals.find((p) => p.taskId === t.id)!;
    expect(pr).toMatchObject({ status: 'accepted', decidedBy: 'auto:autonomia-total' });
    expect(s.agent(s.task(t.id).agentId).name).not.toBe('Ana');
    const said = s.state.chat.filter((c) => c.missionId === m.id).map((c) => c.text).join('\n');
    expect(said).toMatch(/Contratei .* e passei a tarefa/);
    expect(said).not.toMatch(/Decisão sua|Aceitar\?/);
  });
});

describe('the AIs run without their sandbox only when approved', () => {
  const fake = (f: string) => {
    // The child gets a filtered environment, so the fake CLI writes next to itself.
    fs.writeFileSync(f, "import fs from 'node:fs';\nfs.writeFileSync(new URL('./args.json', import.meta.url), JSON.stringify(process.argv.slice(2)));\n");
    return f;
  };
  async function argsOf(adapter: Adapter, envName: string, fullAccess: boolean) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-args-'));
    const out = path.join(tmp, 'args.json');
    process.env[envName] = fake(path.join(tmp, 'cli.mjs'));
    try {
      await adapter.run({
        task: { id: 't', role: 'implementacao' } as Task,
        agent: { name: 'Ana', tools: ['fs.write', 'shell'] } as never,
        workdir: tmp,
        prompt: 'oi',
        onEvent: () => {},
        signal: new AbortController().signal,
        fullAccess,
      });
      return JSON.parse(fs.readFileSync(out, 'utf8')) as string[];
    } finally {
      delete process.env[envName];
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  it('Codex: danger-full-access only with full access', async () => {
    const full = await argsOf(codexAdapter, 'JLCON_CODEX_PATH', true);
    expect(full[full.indexOf('-s') + 1]).toBe('danger-full-access');
    const normal = await argsOf(codexAdapter, 'JLCON_CODEX_PATH', false);
    expect(normal[normal.indexOf('-s') + 1]).toBe('workspace-write');
  });
  it('Claude: bypassPermissions with the default tools only with full access', async () => {
    const full = await argsOf(claudeAdapter, 'JLCON_CLAUDE_PATH', true);
    expect(full[full.indexOf('--permission-mode') + 1]).toBe('bypassPermissions');
    expect(full[full.indexOf('--tools') + 1]).toBe('default');
    expect(full).not.toContain('--restricted');
    const normal = await argsOf(claudeAdapter, 'JLCON_CLAUDE_PATH', false);
    expect(normal[normal.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(normal).toContain('--restricted');
  });
});
