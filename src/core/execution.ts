import type { ProviderId } from './types.js';

export const efforts = {
  minimal: 'Extra baixo', low: 'Baixo', medium: 'Médio', high: 'Alto',
  xhigh: 'Muito alto', max: 'Máximo', ultra: 'Ultra alto',
};
export type Effort = keyof typeof efforts;
export interface Execution {
  model?: string;
  effort?: Effort;
  speed?: 'normal' | 'fast';
}
export interface ModelChoice {
  id: string;
  levels: Effort[];
  fast: boolean;
}

export function executionOptions(provider: ProviderId, input: Execution = {}): Execution {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Configuração de IA inválida.');
  const { model, effort, speed } = input;
  const codex = provider === 'codex-cli', claude = provider === 'claude-code';
  if (model !== undefined && (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_./:+@-]{0,127}$/.test(model)))
    throw new Error('Identificador de modelo inválido.');
  if (effort !== undefined && (!Object.hasOwn(efforts, effort) || typeof effort !== 'string' ||
    (!codex && !(claude && ['low','medium','high','xhigh','max'].includes(effort)))))
    throw new Error('Esse nível de esforço não está disponível para a CLI escolhida.');
  if (speed !== undefined && (!['fast','normal'].includes(speed) || (!codex && !claude)))
    throw new Error('Essa velocidade não está disponível para a CLI escolhida.');
  if (model && !codex && !claude && provider !== 'gemini-cli') throw new Error('Configure o modelo nas integrações deste provedor.');
  return { ...(model && {model}), ...(speed && {speed}), ...(effort && {effort}) };
}

export function cliTuning(provider: 'codex-cli' | 'claude-code', options: Execution): string[] {
  const {effort, speed} = executionOptions(provider, {effort: options.effort, speed: options.speed});
  const args: string[] = [];
  if (provider === 'codex-cli') {
    if (effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort));
    if (speed === 'fast') args.push('-c', 'service_tier="fast"');
  } else {
    if (effort) args.push('--effort', effort);
    if (speed) args.push('--settings', JSON.stringify({fastMode: speed === 'fast'}));
  }
  return args;
}
