# JL CON

Microempresa de IA no seu computador: você monta uma equipe de agentes com as **suas** ferramentas
(Codex CLI, Claude Code…), dá uma missão e acompanha, por andar, quem está fazendo o quê, em paralelo,
com entregas verificáveis (diff Git, testes rodados pela própria JL CON, eventos).
Download grátis, sem venda de agentes, sem cobrança. Projeto novo, separado dos sistemas da JL Devs.

> Estado: **v0.1 — primeira entrega**, testada só no Windows 11. Veja a [matriz](#matriz-o-que-é-real-o-que-é-simulado-o-que-falta).

## Como rodar

Requisitos: Node 22+ (testado com 26.13), Git.

```powershell
npm install
npm test          # build + 29 testes automatizados
npm run app       # abre o app (Electron)
npm run web -- --brave   # mesma interface no navegador local (Brave), sem o Electron
npm run tour      # roteiro automático da sede 3D: cliques e teclas reais, PNGs e clipe em docs/proofs/sede-3d
```

### Sede 3D — a tela principal

O Prédio é uma sede em 3D (Three.js) cortada na frente, com três andares: **Direção** (Gerente Geral, quadro do plano, sala de reunião), **Engenharia** e **Operações/QA**. O andar de cada agente vem da função dele (implementação/pesquisa → Engenharia; testes, revisão, documentação → Operações/QA); o perfil não muda.

- Mouse/trackpad: arrastar gira, botão direito ou Shift move, roda/pinça dá zoom.
- Teclado: `1` `2` `3` andares, `0`/`Esc` visão geral, `←`/`→` próximo agente, `F` liga/desliga "acompanhar".
- Clicar num andar (na visão geral) aproxima a câmera e tira da frente os andares de cima; clicar num personagem leva até a mesa dele e abre o painel **Agente**: tarefa atual e motivo, ações reais do Deskcrew, entregas (com diff), histórico e personalização (nome, função, história, aparência — com prévia ao vivo na cena).
- Estados vêm do orquestrador: **aguardando** (fila/dependência), **trabalhando**, **revisando** (tarefa de revisão rodando), **bloqueado** (falha ou proposta de reatribuição pendente), **concluído**, **livre**.
- "Acompanhar" leva a câmera até quem acabou de pegar uma tarefa.
- Cada andar mostra no mínimo 8 mesas; mais agentes = mais fileiras no mesmo andar.
- Agente no roteiro de teste mostra a etiqueta **SIMULAÇÃO**; o quadro do gerente mostra **PLANO SIMULADO** quando o plano veio das regras.
- **Planta 2D** continua disponível como opção leve (e é usada automaticamente se não houver WebGL). Todos os controles da missão ficam no topo e nos painéis, sem depender da cena.

**Modo navegador** (`npm run web`): o daemon serve a interface em `http://127.0.0.1:<porta>/ui/`. O link impresso é de uso único (5 min) e troca por um cookie HttpOnly/SameSite=Strict; a API só aceita a página dessa mesma origem e Host. As permissões são as mesmas do app. Não rode o app e o modo web ao mesmo tempo (o modo web recusa se já houver daemon).

### Gerente Geral — a porta de entrada

No topo do app há um único chat. Você escreve a missão em linguagem natural; o Gerente Geral:

1. **planeja** — pede o plano ao provedor escolhido (sua conta). Se não houver provedor ou ele falhar, usa o
   **planejador simulado** (regras fixas, sem IA) e diz isso no chat, no plano e no relatório;
2. **atribui** cada tarefa ao agente cujo cargo cobre o papel e que **já tem** as ferramentas necessárias
   (cria um agente só com as ferramentas do papel se faltar alguém) e mostra o motivo de cada atribuição;
3. **acompanha**: quem ficou com o quê, o que está bloqueado e esperando o quê, o resultado (diff/testes) de cada um;
4. **propõe reatribuição** quando um agente falha ou fica sem atividade (`JLCON_STALL_MS`, padrão 10 min) — só para
   um colega do mesmo papel que já tenha as mesmas permissões; nunca altera ferramentas de ninguém;
5. **devolve um relatório** com entregas verificadas (Git + testes rodados pela JL CON) e decisões pendentes.

Ele reaproveita o orquestrador (`createMission`, `assignTask`, `reassignTask`): não há um segundo executor.

```powershell
node dist/jlcon.mjs ask "Quero um formulário de contato local com validação, testes, revisão e documentação" --executor codex-cli
node dist/jlcon.mjs chat
node dist/jlcon.mjs proposals
node dist/jlcon.mjs proposal accept <id>
node dist/jlcon.mjs report <missionId>
```

No MCP: `send_to_manager`, `manager_chat`, `list_proposals`, `decide_proposal`, `get_report`.

CLI e MCP (com o app aberto, ou com `node dist/jlcon.mjs daemon` em outro terminal):

```powershell
node dist/jlcon.mjs status        # integrações: instalada / autenticada / compatível / indisponível / erro
node dist/jlcon.mjs agents
node dist/jlcon.mjs agent create --name Lia --role Pesquisa --provider codex-cli --color "#00bcd4"
node dist/jlcon.mjs metrics --mission <id>
```

Conectar uma IA externa ao app por MCP (stdio), por exemplo no Claude Code ou no Codex:

```powershell
claude mcp add jlcon -- node "<pasta>\dist\mcp.mjs"
codex mcp add jlcon -- node "<pasta>\dist\mcp.mjs"
```

Ferramentas MCP: `list_teams`, `list_agents`, `get_agent`, `agent_history`, `create_agent`, `edit_agent`,
`list_missions`, `create_mission`, `assign_task`, `start_mission`, `pause_mission`, `cancel_mission`,
`get_progress`, `get_metrics`, `get_events`, `read_delivery`, `request_desktop_access`, `desktop_click`.

Prova dos cursores (Windows, Deskcrew já instalado por você):

```powershell
$env:JLCON_DESKCREW_PATH = "C:\caminho\deskcrew.exe"   # se não estiver no PATH
node scripts/desk-proof.mjs --agents 4
```

## Arquitetura

```
Electron main (janela + token de dono, só em memória)
   │  IPC (renderer isolado: contextIsolation, sandbox, CSP, sem Node)
   ▼
daemon (processo separado, 127.0.0.1, tokens por papel) ── executa sessões
   ├─ adaptadores CLI: codex exec --json · claude -p --output-format stream-json · roteiro de teste
   ├─ adaptador desktop: Deskcrew (janela resolvida e conferida antes de cada clique)
   ├─ Git: repositório descartável por missão + worktree/branch por sessão
   └─ eventos normalizados (missão, sessão, agente, ação, resultado, artefato) → ~/.jlcon/events.jsonl
        ▲                         ▲
   jlcon CLI               MCP stdio (dist/mcp.mjs)  ← Codex, Claude Code, outros clientes MCP
```

- **Um único conjunto de ações** (`src/daemon/rpc.ts`) atende UI, CLI e MCP, com a mesma checagem de permissões.
- **Papéis**: `owner` (só a interface; único que aprova controle do desktop), `operator` (CLI/MCP: gerencia agentes,
  missões, tarefas, *pede* desktop), `agent` (token por sessão, preso a agente+missão: lê a missão, abre subtarefas
  dentro dos limites, clica só em janelas autorizadas). Nenhum agente amplia as próprias permissões.
- **Binários conhecidos, argumentos separados**: nada passa por shell; o prompt vai por stdin. No Windows, shims `.cmd`
  do npm são resolvidos para o `.js` do pacote e rodados com `node`.
- **Nunca no projeto original**: cada missão nasce num repositório Git descartável em `~/.jlcon/workspaces/`.
  Cada sessão tem sua worktree. Tarefas com dependência começam da junção das entregas das dependências.
  "Aplicar" só faz merge na `main` do repositório descartável, depois de você ver diff, testes e conflitos previstos
  (`git merge-tree`, sem alterar nada).
- **Fila e limites**: sessões em paralelo por missão (configurável na tela), teto global, máximo de tarefas e
  profundidade de delegação. O que passa do limite espera na fila.
- **Métricas só do que é medido**: tempo ativo/espera dos eventos; arquivos e linhas do diff Git; testes rodados
  pela JL CON (0 testes **não** conta como "passou"); uso de tokens só quando o provedor informa.
  Raciocínio privado (blocos `reasoning`/`thinking`) nunca é exibido.
- **Segredos**: tokens e padrões de chave são removidos de eventos/logs. Conexão por chave de API ainda não existe
  (próxima etapa, com cofre do sistema).

## Matriz: o que é real, o que é simulado, o que falta

Testado em 15/12/2026, Windows 11 Pro 10.0.26300, Node 26.13.1, Electron 45.7.

| Item | Situação | Evidência |
|---|---|---|
| Gerente Geral: 1 mensagem → plano → 5 tarefas com dependências → atribuição por papel → relatório | **Funcionou** (planejador simulado + roteiro de teste) | `tests/manager.test.ts`; capturas `site/manager-plan.png`, `site/manager-report.png` |
| Gerente: agente falha → proposta para colega com as mesmas permissões (ignora quem não tem) → aceita → missão conclui | **Funcionou** | teste "failing agent…": ferramentas de todos idênticas antes/depois |
| Gerente: agente sem atividade → detectado, interrompido e reatribuído | **Funcionou** | teste "goes silent…" |
| Gerente com planejador de IA real (Codex/Claude) | **Não testado com sucesso** | rodado de verdade com Codex: recusado ("out of credits"); o gerente avisou e caiu no planejador simulado, rotulado |
| Executor de sessões em paralelo (processos reais, worktrees, diff, testes) | **Funcionou de verdade** | `tests/orchestrator.test.ts`: 4 sessões simultâneas + 1 dependente, 5 PIDs distintos |
| Fila e limite configurável de sessões | **Funcionou** | teste com limite 2: nunca mais de 2, resto na fila |
| Pausar / cancelar (mata árvore de processos, revoga desktop) | **Funcionou** | teste de cancelamento |
| Mão dupla: cliente MCP cria/edita subagente → CLI acha → tarefa → painel | **Funcionou no nível de protocolo** | `tests/two-way.test.ts` (cliente MCP do SDK oficial, não uma IA) |
| Mesma ação via IA externa real (Codex/Claude chamando o MCP) | **Não testado** | bloqueado pelas contas (abaixo) |
| Sede 3D navegável: visão geral → zoom no andar → clique no agente → missão ao gerente → tarefas distribuídas → estados mudam → visão geral | **Funcionou** (roteiro automático com teclas e cliques reais na janela, 7/7) | `docs/proofs/sede-3d/tour-report.json`, PNGs e `zoom-ate-a-mesa.mp4`/`.gif` na mesma pasta; agentes no roteiro de teste (SIMULAÇÃO) |
| Câmera "acompanhar" segue quem pegou cada tarefa | **Funcionou** | mesmo relatório (visitou Ana e Téo) |
| Ação do Deskcrew no painel do agente | **Implementado, não exercitado nesta rodada** | lê só eventos `desk` gravados pelo daemon; a cena não desenha cursor nem clique |
| Modo navegador (Brave) com pareamento de uso único | **Funcionou** | `tests/web-and-hq.test.ts` (cookie HttpOnly, link de uso único, origem/Host, só arquivos da UI) |
| Prédio 2D (anterior, agora opção leve): Gerente na Diretoria + agentes de corpo inteiro nas mesas, por andar | **Funcionou** | `site/office-working.png`, `site/office-stuck.png`, `site/office-profile.png` (capturas do app real) |
| Estados animados a partir de eventos reais: trabalhando, esperando, travado, entregue, livre | **Funcionou** | trabalhando/esperando/entregue com roteiro de teste; **travado com falha real do Codex** ("out of credits") |
| Clique no personagem: tarefa atual + motivo, histórico real, personalização (cabelo, roupa, acessório, cores) | **Funcionou** | `site/office-profile.png`; aparência é ficção editável, validada no servidor, separada da atividade |
| Cor do avatar = cor do cursor no Deskcrew | **Não implementado** | o Deskcrew escolhe a cor pelo nome; a roupa do personagem usa a cor do agente |
| Tabelas e chat como painéis secundários (Gerente · Quem faz o quê · Tabelas) | **Funcionou** | mesmas capturas |
| Deskcrew: 4 cursores, 4 sessões, 4 janelas descartáveis | **Funcionou de verdade no Windows** | `docs/proofs/*/REPORT.md`: estado final das janelas + eventos + log do Deskcrew batem |
| Deskcrew: recusa de janela não autorizada | **Funcionou** | mesmo relatório |
| Deskcrew: as sessões eram IA? | **Não — roteiro de teste** | processos reais com roteiro fixo, marcados "SIMULADO · sem IA" |
| Deskcrew: cor do avatar = cor do cursor | **Não implementado** | o Deskcrew escolhe a cor pelo nome do agente; não achei opção documentada para fixar cor |
| Overlay visual dos cursores na tela | **Não verificado** | só cliques/eventos/log foram conferidos |
| Codex CLI 0.171 (adaptador `codex exec --json`) | **Bloqueado** | instalado e logado, mas a conta responde "Your workspace is out of credits" |
| Claude Code 2.1.330 (adaptador `claude -p stream-json`) | **Bloqueado** | só existe a cópia do app desktop; CLI não autenticada (`claude auth status` → loggedIn false) |
| Hermes Agent 0.23.5 | Detectado, **sem adaptador**; não configurado (`hermes setup`) | |
| Gemini CLI 0.72 | Detectado, **sem adaptador**; o cliente responde "no longer supported" | |
| Grok Build | **Não instalado** | |
| APIs (OpenAI, Anthropic, Gemini, DeepSeek, xAI) + cofre | **Não implementado** | |
| macOS / Ubuntu (X11 e Wayland separados) | **Não testado** | código de processos tem ramo POSIX, sem validação |
| Instaladores | **Não existem** | o site não publica downloads |

### Para destravar o teste com IA de verdade (você faz, não o app)

- Codex: adicionar créditos ao workspace (ou trocar de conta) — depois `jlcon status` deve mostrar `compatible`.
- Claude Code: instalar a CLI e rodar `claude auth login` (ou definir `JLCON_CLAUDE_PATH` para uma CLI logada).
- Depois: no app, "Missão de exemplo" → provedor Codex ou Claude → Iniciar.

## Próximos passos

1. Rodar a missão de exemplo com 4 sessões reais de IA assim que uma conta estiver liberada; repetir a prova do
   Deskcrew com agentes de IA chamando `desktop_click` pelo MCP.
2. Adaptadores Hermes e Grok Build (a partir da `--help` da versão instalada), conexões por API com cofre do sistema.
3. Validar macOS e Ubuntu (X11 e Wayland separadamente); instaladores assinados só depois de testados.
