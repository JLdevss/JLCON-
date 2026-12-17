// JL CON local MCP server (stdio). Any MCP client (Claude Code, Codex, Gemini, Hermes…) can operate
// the app through it. It is a thin proxy: every call goes to the daemon RPC, which enforces permissions.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { call, resolveConn } from '../client/client.js';

declare const JLCON_BUILD_VERSION: string;
const server = new McpServer({ name: 'jlcon', version: JLCON_BUILD_VERSION });

const ok = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: String((e as Error).message ?? e) }] });

function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S, method: string, map?: (a: z.infer<z.ZodObject<S>>) => Record<string, unknown>) {
  server.registerTool(name, { description, inputSchema: shape }, (async (args: z.infer<z.ZodObject<S>>) => {
    try {
      // A running stdio client can outlive several daemon ports and token rotations.
      const conn = resolveConn(process.env.JLCON_CLIENT || 'mcp');
      return ok(await call(conn, method, map ? map(args) : (args as Record<string, unknown>)));
    } catch (e) {
      return fail(e);
    }
  }) as never);
}

const REAL = ['codex-cli', 'claude-code', 'hermes', 'gemini-cli', 'grok-build', 'api-openai', 'api-anthropic', 'api-gemini', 'api-deepseek', 'api-xai'] as const;
// The scripted test provider is offered only in test runs (JLCON_ALLOW_SIMULATED=1), never to a normal AI client.
const TEST = process.env.JLCON_ALLOW_SIMULATED === '1';
const providers = TEST ? z.enum([...REAL, 'simulated']) : z.enum(REAL);
const tools = z.array(z.enum(['fs.write', 'shell', 'jlcon.delegate', 'jlcon.read', 'desk.request', 'pc.full', 'desk.full']));

