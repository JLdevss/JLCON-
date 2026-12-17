import { efforts, type Effort, type Execution, type ModelChoice } from '../core/execution.js';
import type { AgentProfile } from '../core/types.js';

type Choice = { agentId?: string; execution?: Execution };
export function mountTuning(agents: () => AgentProfile[], load: () => Promise<ModelChoice[]>) {
  const el = <T extends HTMLElement = HTMLSelectElement>(id: string) => document.getElementById(id) as T;
  const executor = el('ask-executor'), agent = el('tune-agent'), speed = el('tune-speed'), effort = el('tune-effort');
  const button = el<HTMLButtonElement>('tune'), dialog = el<HTMLDialogElement>('tuning');
  const model = el('tune-model'), custom = el<HTMLInputElement>('custom-model');
  const saved = new Map<string, Choice>();
  const current = () => saved.get(executor.value) ?? {};
  let provider = '', catalog: ModelChoice[] = [];
  function render() {
    const { agentId, execution: x } = current();
    const name = agents().find(a => a.id === agentId)?.name;
    button.hidden = !executor.value || executor.value === 'mixed' || !!executor.selectedOptions[0]?.disabled;
    button.textContent = [name || 'Agente', x?.model || 'Modelo padrão', x?.speed === 'fast' ? 'Rápida' : '', x?.effort && efforts[x.effort]].filter(Boolean).join(' · ');
    button.title = button.textContent;
    if (dialog.open && provider !== executor.value) dialog.close();
  }
  function limits() {
    const cli = ['codex-cli','claude-code','gemini-cli'].includes(provider);
    const tunable = cli && provider !== 'gemini-cli';
    el('tune-model-box').hidden = !cli;
    custom.required = cli && model.value === '*';
    el('custom-model-box').hidden = !custom.required;
    el('tune-grid').hidden = !tunable;
    const active = catalog.find(m => m.id === (model.value || agents().find(a => a.id === agent.value)?.model));
    const standard: Effort[] = ['low','medium','high','xhigh','max'];
    const levels = active?.levels ?? (provider === 'claude-code' && model.value === 'haiku' ? [] : standard);
    const prev = effort.value;
    effort.replaceChildren(new Option('Padrão',''), ...levels.map(v => new Option(efforts[v],v)));
    if (levels.includes(prev as Effort)) effort.value = prev;
    effort.disabled = !levels.length;
    speed.disabled = active ? !active.fast : provider === 'claude-code' && ['sonnet','haiku'].includes(model.value);
    if (speed.disabled) speed.value = 'normal';
    el('tune-note').textContent = tunable ? 'A disponibilidade depende da sua conta e do modelo. O modo rápido pode consumir mais cota.' :
      cli ? 'O Gemini CLI controla a velocidade e o esforço automaticamente.' : 'O modelo e a velocidade seguem a configuração do provedor.';
  }
  button.onclick = async () => {
    provider = executor.value;
    const {agentId, execution: x} = current();
    catalog = provider === 'codex-cli' ? await load().catch(() => []) : [];
    if (provider !== executor.value) return;
    const options = agents().filter(a => a.provider === provider);
    agent.replaceChildren(new Option('Equipe automática',''),...options.map(a => new Option(a.name + ' · ' + a.role,a.id)));
    if (options.some(a => a.id === agentId)) agent.value = agentId!;
    el('tune-title').textContent = executor.selectedOptions[0].textContent || 'Agente e modelo';
    const names = provider === 'claude-code' ? ['opus','sonnet','haiku'] : provider === 'gemini-cli' ? ['auto','pro','flash','flash-lite'] : catalog.map(m => m.id);
    model.replaceChildren(new Option('Padrão do agente ou da CLI',''),...names.map(v => new Option(v,v)),new Option('Outro modelo…','*'));
    model.value = !x?.model ? '' : names.includes(x.model) ? x.model : '*';
    custom.value = model.value === '*' ? x!.model! : '';
    speed.value = x?.speed || 'normal';
    limits();
    effort.value = x?.effort || '';
    if (effort.selectedIndex < 0) effort.selectedIndex = 0;
    dialog.showModal();
  };
  agent.onchange = model.onchange = limits;
  el('tune-close').onclick = () => dialog.close();
  el('tune-form').onsubmit = e => {
    e.preventDefault();
    if (provider !== executor.value) return dialog.close();
    const execution: Execution = {};
    if (!el('tune-model-box').hidden && model.value) execution.model = model.value === '*' ? custom.value.trim() : model.value;
    if (!el('tune-grid').hidden) {
      if (effort.value) execution.effort = effort.value as Effort;
      execution.speed = speed.value === 'fast' ? 'fast' : 'normal';
    }
    saved.set(provider, { agentId: agent.value || undefined, execution });
    dialog.close();
    render();
  };
  executor.addEventListener('change', render);
  render();
  return { current, render };
}
