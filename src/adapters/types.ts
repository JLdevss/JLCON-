import type { AgentProfile, AgentTool, JlEvent, ProviderId, Task } from '../core/types.js';

/** JL CON MCP tools a session may call, derived only from the agent's own tools. The daemon checks every call again. */
export function jlconMcpToolNames(tools: AgentTool[]): string[] {
  return [
    ...(tools.includes('jlcon.read') ? ['whoami', 'get_progress', 'get_metrics', 'get_events', 'read_delivery'] : []),
    ...(tools.includes('jlcon.delegate') ? ['assign_task'] : []),
    ...(tools.includes('jlcon.spawn') ? ['create_agent', 'edit_agent', 'list_agents', 'get_agent'] : []),
    ...(tools.includes('desk.request') ? ['request_desktop_access', 'desktop_click'] : []),
  ];
}

export type AdapterEvent = Pick<JlEvent, 'kind' | 'action' | 'data'> & { measured?: boolean };

export interface RunContext {
  task: Task;
  agent: AgentProfile;
  workdir: string;
  prompt: string;
  /** Reads one named secret from the OS vault, only for this session's provider (undefined when absent). */
  secret?: (name: string) => Promise<string | undefined>;
  /** MCP server that exposes JL CON to this session with a token scoped to (agent, mission). */
  jlconMcp?: { command: string; args: string[]; env: Record<string, string> };
  onEvent: (e: AdapterEvent) => void;
  signal: AbortSignal;
}

export interface RunOutcome {
  exitCode: number | null;
  summary: string;
  providerSessionId?: string;
  usage?: Record<string, number>;
  error?: string;
  pid?: number;
}

export type IntegrationState = 'installed' | 'authenticated' | 'compatible' | 'unavailable' | 'error';

export interface IntegrationStatus {
  provider: ProviderId | 'deskcrew' | 'git';
  label: string;
  kind: 'cli' | 'api' | 'desktop' | 'test' | 'system';
  state: IntegrationState;
  installed: boolean;
  authenticated: boolean | 'unknown';
  compatible: boolean | 'unknown';
  version?: string;
  path?: string;
  detail: string;
  adapterImplemented: boolean;
}

export interface Adapter {
  id: ProviderId;
  simulated: boolean;
  run(ctx: RunContext): Promise<RunOutcome>;
}
