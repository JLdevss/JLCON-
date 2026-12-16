import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Importing the verifier never launches the Windows proof harness.
const { verifyDeskProof } = await import(pathToFileURL(path.resolve('scripts/desk-proof.mjs')).href);
const at = (second: number) => new Date(second * 1000).toISOString();
function fixture() {
  const sessions = [1, 2, 3, 4].map((i) => ({
    id: 's' + i, taskId: 't' + i, agentId: 'a' + i, agent: 'Cursor-' + i, pid: i, provider: 'simulated',
    simulated: true, startedAt: at(1), endedAt: at(10),
  }));
  const tasks = sessions.map((s) => ({ id: s.taskId, sessionId: s.id, agent: s.agent, status: 'done' }));
  const windows = sessions.map((s) => ({ window: 'JLCON Prova ' + s.pid, button: 'Agente ' + s.pid + ' clicar', clicks: 1, at: at(3) }));
  const events = sessions.map((s, i) => ({
    kind: 'desk', action: 'click', measured: true, sessionId: s.id, taskId: s.taskId, agentId: s.agentId,
    data: { handle: 'w' + s.pid, cursor: s.agent, window: windows[i].window, target: windows[i].button, startedAt: at(2), endedAt: at(5) },
  }));
  events.push({ ...events[0], action: 'refused', data: { ...events[0].data, window: windows[1].window } });
  return { agents: 4, provider: 'simulated', refusedCrossWindow: 'denied', sessions, tasks, windows, events };
}

describe('Deskcrew evidence verifier, synthetic fixtures only', () => {
  it('requires overlapping calls with unique sessions, processes, controls and matching state', () => {
    expect(verifyDeskProof(fixture())).toBe(true);
    const changes: ((r: ReturnType<typeof fixture>) => void)[] = [
      (r) => { r.sessions[0].pid = 2; },
      (r) => { r.sessions[0].id = 's2'; },
      (r) => { r.tasks[1].status = 'failed'; },
      (r) => { r.events[0].data.handle = 'w2'; },
      (r) => { r.events[0].taskId = 't2'; },
      (r) => { r.events[0].data.target = 'Other'; },
      (r) => { r.events[0].data.startedAt = at(5); r.events[0].data.endedAt = at(8); r.windows[0].at = at(6); },
      (r) => { r.events.pop(); },
      (r) => { r.windows[1].clicks = 2; },
      (r) => { r.windows[1].at = at(12); },
      (r) => { r.provider = 'codex-cli'; },
    ];
    for (const change of changes) {
      const report = fixture();
      change(report);
      expect(verifyDeskProof(report), String(change)).toBe(false);
    }
  });
});
