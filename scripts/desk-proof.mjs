// Deskcrew proof: N sessions, N disposable windows, N cursor identities, each clicking its own button.
// Usage: node scripts/desk-proof.mjs [--agents 4] [--provider simulated]
// Requires deskcrew on PATH or JLCON_DESKCREW_PATH. Windows only (WinForms proof windows).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Fail closed on missing, unrelated, duplicated or non-overlapping evidence. */
export function verifyDeskProof({ agents: n, provider, sessions, tasks, windows, events, refusedCrossWindow }) {
  if (!Number.isInteger(n) || n < 4 || sessions.length !== n || tasks.length !== n || windows.length !== n) return false;
  const clicks = events.filter((e) => e.kind === 'desk' && e.action === 'click');
  if (clicks.length !== n || events.some((e) => e.kind === 'desk' && e.action === 'click_failed')) return false;
  if (!refusedCrossWindow || !events.some((e) => e.kind === 'desk' && e.action === 'refused' && e.data.window === 'JLCON Prova 2' &&
    sessions.some((s) => s.agent === 'Cursor-1' && e.sessionId === s.id && e.taskId === s.taskId && e.agentId === s.agentId))) return false;
  if (new Set(sessions.map((s) => s.id)).size !== n || new Set(sessions.map((s) => s.pid)).size !== n ||
      new Set(sessions.map((s) => s.taskId)).size !== n || new Set(sessions.map((s) => s.agentId)).size !== n ||
      new Set(clicks.map((e) => e.data.handle)).size !== n) return false;
  if (provider !== 'simulated' && new Set(sessions.map((s) => s.providerSessionId)).size !== n) return false;
  const latestStart = Math.max(...clicks.map((e) => Date.parse(e.data.startedAt)));
  const earliestEnd = Math.min(...clicks.map((e) => Date.parse(e.data.endedAt)));
  if (!(latestStart < earliestEnd)) return false;
  return windows.every((w, i) => {
    const agent = `Cursor-${i + 1}`;
    const s = sessions.find((s) => s.agent === agent);
    if (!s?.id || !s.taskId || !s.agentId || !Number.isInteger(s.pid) || s.pid <= 0 || s.provider !== provider ||
        s.simulated !== (provider === 'simulated') || (!s.simulated && !s.providerSessionId)) return false;
    if (!tasks.some((t) => t.id === s.taskId && t.sessionId === s.id && t.agent === agent && t.status === 'done')) return false;
    if (w.clicks !== 1 || w.window !== `JLCON Prova ${i + 1}` || w.button !== `Agente ${i + 1} clicar`) return false;
    const click = clicks.find((e) => e.sessionId === s.id && e.agentId === s.agentId && e.taskId === s.taskId);
    if (!click?.measured || !click.data.handle || click.data.window !== w.window || click.data.target !== w.button || click.data.cursor !== agent) return false;
    const start = Date.parse(click.data.startedAt), end = Date.parse(click.data.endedAt), at = Date.parse(w.at);
    return Date.parse(s.startedAt) <= start && start <= at && at <= end && end <= Date.parse(s.endedAt);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runProof();

async function runProof() {
  if (process.platform !== 'win32') throw new Error('Esta prova usa janelas WinForms e requer Windows.');
  const args = process.argv.slice(2);
  const N = args.includes('--agents') ? Number(args[args.indexOf('--agents') + 1]) : 4;
  if (!Number.isSafeInteger(N) || N < 4) throw new Error('A prova exige pelo menos quatro sessões.');
  const provider = args.includes('--provider') ? args[args.indexOf('--provider') + 1] : 'simulated';
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(root, 'docs', 'proofs', `deskcrew-${stamp}`);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jlcon-deskproof-'));
  fs.mkdirSync(outDir, { recursive: true });
  process.env.JLCON_HOME = home;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const { startDaemon } = await import(pathToFileURL(path.join(root, 'dist', 'daemon.mjs')).href);

  // 1) disposable windows
  const wins = [];
  let d;
  try {
    for (let i = 1; i <= N; i++) {
      const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', 'proof-window.ps1'), '-N', String(i), '-Out', outDir, '-X', String(40 + ((i - 1) % 4) * 380), '-Y', String(60 + Math.floor((i - 1) / 4) * 230)], { stdio: 'ignore', windowsHide: false });
      wins.push(p);
    }
    const ready = () => wins.every((win, i) => win.exitCode === null && fs.existsSync(path.join(outDir, `window-${i + 1}.json`)));
    for (let t = 0; t < 100 && !ready(); t++) await sleep(200);
    await sleep(1500);
    if (!ready()) throw new Error('As janelas descartáveis não abriram. Nenhum clique foi tentado.');

    // 2) JL CON daemon with owner token (the human's approval role, used here by the harness)
    d = await startDaemon({ home, allowSimulated: provider === 'simulated' });
    const call = async (token, method, params = {}) => {
      const r = await fetch(d.url + '/api/rpc', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-jlcon-client': 'desk-proof' }, body: JSON.stringify({ method, params }) });
      const j = await r.json();
      if (!r.ok) throw Object.assign(new Error(`${method}: ${j.error}`), { status: r.status });
      return j.result;
    };
    const op = d.operatorToken;
    const owner = d.ownerToken;
    const colors = ['#ff7a45', '#9254de', '#36cfc9', '#52c41a', '#fadb14', '#eb2f96', '#1890ff', '#fa8c16'];

    const mission = await call(op, 'createMission', { title: `Prova Deskcrew ${N} cursores`, goal: 'Cada sessão clica só no botão da sua janela descartável', floor: 'Laboratório Deskcrew', limits: { maxParallelSessions: N } });
    const agents = [];
    for (let i = 1; i <= N; i++) {
      agents.push(await call(op, 'createAgent', { name: `Cursor-${i}`, role: 'Operador de desktop', provider, color: colors[(i - 1) % colors.length], tools: ['desk.request', 'jlcon.read'], floor: 'Laboratório Deskcrew', avatar: `C${i}` }));
    }
    // 3) grants: requested by the operator, approved by the owner — each only for its own window
    for (let i = 1; i <= N; i++) {
      const g = await call(op, 'requestDesk', { missionId: mission.id, agentId: agents[i - 1].id, windows: [`JLCON Prova ${i}`], reason: 'prova de cursores' });
      await call(owner, 'decideDesk', { id: g.id, decision: 'granted' });
    }
    // 4) tasks: each session clicks its own window; agent 1 also tries window 2 (must be refused)
    for (let i = 1; i <= N; i++) {
      const script = [{ message: `Abrindo janela JLCON Prova ${i}` }, { desk: { window: `JLCON Prova ${i}`, target: `Agente ${i} clicar` } }, { message: `Cliquei no botão da janela ${i}` }];
      await call(op, 'assignTask', { missionId: mission.id, agentId: agents[i - 1].id, title: `Clicar em "Agente ${i} clicar"`, prompt: `Use desktop_click na janela "JLCON Prova ${i}" no botão "Agente ${i} clicar".`, script });
    }
    const t0 = new Date().toISOString();
    // Test the real Cursor-1 session while it runs. An expired token must not count as a window denial.
    let negativeCheck;
    const unsubscribe = d.svc.store.onEvent((e) => {
      if (e.kind !== 'session' || e.action !== 'started' || e.missionId !== mission.id || e.agentId !== agents[0].id) return;
      negativeCheck = (async () => {
        const token = fs.readFileSync(path.join(home, 'workspaces', mission.id, 'sessions', e.sessionId, 'token'), 'utf8').trim();
        await call(token, 'deskAct', { window: 'JLCON Prova 2', action: 'click', target: 'Agente 2 clicar' });
        return null;
      })().catch((err) => err.status === 403 && /no desktop grant for window/.test(err.message) ? err.message : null);
    });
    await call(op, 'startMission', { id: mission.id });
    for (let t = 0; t < 300; t++) {
      const [m] = await call(op, 'progress', { missionId: mission.id });
      if (['done', 'failed'].includes(m.mission.status)) break;
      await sleep(200);
    }
    unsubscribe();
    const refused = (await negativeCheck) ?? null;
    await sleep(800);

    // 5) collect evidence
    const events = await call(op, 'events', { missionId: mission.id, limit: 1000 });
    const deskEvents = events.filter((e) => e.kind === 'desk' || e.kind === 'permission' || (e.kind === 'session' && e.action !== 'process'));
    const windowsState = Array.from({ length: N }, (_, i) => JSON.parse(fs.readFileSync(path.join(outDir, `window-${i + 1}.json`), 'utf8').replace(/^﻿/, '')));
    const logFile = path.join(os.homedir(), '.deskcrew', 'log.txt');
    const deskcrewLog = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => /\bCursor-\d+\b/.test(l) &&l.slice(0, 20) >= t0.slice(0, 19).replace('T', ' ')) : [];
    const sessions = d.svc.state.sessions.filter((s) => s.missionId === mission.id).map((s) => ({ id: s.id, taskId: s.taskId, agentId: s.agentId, agent: agents.find((a) => a.id === s.agentId)?.name, provider: s.provider, providerSessionId: s.providerSessionId, simulated: s.simulated, pid: s.pid, startedAt: s.startedAt, endedAt: s.endedAt }));
    const tasks = d.svc.state.tasks.filter((t) => t.missionId === mission.id).map((t) => ({ id: t.id, sessionId: t.sessionId, title: t.title, agent: agents.find((a) => a.id === t.agentId)?.name, status: t.status, error: t.error }));
    const clickEvents = events.filter((e) => e.kind === 'desk' && e.action === 'click');
    const perWindow = windowsState.map((w, i) => ({ ...w, expectedAgent: `Cursor-${i + 1}`, clickedByEvent: clickEvents.filter((e) => e.data.window === w.window).map((e) => agents.find((a) => a.id === e.agentId).name) }));
    const overlap = (() => {
      const iv = clickEvents.map((e) => [Date.parse(e.data.startedAt), Date.parse(e.data.endedAt)]);
      let max = 0;
      for (const [s] of iv) max = Math.max(max, iv.filter(([a, b]) => a <= s && s < b).length);
      return max;
    })();
    const report = { ranAt: t0, platform: `${os.platform()} ${os.release()}`, provider, agents: N, refusedCrossWindow: refused, maxOverlappingClicks: overlap, sessions, tasks, windows: perWindow, deskcrewLog, events: deskEvents };
    const pass = report.pass = verifyDeskProof(report);
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));

    const md = [
      `# Prova Deskcrew — ${N} cursores (${t0})`,
      '',
      `Plataforma: ${report.platform}. Provedor das sessões: **${provider}**${provider === 'simulated' ? ' (processos reais executando roteiro fixo — NÃO é IA)' : ''}.`,
      `Resultado: **${pass ? 'PASSOU' : 'FALHOU'}**. Cliques sobrepostos no tempo (máx.): ${overlap}.`,
      '',
      '| Janela | Esperado | Cliques na janela (estado final) | Quem clicou (eventos JL CON) |',
      '|---|---|---|---|',
      ...perWindow.map((w) => `| ${w.window} | ${w.expectedAgent} | ${w.clicks} (${w.at ?? '—'}) | ${w.clickedByEvent.join(', ') || '—'} |`),
      '',
      `Tentativa de Cursor-1 na janela 2: ${refused ? `recusada — "${refused}"` : '**NÃO foi recusada**'}`,
      '',
      '## Sessões (processos distintos)',
      ...sessions.map((s) => `- ${s.agent}: pid ${s.pid}, ${s.startedAt} → ${s.endedAt}`),
      '',
      '## Log do Deskcrew (linhas destes agentes)',
      '```',
      ...deskcrewLog,
      '```',
    ].join('\n');
    fs.writeFileSync(path.join(outDir, 'REPORT.md'), md);
    console.log(md);

    process.exitCode = pass ? 0 : 1;
  } finally {
    for (const w of wins) w.kill();
    await d?.close();
    try {
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    } catch {}
  }
}
