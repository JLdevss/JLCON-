import type { DeskGrant, Task } from './types.js';
/** Keep requests for existing work local. A new mission gets a fresh repository and
 * cannot answer questions about a previous export, even if its title is repeated. */
export function localRequest(text: string): 'delivery' | 'diagnosis' | 'ack' | undefined {
  const s = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .trim().replace(/\s+/g, ' ').replace(/[.!?…]+$/, '').trim();
  if (/^(?:ok(?:ay)?|sim|nao|certo|beleza|obrigad[oa]|valeu|entendi|blz|ta bom|confirmo|aprovado|👍)$/.test(s)) return 'ack';
  if (/^(?:(?:me explica|me diga|mas|e|agora) )?(?:(?:por ?que|pq|porque que|por qual motivo) (?:a missao |isso |ele |ela |o agente )?(?:deu (?:um )?erro|falhou|travou|parou|nao funcionou|nao deu certo|ficou bloquead[ao])|(?:travou|falhou|deu erro|parou|nao funcionou)(?: de ?novo| novamente)?(?:[, ]+por ?que|[, ]+pq)?|qual (?:foi |e )?o erro|o que (?:deu errado|aconteceu))(?: de ?novo| novamente| na missao anterior)?$/.test(s)) return 'diagnosis';
  const noun = /\b(?:arquivos?|entregas?|resultados?|downloads?|relatorios?|zip|pdf|site|projeto|codigo)\b/;
  if (!noun.test(s)) return;
  if (/^(?:(?:por favor[, ]+)?(?:cade\b|onde (?:e |que )?(?:esta|estao|ta|tao|fica|ficam|encontro|vejo|baixo|foi salvo|foram salvos)\b|como (?:baixo|baixar|acesso|acessar)\b|qual (?:e )?o caminho\b))/.test(s)) return 'delivery';
  if (/^(?:(?:me )?(?:mostra|mostre|mostrar|ver|baixar|abrir|exibir|quero ver|quero baixar) )?\b(?:o |a |os |as |meus? |minhas? )?(?:arquivos?|entregas?|resultados?|downloads?|relatorios?|zip)(?: (?:e |d[ae] |da |desta |dessa )?(?:os |as |o |a )?(?:arquivos?|entregas?|resultados?|relatorios?|missao|anterior|gerad[oa]s?|finais?|final|zip))*$/.test(s)) return 'delivery';
}


/** Only a standalone provider selection. A sentence that also describes work is a mission. */
export function executorSelection(text: string): string | undefined {
  const s = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
    .replace(/[.!?…]+$/, '').replace(/[,\s]+/g, ' ').replace(/^ok /, '');
  const command = /^(?:use|usa|utilize|selecione|troque para|mude para) (?:apenas |so |somente )?(?:o |a )?(.+?)(?: mesmo| tbm| tambem)?$/.exec(s);
  if (!command) return;
  if (/^(?:equipe mista )?(?:tanto )?(?:o )?(?:codex|claude)(?: quanto | e )(?:o )?(?:claude|codex)$/.test(command[1])) return 'mixed';
  const providers:Record<string,string> = { codex:'codex-cli', 'codex cli':'codex-cli', claude:'claude-code',
    'claude code':'claude-code', gemini:'gemini-cli', 'gemini cli':'gemini-cli', hermes:'hermes', grok:'grok-build',
    deepseek:'api-deepseek', 'equipe mista':'mixed' };
  return Object.hasOwn(providers,command[1]) ? providers[command[1]] : undefined;
}

export function commandRequest(text: string): boolean {
  const s = text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
  return /^(?:(?:por favor|quero que voce)[, ]+)?(?:rode|execute|use|abra|roda|executa)\b.{0,80}\b(?:cmd|prompt de comando|terminal do windows)\b/.test(s);
}

export function desktopRequest(text: string): boolean {
  const m = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
  if (commandRequest(text)) return true;
  // Asked by name: "use o deskcrew…", "com o descrew…".
  if (/\b(use|usa|usando|usar|com|pelo|via)( o)? (desk ?c?rew|descrew|deskru|deskcru|deskrew|deskre[wvu])\b/.test(m)) return true;
  // Anything that sounds like building or changing software goes to the normal (coding) plan.
  if (/\b(bug|erro|corrij\w*|corrig\w*|consert\w*|botao|teste\w*|layout|codigo|funcao|componente|implement\w*|adicion\w*|refator\w*|performance|otimiz\w*|modal|css|html|api|endpoint|commit|deploy|build|crie|criar|cria|desenvolv\w*|program\w*|construa|escreva|integr\w*|aplicativo|site|sistema|script|extensao|deskcrew|descrew)\b/.test(m)) return false;
  // Otherwise only an order to do something on this PC: it starts with the action ("abra o Brave…", "quero que você abra…").
  const s = m.replace(/^((por favor|pf|ei|oi|gerente|kai)[,!]?\s+|(quero|preciso) que (voce )?|(voce )?(pode|poderia|consegue)\s+)*/, '');
  if (!/^(abr[ae]|abrir|clique|clica|clicar|digite|digita|feche|fecha|fechar|toque|toca|tocar|coloque|coloca|acesse|acessa|entre|entra|controle|controla|reproduza|reproduzir|bote|bota|ponha)\b/.test(s)) return false;
  return /\b(brave|chrome|edge|firefox|navegador|aba na web|aba no navegador|youtube|spotify|discord|whatsapp|bloco de notas|notepad|calculadora|explorador|janela|desktop|computador|pc)\b/.test(s);
}

// Read only the selected mission. No model call, new repository or cross-mission prompt.
export function explainMission(tasks: Task[], grants: DeskGrant[]): string {
  const waiting = grants.find(g => g.status === 'pending');
  if (waiting) return 'Aguardando sua autorização. Feche o relatório e escolha Autorizar nesta missão ou Negar no painel.';
  const failure = tasks.find(t => t.status === 'failed');
  if (failure) {
    const detail = failure.result?.summary || '';
    if (/desk(?:c?rew|ru)/i.test(detail) && /aprova|autoriz|permiss|pendente/i.test(detail))
      return 'O Deskcrew não conseguiu controlar a janela. ' + (failure.role !== 'desktop' ?
        'O pedido foi classificado como criação de arquivos. Reenvie o pedido com uma CLI compatível e confirme o controle do PC na JL CON.' :
        'Verifique a autorização da missão e se a janela aceita o controle pelo usuário atual do Windows.');
    return failure.title + ' — ' + (failure.error || detail.slice(0,350) || 'O agente encerrou sem informar o motivo.') +
      (tasks.some(t => t.status === 'blocked' && t.dependsOn.includes(failure.id)) ? ' A etapa seguinte depende dessa tarefa.' : '');
  }
  return tasks.find(t => t.status === 'blocked' && t.error)?.error ||
    (tasks.some(t => t.status === 'running') ? 'A execução ainda está em andamento.' : 'Nenhuma falha registrada nas tarefas desta missão.');
}