tool(
  'send_to_manager',
  'Envia uma missão em linguagem natural ao Gerente Geral. Ele planeja tarefas com dependências, atribui cada uma ao agente certo e inicia. executor: quem executa (codex-cli, claude-code, gemini-cli, mixed, hermes, grok-build ou APIs de texto); sem executor, usa a primeira IA pronta neste computador.',
  { text: z.string(), executor: z.union([providers,z.literal('mixed')]).optional(), planner: (TEST ? z.enum(['auto', 'codex-cli', 'claude-code', 'gemini-cli', 'simulated']) : z.enum(['auto', 'codex-cli', 'claude-code', 'gemini-cli'])).optional() },
  'managerSend',
);
tool('manager_chat', 'Lê o chat com o Gerente Geral (planos, alertas de agente travado, relatórios).', { missionId: z.string().optional() }, 'managerChat');
tool('list_proposals', 'Propostas de reatribuição do Gerente Geral.', { missionId: z.string().optional() }, 'proposals');
tool('decide_proposal', 'Aceita ou recusa uma proposta de reatribuição (nunca amplia permissões).', { id: z.string(), decision: z.enum(['accepted', 'rejected']) }, 'decideProposal');
tool('get_report', 'Relatório final da missão: entregas verificadas e decisões pendentes.', { missionId: z.string() }, 'getReport');
tool('whoami', 'Mostra qual identidade/papel esta conexão tem na JL CON.', {}, 'whoami');
tool('list_teams', 'Lista equipes (andares) com seus agentes e missões.', {}, 'listTeams');
tool('list_agents', 'Lista subagentes (personagens) com cargo, provedor, ferramentas e cor.', { floor: z.string().optional() }, 'listAgents');
tool('get_agent', 'Lê um subagente por id ou nome.', { id: z.string() }, 'getAgent');
tool('agent_history', 'Histórico real de tarefas de um subagente.', { id: z.string() }, 'agentHistory');
tool(
  'create_agent',
  'Cria um subagente: nome, cargo, descrição, história, avatar, cor (#rrggbb), provedor/modelo e ferramentas permitidas.',
  {
    name: z.string(),
    role: z.string(),
    description: z.string().optional(),
    story: z.string().optional(),
    avatar: z.string().max(4).optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    provider: providers.optional(),
    model: z.string().optional(),
    tools: tools.optional(),
    floor: z.string().optional(),
  },
  'createAgent',
);
tool(
  'edit_agent',
  'Edita um subagente. Mudar provedor/modelo/ferramentas exige papel de operador; agentes não podem ampliar as próprias permissões.',
  {
    id: z.string(),
    name: z.string().optional(),
    role: z.string().optional(),
    description: z.string().optional(),
    story: z.string().optional(),
    avatar: z.string().max(4).optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    provider: providers.optional(),
    model: z.string().optional(),
    tools: tools.optional(),
    floor: z.string().optional(),
  },
  'updateAgent',
  ({ id, ...patch }) => ({ id, patch: Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) }),
);
tool('list_missions', 'Lista missões.', {}, 'listMissions');
tool(
  'create_mission',
  'Cria uma missão num repositório Git descartável (nunca no projeto original).',
  { title: z.string(), goal: z.string(), floor: z.string().optional(), maxParallelSessions: z.number().int().min(1).optional() },
  'createMission',
  (a) => ({ title: a.title, goal: a.goal, floor: a.floor, limits: a.maxParallelSessions ? { maxParallelSessions: a.maxParallelSessions } : undefined }),
);
tool(
  'assign_task',
  'Distribui uma tarefa a um subagente (com dependências opcionais). Acima do limite de sessões, entra na fila.',
  { missionId: z.string().optional(), agentId: z.string(), title: z.string(), prompt: z.string(), dependsOn: z.array(z.string()).optional() },
  'assignTask',
);
tool('start_mission', 'Inicia (ou retoma) uma missão.', { id: z.string() }, 'startMission');
tool('pause_mission', 'Pausa uma missão: para as sessões e segura a fila.', { id: z.string() }, 'pauseMission');
tool('cancel_mission', 'Cancela uma missão: encerra sessões e revoga controles de desktop.', { id: z.string() }, 'cancelMission');
tool('get_progress', 'Progresso de missões: tarefas por status, autorizações.', { missionId: z.string().optional() }, 'progress');
tool('get_metrics', 'Métricas por agente vindas de eventos, Git e testes verificados.', { missionId: z.string().optional() }, 'metrics');
tool('get_events', 'Trilha de eventos normalizados.', { missionId: z.string().optional(), agentId: z.string().optional(), since: z.string().optional(), limit: z.number().optional() }, 'events');
tool('read_delivery', 'Lê a entrega de uma tarefa: resumo, testes e diff.', { id: z.string() }, 'readDelivery');
tool(
  'request_desktop_access',
  'Pede ao usuário autorização para um agente usar o Deskcrew em janelas específicas desta missão. Só o usuário, na interface, pode aprovar.',
  { missionId: z.string().optional(), agentId: z.string().optional(), windows: z.array(z.string()).min(1), reason: z.string() },
  'requestDesk',
);
tool(
  'desktop_act',
  'Controla o desktop com o seu próprio cursor (Deskcrew): abrir apps, ler janelas, clicar, digitar, teclas. Exige a Autonomia total ligada pelo dono e aprovação para a missão (pedida automaticamente na primeira chamada). Exemplos: {"command":"launch","args":["brave","https://youtube.com"]}, {"command":"see","window":"YouTube"}, {"command":"click","window":"YouTube","args":["Pesquisar"]}, {"command":"type","args":["ai engineering"]}, {"command":"key","args":["enter"]}.',
  { command: z.string(), args: z.array(z.string()).max(40).optional(), window: z.string().optional() },
  'deskAct',
  (a) => ({ command: a.command, args: a.args ?? [], window: a.window }),
);
tool('desktop_click', 'Clica num controle (por nome) numa janela autorizada, como o próprio agente. Só funciona com autorização concedida.', { window: z.string(), target: z.string() }, 'deskAct', (a) => ({
  ...a,
  action: 'click',
}));

await server.connect(new StdioServerTransport());
