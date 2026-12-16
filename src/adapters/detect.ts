import type { IntegrationStatus } from './types.js';
import { detectHermes } from './hermes.js';
import { detectGrok } from './grok.js';
import type { ProviderId } from '../core/types.js';
import { execText } from './process.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { locateClaude, locateCodex, locateDeskcrew, locateGemini } from './locate.js';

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
  if (!bin) return finish({ ...base, installed: false, authenticated: false, compatible: false, detail: 'codex não encontrado (procurei no PATH do Windows, npm, pnpm, nvm e Microsoft Store)' });
  const v = await execText(bin.command, [...bin.prefixArgs, '--version']);
  const auth = await execText(bin.command, [...bin.prefixArgs, 'login', 'status']);
  const help = await execText(bin.command, [...bin.prefixArgs, 'exec', '--help']);
  const loggedIn = codexLoggedIn(auth);
  const compatible = help.stdout.includes('--json') && help.stdout.includes('--ignore-user-config');
  return finish({ ...base, installed: true, authenticated: loggedIn, compatible, version: v.stdout.trim(), path: bin.path, detail: `${loggedIn ? 'Login confirmado' : 'Login não confirmado'} · créditos e limites só aparecem ao rodar uma sessão` });
}

export function codexLoggedIn(auth: { code: number; stdout: string; stderr: string }) {
  return auth.code === 0 && /^\s*logged in\b/im.test(auth.stdout + '\n' + auth.stderr);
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

async function deskcrew(): Promise<IntegrationStatus> {
  const bin = locateDeskcrew();
  const base = { provider: 'deskcrew' as const, label: 'Deskcrew (controle de desktop)', kind: 'desktop' as const, adapterImplemented: true };
  if (!bin) return finish({ ...base, installed: false, authenticated: false, compatible: false, detail: 'deskcrew não encontrado: esta instalação não trouxe a cópia incluída e não há deskcrew no PATH (ou defina JLCON_DESKCREW_PATH)' });
  const v = await execText(bin.command, ['--version']);
  const platformNote =
    process.platform === 'win32' ? 'Windows: testado nesta máquina' : process.platform === 'linux' ? (process.env.WAYLAND_DISPLAY ? 'Wayland: parcial, não testado' : 'X11: não testado') : 'macOS: não testado';
  const source = bin.via === 'incluído na JL CON' ? 'cópia incluída na JL CON' : `origem: ${bin.via}`;
  return finish({ ...base, installed: true, authenticated: true, compatible: v.code === 0, version: v.stdout.trim(), path: bin.path, detail: `${platformNote} · ${source} · controle começa negado` });
}

const API_PROVIDERS: [ProviderId, string][] = [
  ['api-openai', 'OpenAI API'],
  ['api-anthropic', 'Anthropic API'],
  ['api-gemini', 'Google Gemini API'],
  ['api-deepseek', 'DeepSeek API'],
  ['api-xai', 'xAI API'],
];

export async function detectIntegrations(opts: { hasSecret?: (name: string) => Promise<boolean> } = {}): Promise<IntegrationStatus[]> {
  const cli = await Promise.all([
    gitTool(),
    codex(),
    claude(),
    detectHermes(),
    gemini(await (opts.hasSecret?.('gemini-api-key') ?? Promise.resolve(false)).catch(() => false)),
    detectGrok(),
    deskcrew(),
  ]);
  const api = await Promise.all(API_PROVIDERS.map(async ([provider, label]): Promise<IntegrationStatus> => {
    const saved = !!(await opts.hasSecret?.(provider + '-key')) && !!(await opts.hasSecret?.(provider + '-model'));
    return { provider, label, kind: 'api', state: saved ? 'installed' : 'unavailable', installed: saved, authenticated: saved ? 'unknown' : false,
      compatible: 'unknown', adapterImplemented: true, detail: saved ? 'Chave e modelo no cofre. Acesso ainda não validado.' : 'Configure a chave e o modelo no aplicativo de desktop.' };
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
  return process.env.JLCON_ALLOW_SIMULATED === '1' ? [...cli, ...api, test] : [...cli, ...api];
}

/** Git is required (one disposable repo per mission, one worktree per session). The installer never installs it. */
async function gitTool(): Promise<IntegrationStatus> {
  const v = await execText('git', ['--version']);
  const ok = v.code === 0 && /git version/.test(v.stdout);
  return {
    provider: 'git', label: 'Git (obrigatório)', kind: 'system', adapterImplemented: true,
    state: ok ? 'compatible' : 'unavailable', installed: ok, authenticated: 'unknown', compatible: ok,
    version: ok ? v.stdout.trim() : undefined,
    detail: ok ? 'usado para a cópia isolada de cada missão e de cada agente' : 'Git não encontrado no PATH — instale em https://git-scm.com e reabra a JL CON (nada é instalado automaticamente)',
  };
}

async function gemini(hasKey: boolean): Promise<IntegrationStatus> {
  const bin = locateGemini();
  const base = { provider: 'gemini-cli' as const, label: 'Gemini CLI', kind: 'cli' as const, adapterImplemented: true };
  if (!bin) return finish({ ...base, installed: false, authenticated: false, compatible: false, detail: 'gemini não encontrado (npm i -g @google/gemini-cli)' });
  const v = await execText(bin.command, [...bin.prefixArgs, '--version']);
  const help = await execText(bin.command, [...bin.prefixArgs, '--help']);
  const compatible = help.stdout.includes('stream-json') && help.stdout.includes('--approval-mode');
  // Login state is read from the user's own Gemini settings file (read-only); a key in the JL CON vault wins.
  let login = '';
  try {
    const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.gemini', 'settings.json'), 'utf8'));
    login = s?.security?.auth?.selectedType ?? s?.selectedAuthType ?? '';
  } catch {
    /* no settings */
  }
  const detail = hasKey
    ? 'chave de API no cofre do sistema · cada sessão usa uma configuração isolada do Gemini'
    : login
      ? 'Login configurado, acesso a verificar. Somente texto. Para editar arquivos, salve a chave do Gemini CLI no cofre.'
      : 'sem login e sem chave: adicione uma chave de API do Google AI Studio no cofre';
  return finish({ ...base, installed: true, textOnly: !hasKey, authenticated: hasKey ? 'unknown' : login ? 'unknown' : false, compatible, version: v.stdout.trim().split('\n')[0], path: bin.path, detail });
}
