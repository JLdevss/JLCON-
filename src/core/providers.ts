import type { ProviderId } from './types.js';

export const APIS = [
  ['api-openai', 'OpenAI'],
  ['api-anthropic', 'Anthropic'],
  ['api-gemini', 'Google Gemini'],
  ['api-deepseek', 'DeepSeek'],
  ['api-xai', 'xAI'],
] as const;
export const TEXT_PROVIDERS = new Set<string>(['hermes','grok-build',...APIS.map(([id])=>id)]);
export const providerNames: Partial<Record<ProviderId, string>> = {
  'codex-cli': 'Codex CLI', 'claude-code': 'Claude Code', 'gemini-cli': 'Gemini CLI',
  hermes: 'Hermes Agent', 'grok-build': 'Grok Build',
  ...Object.fromEntries(APIS.map(([id,name])=>[id,name+' API'])), simulated: 'Simulação local',
};
export const vaultKeys = ['gemini-api-key', ...APIS.flatMap(([id])=>[id+'-key',id+'-model'])];

