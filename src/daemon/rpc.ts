import type { Service } from '../core/service.js';
import type { Manager } from '../core/manager.js';
import type { Principal } from '../core/types.js';
import { assertCan } from '../core/permissions.js';
import { detectIntegrations } from '../adapters/detect.js';
import { createSampleMission } from '../core/sample.js';

/**
 * The single action surface. HTTP, the `jlcon` CLI and the MCP server all call these
 * methods, so every client goes through the same permission checks.
 */
type Params = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function makeRpc(svc: Service, mgr?: Manager) {
  const needMgr = () => {
    if (!mgr) throw new Error('Gerente Geral não está ativo');
    return mgr;
  };
  const methods: Record<string, (p: Principal, a: Params) => unknown> = {
    // Gerente Geral: one chat in, plan + assignments + proposals + report out
    managerSend: (p, a) => needMgr().handle(p, { text: a.text, executor: a.executor, planner: a.planner, maxParallel: a.maxParallel, autoStart: a.autoStart }),
    managerChat: (p, a) => needMgr().chat(p, a.missionId),
    proposals: (p, a) => needMgr().proposals(p, a.missionId),
    decideProposal: (p, a) => needMgr().decide(p, a.id, a.decision),
    getReport: (p, a) => needMgr().getReport(p, a.missionId),
    whoami: (p) => ({ role: p.role, name: p.name, agentId: p.agentId, missionId: p.missionId }),
    integrations: (p) => (assertCan(p, 'read'), detectIntegrations()),
    listTeams: (p) => svc.listTeams(p),
    listAgents: (p, a) => svc.listAgents(p, a.floor),
    getAgent: (p, a) => (assertCan(p, 'read'), svc.agent(a.id)),
    createAgent: (p, a) => svc.createAgent(p, a as never),
    updateAgent: (p, a) => svc.updateAgent(p, a.id, a.patch ?? {}),
    agentHistory: (p, a) => {
      assertCan(p, 'read');
      const ag = svc.agent(a.id);
      return svc.state.tasks.filter((t) => t.agentId === ag.id).map((t) => ({ id: t.id, missionId: t.missionId, title: t.title, status: t.status, startedAt: t.startedAt, endedAt: t.endedAt, result: t.result && { summary: t.result.summary, files: t.result.files.length, linesAdded: t.result.linesAdded, linesRemoved: t.result.linesRemoved, tests: t.result.tests?.passed } }));
    },
    createMission: (p, a) => svc.createMission(p, a as never),
    createSampleMission: (p, a) => createSampleMission(svc, p, a.provider ?? 'simulated', { maxParallel: a.maxParallel }),
    listMissions: (p) => (assertCan(p, 'read'), p.role === 'agent' ? svc.state.missions.filter((m) => m.id === p.missionId) : svc.state.missions),
    startMission: (p, a) => svc.startMission(p, a.id),
    pauseMission: (p, a) => svc.pauseMission(p, a.id),
    cancelMission: (p, a) => svc.cancelMission(p, a.id),
    updateLimits: (p, a) => svc.updateLimits(p, a.id, a.limits ?? {}),
    assignTask: (p, a) => svc.assignTask(p, { ...a, missionId: a.missionId ?? p.missionId } as never),
    reassignTask: (p, a) => svc.reassignTask(p, a.id, a.agentId),
    cancelTask: (p, a) => svc.cancelTask(p, a.id),
    progress: (p, a) => svc.progress(p, a.missionId ?? (p.role === 'agent' ? p.missionId : undefined)),
    metrics: (p, a) => svc.metrics(p, a.missionId),
    events: (p, a) => (assertCan(p, 'read', { missionId: a.missionId }), svc.store.events({ missionId: a.missionId ?? (p.role === 'agent' ? p.missionId : undefined), agentId: a.agentId, taskId: a.taskId, since: a.since, limit: a.limit })),
    taskDiff: (p, a) => svc.taskDiff(p, a.id),
    readDelivery: async (p, a) => {
      const t = svc.task(a.id);
      assertCan(p, 'read', { missionId: t.missionId });
      return { task: t, diff: await svc.taskDiff(p, a.id) };
    },
    conflicts: (p, a) => svc.conflicts(p, a.missionId),
    applyTask: (p, a) => svc.applyTask(p, a.id),
    requestDesk: (p, a) => svc.requestDesk(p, { ...a, missionId: a.missionId ?? p.missionId, agentId: a.agentId ?? p.agentId } as never),
    decideDesk: (p, a) => svc.decideDesk(p, a.id, a.decision),
    deskAct: (p, a) => svc.deskAct(p, a as never),
    setGlobalLimit: (p, a) => {
      assertCan(p, 'mission.control');
      svc.state.settings.maxGlobalSessions = Math.max(1, Number(a.maxGlobalSessions));
      svc.store.save();
      return svc.state.settings;
    },
  };
  return {
    methods: Object.keys(methods),
    async call(p: Principal, method: string, params: Params = {}) {
      const fn = methods[method];
      if (!fn) throw Object.assign(new Error(`unknown method ${method}`), { status: 404 });
      return await fn(p, params);
    },
  };
}
