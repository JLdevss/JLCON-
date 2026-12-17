# JL CON

Microempresa de IA no seu computador: você monta uma equipe de agentes com as **suas** ferramentas
(Codex CLI, Claude Code…), dá uma missão e acompanha, por andar, quem está fazendo o quê, em paralelo,
com entregas verificáveis (diff Git, testes rodados pela própria JL CON, eventos).
Cada usuário configura suas próprias contas. A CLI ou a API escolhida pode consumir cota e gerar cobranças.

> **0.1.7 para testes no Windows x64.** O instalador local ainda não tem assinatura digital. Código aberto sob a licença **GNU AGPL-3.0** (veja [Licença](#licença)).

## Projetos e conversas

A janela mantém o projeto selecionado ao enviar outra tarefa. O agente recebe um resumo recente da conversa e os commits das entregas concluídas no projeto. A continuação usa uma IA por vez. Enquanto houver trabalho em andamento ou em pausa, use **Só conversar** para tirar dúvidas. **+ Novo** prepara um projeto separado e só cria a pasta quando você envia uma tarefa. Em **Excluir…**, filtre por nome, selecione um grupo ou marque os concluídos. A confirmação informa o que será removido.

**Só conversar** usa o provedor selecionado para uma resposta em texto e pode consumir cota. A JL CON usa uma pasta temporária isolada, sem credenciais de controle da sessão, sem conceder autonomia ao agente e sem criar outro projeto. O histórico fica no projeto aberto ou na conversa geral. Ao trocar de provedor, o contexto recente vai para o provedor escolhido.

Clique na faixa de atividade para abrir o relatório ao lado do chat, com tarefas, falhas, nomes e arquivos. **Ouvir** usa uma voz local em português ou a voz incluída na versão de desktop. **Parar leitura** encerra o áudio. O microfone abre a digitação por voz do Windows (Win + H), que pode usar reconhecimento online da Microsoft conforme as configurações do sistema. Revise o texto antes de enviá-lo.

Na primeira abertura, selecione acesso limitado ou revise as permissões de controle. Os comandos do CMD pelo Deskcrew exigem acesso ao PC aprovado e a permissão de comandos do agente. O aplicativo executa o processo em segundo plano e mostra a atividade em **Eventos**. Para interromper uma execução, use **Pausar**, **Cancelar** ou **Parar tudo agora**. Dados de instalações anteriores são preservados.

A leitura local inclui [meSpeak](https://github.com/mikolalysenko/mespeak) 2.0.2, derivado de eSpeak e speak.js, sob GNU GPL. O pacote de código da distribuição contém a biblioteca, sua configuração e a voz em português.

## Agente, modelo e controle do PC

Em **Executar com**, escolha a CLI. No botão logo abaixo, selecione a equipe automática ou um agente daquela IA. Um agente escolhido recebe o pedido diretamente. As opções valem para novas missões dessa CLI enquanto a janela estiver aberta. A seleção de uma missão fica registrada no plano e a sessão registra as opções enviadas.

- **Codex CLI** lê a lista de modelos visíveis no catálogo local e usa os níveis de esforço anunciados por cada modelo. A lista inclui a velocidade rápida quando disponível. Sem catálogo, informe o identificador em **Outro modelo**.
- **Claude Code** aceita os aliases de modelo e opções de esforço e velocidade conforme o modelo, a versão e a conta. O modo rápido pode aumentar o consumo. A configuração é enviada por sessão.
- **Gemini CLI** permite escolher o modelo. Para comandos do Deskcrew, configure uma chave do Gemini no cofre. O login de texto não permite controlar o computador.

Um pedido como “use o Deskrew e abra o YouTube” vai para uma única tarefa de desktop. A JL CON verifica se houve uma ação do Deskcrew e dispensa arquivos. Um clique ou a abertura do navegador, por si só, não garante que um vídeo esteja sendo reproduzido. Confira a resposta e a janela. Comandos de desktop não são repetidos automaticamente por outro agente.

**Autonomia total** vem desligada. Ao ativá-la, você permite que agentes aprovados acessem arquivos, rede, comandos e janelas com os direitos do usuário conectado. Isso pode incluir dados pessoais e credenciais. A autorização é por agente e missão. Com **Aceitar tudo** também ligado, as aprovações passam a ser automáticas. Mantenha-o desligado para revisar cada pedido. **Parar tudo agora** revoga o acesso e pausa as missões afetadas. Não desfaz ações já realizadas. As restrições do Windows e do provedor continuam valendo.

**Por que deu erro?** e **Travou de novo por quê?** abrem o relatório da missão selecionada localmente. Use **Excluir…** para remover uma missão ou limpar todo o histórico da JL CON. Isso remove também as cópias de trabalho das missões. Os perfis de agentes, arquivos exportados e backups externos permanecem.

## Marca da JL CON

A marca azul da JL CON é um desenho vetorial em `src/renderer/jl-mark.svg`. Após instalar as dependências, use `npm run icon` para renovar os ícones do Windows, da sede 3D e do site. Para exportar também o monograma transparente e as assinaturas horizontais, execute `npm run icon -- out/marca`.

## Visual e acessibilidade

A sede e o material Liquid Glass usam WebGL 2. O botão **Vidro** troca o fundo pelo modo **Opaco** e guarda a preferência neste dispositivo. A opção de transparência reduzida do sistema é respeitada na primeira abertura. Sem WebGL, as missões, o gerente, os eventos e as integrações continuam disponíveis.

O instalador para Windows inclui o Deskcrew 0.1.37 com sua licença MIT. Para gerar o pacote, baixe o arquivo `deskcrew-x86_64-pc-windows-msvc.zip` da [versão correspondente](https://github.com/acus9345/deskcrew/releases) e indique o caminho em `DESKCREW_ZIP` ou deixe-o em Downloads. O empacotamento confere o SHA-256 do ZIP e do executável. Nenhuma configuração de outras IAs é necessária para incluir o Deskcrew.

## Histórico e conexão

A JL CON conserva a versão anterior do histórico em `state.backup.json`. Se o arquivo principal estiver ausente ou ilegível, o motor recupera a cópia, guarda o arquivo danificado e pausa as missões em andamento. Nesse caso, revise o histórico, reconecte as CLIs e confira as permissões antes de retomar. Se as duas cópias estiverem danificadas, preserve a pasta de dados e restaure um backup externo. Mantenha os backups em local privado.

O cliente MCP pode iniciar antes do aplicativo. A cada pedido ele confere o endereço local do motor e a credencial daquela conexão. Se houver uma interrupção durante um pedido, consulte o andamento da missão antes de reenviar.

## Comece pelo painel

1. Abra a JL CON e entre em **Integrações**. A busca inicial examina as instalações locais conhecidas. O painel separa o programa instalado, a versão compatível e o login informado pela CLI. Só uma tarefa bem-sucedida confirma que a conta pôde executar o trabalho naquele momento.
2. Confira se o Git está disponível. A JL CON cria um repositório descartável para cada missão e uma cópia separada para cada sessão. As CLIs e seus pré-requisitos precisam estar instalados. Para instalações fora das pastas usuais, escolha a pasta ou use a busca ampliada. A busca informa se atingiu seu limite.
3. Selecione o executor. Uma nova missão pode abrir várias sessões. Uma pergunta como “Onde está o relatório e os arquivos?” consulta as entregas sem gastar cota. Um comando isolado como “use apenas o Codex” altera a seleção para a próxima missão.
4. Selecione o projeto no topo e abra **Ver relatório**. Confira as tarefas e use **Baixar entregas em ZIP** quando houver alterações registradas. Uma entrega parcial pode estar incompleta. O arquivo exportado não substitui o projeto original.

### Diagnóstico local

No PowerShell, use npm.cmd quando a execução de scripts estiver desativada. Depois do build, os comandos a seguir consultam as instalações. A varredura por nomes não executa candidatos. O comando de status consulta as CLIs reconhecidas.

```powershell
node dist/jlcon.mjs scan --json
node dist/jlcon.mjs scan --folder "D:\Ferramentas" --json
node dist/jlcon.mjs scan --full --json
node dist/jlcon.mjs status
```

Para gerar o instalador, trabalhe numa pasta de caminho curto com as dependências no mesmo disco. Reserve espaço de extração no disco temporário. O comando npm.cmd run dist cria o pacote localmente, sem publicação.

## Como rodar

Requisitos: Node 22+ (testado com 26.13), Git.

```powershell
npm ci
npm test          # build + testes automatizados
npm run app       # abre o app (Electron)
npm run web -- --brave   # mesma interface no navegador local (Brave), sem o Electron
npm run tour      # roteiro automático da sede 3D: cliques e teclas reais, PNGs e clipe em docs/proofs/sede-3d
```

### Sede 3D — a tela principal

O Prédio é uma sede em 3D (Three.js) cortada na frente, que cresce **um andar por projeto**: embaixo o **Térreo** (quem está livre fica ali), no meio os andares **01, 02, …** (um por missão, na ordem em que foram criadas, até 9 no prédio; os terminados mais antigos saem do prédio e continuam no histórico) e no topo a **Direção** (Gerente Geral, quadro do plano, sala de reunião). Cada agente senta no andar do projeto em que tem tarefa ativa; ao entregar, comemora na mesa por 3 minutos e desce para o Térreo. As abas no topo seguem o prédio ("Prédio — todos os andares", Térreo, 01, 02, …, Direção; teclas 1–9, T e D) e uma frase resume quem trabalha em qual andar. A opção "andares: um por IA" troca para um andar por provedor (Codex, Claude, Gemini…). As regras ficam em `src/renderer/hq-layout.ts` (`planBuilding`).

- Mouse/trackpad: arrastar gira, botão direito ou Shift move, roda/pinça dá zoom.
- Teclado: `1` `2` `3` andares, `0`/`Esc` visão geral, `←`/`→` próximo agente, `F` liga/desliga "acompanhar".
- Clicar num andar (na visão geral) aproxima a câmera e tira da frente os andares de cima; clicar num personagem leva até a mesa dele e abre o painel **Agente**: tarefa atual e motivo, ações reais do Deskcrew, entregas (com diff), histórico e personalização (nome, função, história, aparência — com prévia ao vivo na cena).
- Estados vêm do orquestrador: **aguardando** (fila/dependência), **trabalhando**, **revisando** (tarefa de revisão rodando), **bloqueado** (falha ou proposta de reatribuição pendente), **concluído**, **livre**.
- "Acompanhar" leva a câmera até quem acabou de pegar uma tarefa.
- Cada andar mostra no mínimo 8 mesas; mais agentes = mais fileiras no mesmo andar.
- A sede 3D é a única vista (a planta 2D foi retirada). Sem WebGL, a área da sede explica o que falta; missões, gerente e integrações continuam no painel lateral.
- Roteiros de teste (sem IA) não aparecem mais no uso normal: só existem nos testes automáticos e no `npm run tour` (pasta descartável, rotulados **SIMULAÇÃO**).

### Integrações — CLIs prontas ao abrir

Ao abrir, a JL CON procura Codex, Claude Code, Gemini CLI, Hermes e Grok nos locais usuais e usa **o login que já existe no computador** (a própria CLI faz a autenticação; a JL CON não copia nem lê credenciais). Quando uma CLI precisa de login, a aba Integrações mostra **Entrar**: abre o login oficial da própria CLI numa janela de terminal (`codex login`, `claude auth login`, `gemini`, `hermes setup`) e você termina lá. APIs (OpenAI, Anthropic, Gemini, DeepSeek, xAI) usam chave e modelo guardados no cofre do sistema.

### Aceitar tudo (opcional, desligado por padrão)

Botão no topo, só para o dono, com confirmação e faixa visível enquanto estiver ligado. Ligado, a JL CON aceita sozinha:

- reatribuir uma tarefa travada para um colega com **o mesmo papel e as mesmas permissões** (nunca amplia ferramentas);
- pedidos de controle do desktop **só nas janelas que o próprio agente nomeou**, enquanto a tarefa dele roda;
- buscar CLIs nos discos locais e usar os caminhos encontrados. Abrir o app preserva os perfis. Para registrar a JL CON no Codex, Claude e Gemini, clique em **Buscar e conectar por MCP** e confirme. A JL CON guarda uma cópia em `~/.jlcon/backups` antes de alterar cada perfil. O botão **Desfazer conexões automáticas** remove os registros criados por essa ação.

Desligar revoga o controle de janelas concedido automaticamente. Confira os riscos de combinar essa opção com **Autonomia total** acima. Prova isolada (CLIs escrevendo em pastas temporárias): `node scripts/auto-setup-proof.mjs`.

**Modo navegador** (`npm run web`): o daemon serve a interface em `http://127.0.0.1:<porta>/ui/`. O link impresso é de uso único (5 min) e troca por um cookie HttpOnly/SameSite=Strict; a API só aceita a página dessa mesma origem e Host. As permissões são as mesmas do app. Não rode o app e o modo web ao mesmo tempo (o modo web recusa se já houver daemon).

### Gerente Geral — a porta de entrada

No topo do app há um único chat. Você escreve a missão em linguagem natural; o Gerente Geral:

1. **planeja** — a própria IA escolhida faz o plano (sua conta). Se ela não devolver um plano válido, a missão segue com a
   **divisão padrão da equipe** (implementação ∥ testes ∥ revisão ∥ documentação → verificação), cada tarefa feita pela mesma IA,
   e isso é dito no chat e no relatório. Sem `--executor`, usa a primeira IA pronta no computador;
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
`get_progress`, `get_metrics`, `get_events`, `read_delivery`, `request_desktop_access`, `desktop_click` e `desktop_act`.

Prova dos cursores (Windows com Deskcrew incluído ou instalado):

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
   ├─ adaptadores: Codex · Claude Code · Gemini CLI · Hermes · Grok Build · APIs de texto (roteiro de teste só em testes)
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
- **Binários conhecidos, argumentos separados**: nada passa por shell; o prompt vai por stdin. Única exceção: o botão
  **Entrar** abre o login da CLI com `cmd /c start` (precisa de uma janela de console real); só caminhos localizados e
  subcomandos fixos entram na linha, e qualquer caractere que o cmd interprete é recusado. No Windows, shims `.cmd`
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
- **Segredos**: chaves de API ficam no cofre do sistema (Electron safeStorage), fora da interface e dos logs; cada
  provedor recebe só a própria chave. Tokens e padrões de chave são removidos de eventos/logs.

## Validação no Windows

| Área | O que foi verificado |
|---|---|
| Codex CLI | Quatro processos em paralelo na prova anterior, com 16 testes do formulário. Na versão 0.1.1, o executável x64 gravou hello.txt com o conteúdo esperado e um commit confirmado. O saldo e os limites da conta podem mudar. |
| Claude Code | Comandos de integração e MCP. A identificação do login pela CLI não garantiu uma resposta utilizável da conta na missão mista. |
| Gemini CLI | Registro e remoção de MCP. O login pessoal usa o modo texto. A edição exige chave própria da CLI e perfil isolado. |
| Hermes e Grok Build | Adaptadores de texto. Sem confirmação de inferência real nesta rodada. |
| APIs | OpenAI, Anthropic, Gemini, DeepSeek e xAI em testes de protocolo com respostas simuladas. Exigem chave e modelo. |
| Integrações adicionais | Outros nomes encontrados pela busca são inventário. Cada executor requer um adaptador compatível. |
| MCP | O teste tests/mcp-registration.live.mjs usa perfis descartáveis. Confirmou inclusão, leitura, proteção de registro substituído, remoção e revogação no Codex, Claude e Gemini. Não executa missões de IA. |
| Sede 3D | Dez etapas do tour com a equipe simulada, incluindo clique no agente, câmera, atualização de estado e volta à visão geral. A captura usa renderização fora da tela. |
| Interface | O teste scripts/smoke-ui.cjs verifica a busca, relatório, download, diferenças e rolagem em duas larguras. As tarefas desse teste seguem um roteiro sem IA. |
| Desktop | Testes com janelas reais e clientes determinísticos. Para validar o pedido, a autorização e o clique pelo MCP em Windows com PowerShell 7, rode `node scripts/desk-mcp-proof.mjs`. A reprodução em serviços de vídeo depende da conta, do navegador e do site. |
| Outros sistemas | Sem validação desta versão em macOS ou Linux. |

## Dados locais e diagnóstico

O histórico, os relatórios, o cofre, as cópias de trabalho e os registros ficam na pasta .jlcon do usuário. Trate essa pasta como privada. O arquivo daemon.json contém um token de operação local durante a execução. Não publique essa pasta, configurações de CLI, backups, chaves, logs brutos nem capturas com informações de contas. As conexões MCP permitem que clientes iniciem missões. Ative somente as que você deseja usar.

Para testar, execute npm.cmd run typecheck e npm.cmd test. O tour usa npm.cmd run tour. O roteiro de aceitação com quatro sessões reais requer a opção explícita --use-codex e consome cota. O aplicativo não deve ser considerado um ambiente de isolamento para executar código não confiável.

## Licença

Copyright (C) 2026 JL.

A JL CON é software livre sob a **GNU Affero General Public License, versão 3** (somente a versão 3, `AGPL-3.0-only`). O texto completo está em [LICENSE](LICENSE).

- Você pode usar, estudar, modificar e redistribuir a JL CON.
- Quem distribuir uma versão modificada, ou oferecê-la a outras pessoas pela rede, precisa disponibilizar o código-fonte dessa versão sob a mesma licença.
- O software vem sem garantia (seções 15 e 16 da licença).

**Licença comercial.** Empresas que queiram incorporar a JL CON sem as obrigações da AGPL podem negociar uma licença comercial com a JL.

**Contribuições.** Para manter a licença comercial possível, contribuições externas só serão aceitas com um termo de cessão de direitos (CLA), que ainda será publicado.

**Componentes de terceiros.** O instalador para Windows inclui o [Deskcrew](https://github.com/acus9345/deskcrew) 0.1.37 (licença MIT), em `vendor/deskcrew`, com a licença original ao lado do executável. As dependências npm mantêm as próprias licenças.
