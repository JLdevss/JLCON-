import type { Service } from './service.js';
import type { AgentProfile, Principal, ProviderId, ScriptStep } from './types.js';

/** The example mission: a local contact form built by a team of (at least) four agents. */

export const SAMPLE_SEED: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'formulario-local', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
  'SPEC.md': `# Formulário de contato local

Campos: nome (obrigatório, 2–80 caracteres), email (obrigatório, formato válido),
mensagem (obrigatória, 10–1000 caracteres), aceite (checkbox obrigatório).

- \`src/form.js\` exporta \`validateContact(data)\` → objeto \`{ campo: "mensagem de erro" }\` (vazio quando válido).
- \`index.html\` mostra o formulário, valida no envio e exibe os erros ao lado de cada campo.
- Nada é enviado para a rede: ao enviar com sucesso, mostra "Mensagem pronta (não enviada)".
- Testes em \`test/\` com \`node --test\`, sem dependências externas.
`,
  'src/form.js': `// TODO: implementar conforme SPEC.md\nexport function validateContact(data) {\n  throw new Error('não implementado');\n}\n`,
  'README.md': '# formulário-local\n\nProjeto descartável criado pela JL CON para a missão de exemplo.\n',
};

const FORM_JS = `const EMAIL = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$/;

/** Valida o formulário de contato. Retorna { campo: mensagem } — vazio quando tudo está certo. */
export function validateContact(data = {}) {
  const errors = {};
  const nome = String(data.nome ?? '').trim();
  const email = String(data.email ?? '').trim();
  const mensagem = String(data.mensagem ?? '').trim();
  if (nome.length < 2 || nome.length > 80) errors.nome = 'Informe um nome entre 2 e 80 caracteres.';
  if (!EMAIL.test(email)) errors.email = 'Informe um email válido.';
  if (mensagem.length < 10 || mensagem.length > 1000) errors.mensagem = 'A mensagem deve ter entre 10 e 1000 caracteres.';
  if (data.aceite !== true) errors.aceite = 'É preciso aceitar os termos.';
  return errors;
}
`;

const INDEX_HTML = `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>Contato</title>
<style>body{font:16px system-ui;max-width:34rem;margin:3rem auto}label{display:block;margin-top:1rem}.err{color:#b00020;font-size:.9rem}</style></head>
<body>
<h1>Contato</h1>
<form id="f" novalidate>
  <label>Nome <input name="nome"></label><div class="err" data-for="nome"></div>
  <label>Email <input name="email" type="email"></label><div class="err" data-for="email"></div>
  <label>Mensagem <textarea name="mensagem" rows="5"></textarea></label><div class="err" data-for="mensagem"></div>
  <label><input name="aceite" type="checkbox"> Aceito os termos</label><div class="err" data-for="aceite"></div>
  <button>Enviar</button>
</form>
<p id="ok" hidden>Mensagem pronta (não enviada)</p>
<script type="module">
import { validateContact } from './src/form.js';
const f = document.getElementById('f');
f.addEventListener('submit', (e) => {
  e.preventDefault();
  const d = Object.fromEntries(new FormData(f));
  d.aceite = f.aceite.checked;
  const errors = validateContact(d);
  for (const el of document.querySelectorAll('.err')) el.textContent = errors[el.dataset.for] ?? '';
  document.getElementById('ok').hidden = Object.keys(errors).length > 0;
});
</script>
</body>
</html>
`;

const TEST_JS = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateContact } from '../src/form.js';

const ok = { nome: 'Ana Souza', email: 'ana@exemplo.com', mensagem: 'Olá, quero saber mais.', aceite: true };

test('dados válidos não geram erros', () => assert.deepEqual(validateContact(ok), {}));
test('nome curto', () => assert.ok(validateContact({ ...ok, nome: 'A' }).nome));
test('email inválido', () => assert.ok(validateContact({ ...ok, email: 'ana@' }).email));
test('mensagem curta', () => assert.ok(validateContact({ ...ok, mensagem: 'oi' }).mensagem));
test('aceite obrigatório', () => assert.ok(validateContact({ ...ok, aceite: false }).aceite));
test('objeto vazio aponta os quatro campos', () => assert.deepEqual(Object.keys(validateContact({})).sort(), ['aceite', 'email', 'mensagem', 'nome']));
`;

const REVIEW_MD = `# Revisão da especificação

- [x] Campos e limites estão definidos (SPEC.md).
- [ ] Risco: regex de email simples — aceita domínios incomuns; suficiente para um formulário local.
- [ ] Acessibilidade: associar mensagens de erro com \`aria-describedby\`.
- [ ] Garantir que nada é enviado à rede (requisito explícito).
- Critério de aceite: \`node --test\` passa com a implementação + testes juntos.
`;

const DOCS_MD = `# Formulário de contato — guia

1. Abra \`index.html\` num navegador (servidor local opcional).
2. Preencha nome, email, mensagem e marque o aceite.
3. Erros aparecem ao lado de cada campo; com tudo válido aparece "Mensagem pronta (não enviada)".

Validação: \`validateContact(data)\` em \`src/form.js\`. Testes: \`npm test\` (node --test).
`;

