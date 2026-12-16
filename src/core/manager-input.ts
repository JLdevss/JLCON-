/** Keep requests for existing work local. A new mission gets a fresh repository and
 * cannot answer questions about a previous export, even if its title is repeated. */
export function localRequest(text: string): 'delivery' | 'ack' | undefined {
  const s = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .trim().replace(/\s+/g, ' ').replace(/[.!?…]+$/, '').trim();
  if (/^(?:ok(?:ay)?|sim|nao|certo|beleza|obrigad[oa]|valeu|entendi|blz|ta bom|confirmo|aprovado|👍)$/.test(s)) return 'ack';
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
