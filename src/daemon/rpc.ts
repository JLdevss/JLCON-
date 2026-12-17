import { codexModels } from '../adapters/model-catalog.js';
import type { Service } from '../core/service.js';
import { BadRequest } from '../core/service.js';
import type { Manager } from '../core/manager.js';
import type { Principal } from '../core/types.js';
import { assertCan, PermissionError } from '../core/permissions.js';
import { detectIntegrations } from '../adapters/detect.js';
import { createSampleMission } from '../core/sample.js';
import { integrationMethods } from './integrations-rpc.js';
import { exportMission } from '../git/export.js';

/**
 * The single action surface. HTTP, the `jlcon` CLI and the MCP server all call these
 * methods, so every client goes through the same permission checks.
 */
type Params = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function makeRpc(svc: Service, mgr?: Manager, opts: { mcpEnv?: Record<string, string> } = {}) {
  const needMgr = () => {
    if (!mgr) throw new Error('Gerente Geral não está ativo');
    return mgr;
  };
  const methods: Record<string, (p: Principal, a: Params) => unknown> = {
    // Gerente Geral: one chat in, plan + assignments + proposals + report out
    codexModels: (p) => (assertCan(p, 'settings'), codexModels()),
    managerTalk: (p, a) => needMgr().talk(p, a as never),
    managerSend: (p, a) => needMgr().handle(p, { projectId: a.projectId, text: a.text, execution: a.execution, agentId: a.agentId, executor: a.executor, providers: a.providers, planner: a.planner, maxParallel: a.maxParallel, autoStart: a.autoStart }),
    ...integrationMethods(svc, opts),
    managerChat: (p, a) => {
      const messages = needMgr().chat(p, svc.readScope(p, a.missionId));
      if (a.threadOnly && p.role === 'owner') return messages.filter(m => m.missionId === (a.missionId || undefined));
      return p.role === 'agent' ? messages.filter((m) => m.missionId === p.missionId) : messages;
    },
    proposals: (p, a) => needMgr().proposals(p, svc.readScope(p, a.missionId)),
    decideProposal: (p, a) => needMgr().decide(p, a.id, a.decision),
    getReport: (p, a) => needMgr().getReport(p, svc.readScope(p, a.missionId) ?? a.missionId),
    whoami: (p) => ({ role: p.role, name: p.name, agentId: p.agentId, missionId: p.missionId, taskId: p.taskId, sessionId: p.sessionId }),
    integrations: (p) => (assertCan(p, 'read'), detectIntegrations({ hasSecret: (n) => svc.hasSecret(n) })),
    listTeams: (p) => svc.listTeams(p),
    listAgents: (p, a) => svc.listAgents(p, a.floor),
    getAgent: (p, a) => svc.readAgent(p, a.id),
    createAgent: (p, a) => svc.createAgent(p, a as never),
    updateAgent: (p, a) => svc.updateAgent(p, a.id, a.patch ?? {}),
    agentHistory: (p, a) => {
      const scope = svc.readScope(p, a.missionId);
      const ag = svc.readAgent(p, a.id);
      return svc.state.tasks.filter((t) => t.agentId === ag.id && (!scope || t.missionId === scope)).map((t) => ({ id: t.id, missionId: t.missionId, title: t.title, status: t.status, startedAt: t.startedAt, endedAt: t.endedAt, result: t.result && { summary: t.result.summary, files: t.result.files.length, linesAdded: t.result.linesAdded, linesRemoved: t.result.linesRemoved, tests: t.result.tests?.passed } }));
    },
    createMission: (p, a) => svc.createMission(p, a as never),
    createSampleMission: (p, a) => {
      if (!a.provider || !svc.adapterFor(a.provider)) throw Object.assign(new Error('Informe um provedor com executor nesta JL CON.'), { status: 400 });
      return createSampleMission(svc, p, a.provider, { maxParallel: a.maxParallel });
    },
    listMissions: (p) => {
      const scope = svc.readScope(p);
      return svc.state.missions.filter((m) => !scope || m.id === scope);
    },
    startMission: (p, a) => svc.startMission(p, a.id),
    pauseMission: (p, a) => svc.pauseMission(p, a.id),
    cancelMission: (p, a) => svc.cancelMission(p, a.id),
    // Owner only (the service checks it). Not offered over MCP: an AI never erases the owner's history.
    deleteMissions: (p, a) => {
      const ids = a.all === true ? 'all' : a.ids;
      if (ids === 'all' || Array.isArray(ids)) mgr?.cancelTalk(p,ids);
      return svc.deleteMissions(p,ids);
    },
    updateLimits: (p, a) => svc.updateLimits(p, a.id, a.limits ?? {}),
    assignTask: (p, a) => svc.assignTask(p, { ...a, missionId: a.missionId ?? p.missionId } as never),
    reassignTask: (p, a) => svc.reassignTask(p, a.id, a.agentId),
    cancelTask: (p, a) => svc.cancelTask(p, a.id),
    progress: (p, a) => svc.progress(p, a.missionId ?? (p.role === 'agent' ? p.missionId : undefined)),
    metrics: (p, a) => svc.metrics(p, a.missionId),
    events: (p, a) => svc.store.events({ missionId: svc.readScope(p, a.missionId), agentId: a.agentId, taskId: a.taskId, since: a.since, limit: a.limit }),
    taskDiff: (p, a) => svc.taskDiff(p, a.id),
    readDelivery: async (p, a) => {
      const t = svc.task(a.id);
      assertCan(p, 'read', { missionId: t.missionId });
      return { task: t, diff: await svc.taskDiff(p, a.id) };
    },
    conflicts: (p, a) => svc.conflicts(p, a.missionId),
    exportMission: (p, a) => exportMission(svc, p, a.missionId),
    applyTask: (p, a) => svc.applyTask(p, a.id),
    requestDesk: (p, a) => svc.requestDesk(p, { ...a, missionId: a.missionId ?? p.missionId, agentId: a.agentId ?? p.agentId } as never),
    decideDesk: (p, a) => svc.decideDesk(p, a.id, a.decision),
    deskAct: (p, a) => svc.deskAct(p, a as never),
    getSettings: (p) => {
      assertCan(p, 'read');
      const s = svc.state.settings;
      return {
        maxGlobalSessions: s.maxGlobalSessions,
        setupPending: s.setupPending === true,
        autoApprove: { enabled: s.autoApprove?.enabled === true, by: s.autoApprove?.by, since: s.autoApprove?.since },
        autonomy: { enabled: s.autonomy?.enabled === true, by: s.autonomy?.by, since: s.autonomy?.since },
      };
    },
    finishSetup: (p) => {
      assertCan(p,'settings');
      svc.state.settings.setupPending = false;
      svc.store.save();
      return true;
    },
    setAutoApprove: (p, a) => svc.setAutoApprove(p, a.enabled === true),
    setAutonomy: (p, a) => svc.setAutonomy(p, a.enabled === true),
    setGlobalLimit: (p, a) => {
      assertCan(p, 'mission.control');
      const n = Number(a.maxGlobalSessions);
      if (!Number.isInteger(n) || n < 1 || n > 10_000) throw new BadRequest('maxGlobalSessions must be a whole number >= 1');
      svc.state.settings.maxGlobalSessions = n;
      svc.store.save();
      return svc.state.settings;
    },
  };
  return {
    methods: Object.keys(methods),
    async call(p: Principal, method: string, params: Params = {}) {
      // A session can end between HTTP authentication and the arrival of the request body.
      svc.assertLivePrincipal(p);
      if (p.role === 'agent' && (method === 'integrations' || method === 'mcpStatus')) throw new PermissionError('global integration settings are outside the mission');
      const fn = Object.hasOwn(methods, method) ? methods[method] : undefined;
      if (!fn) throw Object.assign(new Error(`unknown method ${method}`), { status: 404 });
      return await fn(p, params);
    },
  };
}