export interface SampleRole {
  key: 'impl' | 'review' | 'tests' | 'docs';
  agent: Pick<AgentProfile, 'name' | 'role' | 'description' | 'story' | 'avatar' | 'color'>;
  title: string;
  prompt: string;
  script: ScriptStep[];
}

export const SAMPLE_ROLES: SampleRole[] = [
  {
    key: 'impl',
    agent: { name: 'Ana', role: 'Implementação', description: 'Escreve o código do formulário.', story: 'Veio do front-end e não deixa um campo sem validação.', avatar: 'AN', color: '#ff7a45' },
    title: 'Implementar o formulário (src/form.js + index.html)',
    prompt: 'Leia SPEC.md. Implemente validateContact em src/form.js e crie index.html com o formulário. Não crie testes (outro agente faz isso).',
    script: [{ message: 'Lendo SPEC.md' }, { sleep: 1500 }, { write: { path: 'src/form.js', content: FORM_JS } }, { sleep: 1500 }, { write: { path: 'index.html', content: INDEX_HTML } }, { message: 'Formulário implementado: src/form.js e index.html' }],
  },
  {
    key: 'review',
    agent: { name: 'Rui', role: 'Revisão', description: 'Revisa especificação e riscos antes do merge.', story: 'Lê tudo duas vezes. Gosta de checklists.', avatar: 'RU', color: '#9254de' },
    title: 'Revisar a especificação e registrar riscos (REVIEW.md)',
    prompt: 'Revise SPEC.md e escreva REVIEW.md com riscos, lacunas e critérios de aceite. Não altere outros arquivos.',
    script: [{ message: 'Revisando SPEC.md' }, { sleep: 2500 }, { write: { path: 'REVIEW.md', content: REVIEW_MD } }, { message: 'Revisão registrada em REVIEW.md' }],
  },
  {
    key: 'tests',
    agent: { name: 'Téo', role: 'Testes', description: 'Escreve e roda os testes automatizados.', story: 'Acredita que um bug só morre quando vira teste.', avatar: 'TE', color: '#36cfc9' },
    title: 'Escrever testes para validateContact (test/form.test.js)',
    prompt: 'Com base em SPEC.md, escreva test/form.test.js usando node:test e node:assert. A implementação está sendo feita em paralelo por outro agente: não implemente src/form.js.',
    script: [{ message: 'Planejando casos de teste' }, { sleep: 2000 }, { write: { path: 'test/form.test.js', content: TEST_JS } }, { message: 'Testes escritos (6 casos) em test/form.test.js' }],
  },
  {
    key: 'docs',
    agent: { name: 'Dora', role: 'Documentação', description: 'Documenta como usar e testar.', story: 'Escreve para quem chega amanhã.', avatar: 'DO', color: '#52c41a' },
    title: 'Documentar o formulário (docs/FORMULARIO.md)',
    prompt: 'Com base em SPEC.md, escreva docs/FORMULARIO.md explicando uso e testes. Não altere código.',
    script: [{ message: 'Escrevendo guia' }, { sleep: 2000 }, { write: { path: 'docs/FORMULARIO.md', content: DOCS_MD } }, { message: 'Guia em docs/FORMULARIO.md' }],
  },
];

/** Create (or reuse) the four agents and a mission with 4 parallel tasks + 1 dependent verification task. */
export async function createSampleMission(svc: Service, p: Principal, provider: ProviderId, opts: { floor?: string; maxParallel?: number } = {}) {
  const floor = opts.floor ?? '1º andar · Formulário';
  const agents = SAMPLE_ROLES.map((r) => {
    const existing = svc.state.agents.find((a) => a.name === r.agent.name);
    if (existing) return svc.updateAgent(p, existing.id, { provider, floor });
    return svc.createAgent(p, { ...r.agent, provider, floor, tools: ['fs.write', 'shell', 'jlcon.read', 'jlcon.delegate'] });
  });
  const m = await svc.createMission(p, {
    title: 'Formulário de contato local',
    goal: 'Implementar, revisar, testar e documentar um formulário local, sem rede.',
    floor,
    seed: SAMPLE_SEED,
    testCommand: ['node', '--test'],
    limits: { maxParallelSessions: opts.maxParallel ?? 4 },
  });
  const tasks = SAMPLE_ROLES.map((r, i) => svc.assignTask(p, { missionId: m.id, agentId: agents[i].id, title: r.title, prompt: r.prompt, script: r.script }));
  const verify = svc.assignTask(p, {
    missionId: m.id,
    agentId: agents[2].id,
    title: 'Verificar implementação + testes juntos',
    prompt: 'Sua cópia já contém a implementação e os testes juntos. Rode `node --test`, corrija apenas os testes se estiverem errados e relate o resultado.',
    dependsOn: [tasks[0].id, tasks[2].id],
    script: [{ message: 'Rodando node --test com implementação + testes' }, { run: { command: 'node', args: ['--test'] } }, { message: 'Verificação concluída' }],
  });
  return { mission: m, agents, tasks: [...tasks, verify] };
}
