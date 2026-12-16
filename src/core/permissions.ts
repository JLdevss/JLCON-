import crypto from 'node:crypto';
import type { Principal } from './types.js';

/**
 * One permission layer shared by UI, CLI and MCP.
 *
 * owner    — the desktop UI (token held in memory by Electron main). Only role that can
 *            approve desktop-control grants or touch the secret vault.
 * operator — `jlcon` CLI and MCP clients (Codex, Claude Code, …) acting for the user.
 *            Can manage agents/missions/tasks and *request* desktop access, never approve it.
 * agent    — a running agent session scoped to its mission, agent, task and session.
 *            Can read its mission and open subtasks within the configured limits. With the jlcon.spawn tool it
 *            can create and edit its OWN sub-agents (same provider, tools ⊆ its own). Never itself, never more.
 */
export type Action =
  | 'read'
  | 'agent.create'
  | 'agent.edit'
  | 'agent.edit.tools' // change provider/tools — permission-bearing fields
  | 'mission.create'
  | 'mission.control'
  | 'task.assign'
  | 'task.delegate'
  | 'agent.spawn' // a live agent session creating/editing its own sub-agents (bounded by its own tools)
  | 'desk.request'
  | 'desk.decide'
  | 'desk.act'
  | 'secrets'
  | 'settings'; // owner-only global switches ("Aceitar tudo")

const MATRIX: Record<Principal['role'], Set<Action>> = {
  owner: new Set<Action>(['read', 'agent.create', 'agent.edit', 'agent.edit.tools', 'mission.create', 'mission.control', 'task.assign', 'task.delegate', 'desk.request', 'desk.decide', 'secrets', 'settings']),
  operator: new Set<Action>(['read', 'agent.create', 'agent.edit', 'agent.edit.tools', 'mission.create', 'mission.control', 'task.assign', 'task.delegate', 'desk.request']),
  agent: new Set<Action>(['read', 'task.delegate', 'agent.spawn', 'desk.request', 'desk.act']),
};

export class PermissionError extends Error {
  status = 403;
}

export function can(p: Principal, action: Action): boolean {
  return MATRIX[p.role].has(action);
}

export function assertCan(p: Principal, action: Action, ctx: { missionId?: string; agentId?: string } = {}): void {
  if (!can(p, action)) throw new PermissionError(`${p.role} "${p.name}" may not ${action}`);
  if (p.role === 'agent') {
    if (!p.missionId || !p.agentId) throw new PermissionError('agent token is missing its mission or identity');
    if (ctx.missionId !== undefined && ctx.missionId !== p.missionId) throw new PermissionError('agent token is scoped to another mission');
    if (action === 'desk.act' && ctx.agentId && ctx.agentId !== p.agentId) throw new PermissionError('agent may only act as itself');
  }
}

/** Token registry. Tokens are random, kept in memory and never logged (store.redact strips jlc_ tokens). */
export class TokenRegistry {
  private tokens = new Map<string, Principal>();

  issue(p: Principal): string {
    const t = 'jlc_' + crypto.randomBytes(24).toString('hex');
    this.tokens.set(t, p);
    return t;
  }

  resolve(token: string | undefined): Principal | undefined {
    if (!token) return undefined;
    return this.tokens.get(token);
  }

  /** The request body might arrive after this in-memory principal was revoked. */
  isCurrent(principal: Principal): boolean {
    for (const current of this.tokens.values()) if (current === principal) return true;
    return false;
  }

  revokeWhere(pred: (p: Principal) => boolean): number {
    let n = 0;
    for (const [t, p] of this.tokens) if (pred(p)) (this.tokens.delete(t), n++);
    return n;
  }
}
