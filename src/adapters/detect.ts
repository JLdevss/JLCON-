import type { IntegrationStatus } from './types.js';
import type { ProviderId } from '../core/types.js';
import { execText } from './process.js';
import { locateClaude, locateCodex, locateDeskcrew, onPath } from './locate.js';

/** Last runtime failure per provider (e.g. "out of credits"), recorded by the orchestrator. */
export const lastRuntimeError = new Map<string, string>();

function finish(s: Omit<IntegrationStatus, 'state'>): IntegrationStatus {
  const err = lastRuntimeError.get(s.provider);
  let state: IntegrationStatus['state'] = 'unavailable';
  if (s.installed) state = 'installed';
  if (s.installed && s.authenticated === true) state = 'authenticated';
  if (state === 'authenticated' && s.compatible === true) state = 'compatible';
  if (s.installed && err) return { ...s, state: 'error', detail: `${s.detail} · último erro: ${err}` };
  return { ...s, state };
}

async function codex(): Promise<IntegrationStatus> {
  const bin = locateCodex();
  const base = { provider: 'codex-cli' as const, label: 'Codex CLI', kind: 'cli' as const, adapterImplemented: true };
  if (!bin) return finish({ ...base, installed: false, authenticated: false, compatible: false, detail: 'codex não encontrado no PATH' });
  const v = await execText(bin.command, [...bin.prefixArgs, '--version']);
  const auth = await execText(bin.command, [...bin.prefixArgs, 'login', 'status']);
  const help = await execText(bin.command, [...bin.prefixArgs, 'exec', '--help']);
  const loggedIn = /logged in/i.test(auth.stdout + auth.stderr);
  const compatible = help.stdout.includes('--json') && help.stdout.includes('--ignore-user-config');
  return finish({ ...base, installed: true, authenticated: loggedIn, compatible, version: v.stdout.trim(), path: bin.path, detail: `${(auth.stdout + auth.stderr).trim().split('\n')[0] || 'sem status'} · créditos/limites só aparecem ao rodar uma sessão` });
}

async function claude(): Promise<IntegrationStatus> {
  const bin = locateClaude();
  const base = { provider: 'claude-code' as const, label: 'Claude Code', kind: 'cli' as const, adapterImplemented: true };
  if (!bin) return finish({ ...base, installed: false, authenticated: false, compatible: false, detail: 'claude não encontrado' });
  const v = await execText(bin.command, [...bin.prefixArgs, '--version']);
  const st = await execText(bin.command, [...bin.prefixArgs, 'auth', 'status']);
  let loggedIn: boolean | 'unknown' = 'unknown';
  try {
    loggedIn = Boolean(JSON.parse(st.stdout).loggedIn);
  } catch {
    /* older versions */
  }
  const help = await execText(bin.command, [...bin.prefixArgs, '--help']);
  const compatible = help.stdout.includes('stream-json') && help.stdout.includes('--mcp-config');
  return finish({ ...base, installed: true, authenticated: loggedIn, compatible, version: v.stdout.trim(), path: bin.path, detail: `via ${bin.via}${loggedIn === false ? ' · CLI não autenticada (rode "claude auth login")' : ''}` });
}

async function simpleCli(provider: ProviderId, label: string, name: string, note: string): Promise<IntegrationStatus> {
  const p = onPath(name);
  const base = { provider, label, kind: 'cli' as const, adapterImplemented: false };
  if (!p) return finish({ ...base, installed: false, authenticated: false, compatible: false, detail: `${name} não encontrado` });
  // npm .cmd shims are not executed (no shell); their version stays unknown until an adapter exists.
  const v = /\.(cmd|bat)$/i.test(p) ? undefined : await execText(p, ['--version']);
  const version = v ? (v.stdout || v.stderr).trim().split('\n')[0] || undefined : undefined;
  return finish({ ...base, installed: true, authenticated: 'unknown', compatible: 'unknown', version, path: p, detail: note });
}

async function deskcrew(): Promise<IntegrationStatus> {
  const bin = locateDeskcrew();
  const base = { provider: 'deskcrew' as const, label: 'Deskcrew (controle de desktop)', kind: 'desktop' as const, adapterImplemented: true };
  if (!bin) return finish({ ...base, installed: false, authenticated: false, compatible: false, detail: 'deskcrew não encontrado (defina JLCON_DESKCREW_PATH ou instale você mesmo)' });
  const v = await execText(bin.command, ['--version']);
  const platformNote =
    process.platform === 'win32' ? 'Windows: testado nesta máquina' : process.platform === 'linux' ? (process.env.WAYLAND_DISPLAY ? 'Wayland: parcial, não testado' : 'X11: não testado') : 'macOS: não testado';
  return finish({ ...base, installed: true, authenticated: true, compatible: v.code === 0, version: v.stdout.trim(), path: bin.path, detail: platformNote });
}

const API_PROVIDERS: [ProviderId, string][] = [
  ['api-openai', 'OpenAI API'],
  ['api-anthropic', 'Anthropic API'],
  ['api-gemini', 'Google Gemini API'],
  ['api-deepseek', 'DeepSeek API'],
  ['api-xai', 'xAI API'],
];

export async function detectIntegrations(): Promise<IntegrationStatus[]> {
  const cli = await Promise.all([
    codex(),
    claude(),
    simpleCli('hermes', 'Hermes Agent', 'hermes', 'adaptador ainda não implementado'),
    simpleCli('gemini-cli', 'Gemini CLI', 'gemini', 'adaptador ainda não implementado'),
    simpleCli('grok-build', 'Grok Build', 'grok', 'adaptador ainda não implementado'),
    deskcrew(),
  ]);
  const api: IntegrationStatus[] = API_PROVIDERS.map(([provider, label]) => ({
    provider,
    label,
    kind: 'api',
    state: 'unavailable',
    installed: false,
    authenticated: false,
    compatible: 'unknown',
    adapterImplemented: false,
    detail: 'conexão por chave de API: próxima etapa (chave fica no cofre do sistema, nunca no chat)',
  }));
  const test: IntegrationStatus = {
    provider: 'simulated',
    label: 'Roteiro de teste (NÃO é IA)',
    kind: 'test',
    state: 'compatible',
    installed: true,
    authenticated: true,
    compatible: true,
    adapterImplemented: true,
    detail: 'processos reais executando um roteiro fixo — para provar o executor sem conta de IA',
  };
  return [...cli, ...api, test];
}
