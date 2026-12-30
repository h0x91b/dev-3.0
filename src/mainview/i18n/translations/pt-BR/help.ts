import { OWN_AGENT_FULL_NAME, OWN_AGENT_NAME } from "../../../../shared/own-agent-name";

/**
 * Inline-help topics (bible §5.4): titles/bodies for HelpCard, rendered from
 * the `HELP_TOPICS` registry in `src/mainview/help.ts`. Bullet lists are one
 * key with "\n"-separated items. UI chrome strings for HelpSpot / help mode
 * live under `help.ui.*`.
 */
const help = {
	// ── UI chrome ──
	"help.ui.aboutSection": "Sobre esta seção",
	"help.ui.modeBanner": "Modo de ajuda — clique em qualquer zona destacada para saber o que ela faz",
	"help.ui.exitHint": "Esc para sair",
	"help.ui.runTour": "Me guie pela primeira tarefa",
	"help.ui.whatYouCanDo": "O que você pode fazer aqui",
	"help.ui.explainScreen": "Explicar esta tela…",
	"help.ui.openShortcuts": "Abrir atalhos de teclado",

	// ── Board columns (one topic per status) ──
	"help.board.column.todo.title": "A fazer",
	"help.board.column.todo.body":
		"Tarefas registradas, mas não iniciadas — sem worktree, sem agente, nada em execução ainda. Iniciar uma tarefa dá a ela um git worktree isolado e um terminal com o agente que você escolher.",
	"help.board.column.inProgress.title": "Agente trabalhando",
	"help.board.column.inProgress.body":
		"Um agente está trabalhando aqui agora. Cada tarefa vive no próprio git worktree e terminal tmux — clique no cartão para acompanhar ao vivo. Os cartões avançam sozinhos quando o agente termina ou faz uma pergunta.",
	"help.board.column.userQuestions.title": "Com dúvidas",
	"help.board.column.userQuestions.body":
		"O agente está bloqueado esperando por você: ele fez uma pergunta e aguarda. Abra a tarefa, responda no terminal e o cartão volta para Agente trabalhando sozinho. Tudo o que estiver aqui é um bloqueio — resolva primeiro.",
	"help.board.column.reviewByAi.title": "Revisão da IA",
	"help.board.column.reviewByAi.body":
		"O trabalho terminou e um segundo agente o revisa automaticamente. Você não precisa fazer nada — o cartão avança sozinho quando a revisão termina.",
	"help.board.column.reviewByUser.title": "Sua revisão",
	"help.board.column.reviewByUser.body":
		"O agente terminou e quer o seu veredito. Abra o diff pelo inspetor da tarefa, leia as mudanças e depois conclua a tarefa — ou devolva-a com comentários.",
	"help.board.column.reviewByColleague.title": "Revisão do PR",
	"help.board.column.reviewByColleague.body":
		"A tarefa aguarda a revisão de um colega no pull request. Acompanhe o selo do PR no cartão; conclua a tarefa quando o PR for integrado.",
	"help.board.column.completed.title": "Concluída",
	"help.board.column.completed.body":
		"Pronta e entregue. O worktree e o terminal da tarefa foram destruídos; as notas, o resumo e o registro da conversa continuam e seguem pesquisáveis.",
	"help.board.column.cancelled.title": "Cancelada",
	"help.board.column.cancelled.body":
		"Tarefas abandonadas. Como em Concluída, o worktree some — mas o registro (notas, resumo, histórico) é mantido para consulta futura.",

	// ── Board chrome ──
	"help.board.filterBar.title": "Busca e filtros",
	"help.board.filterBar.body":
		"Uma única caixa busca e filtra o quadro. Digite texto livre para buscar títulos e descrições por aproximação, ou filtre com tokens — priority:P0 label:\"Bug Fix\" agent:Codex status:review type:coordinator space:\"Client X\" epic:\"Payments v2\" children:1801 is:attention is:home is:hidden is:hibernated is:keepalive is:stalled has:port has:pr pr:open pr:merged pr:closed. Os chips de prioridade P0–P4, os chips de etiqueta e o menu do funil editam esses mesmos tokens, então digitar e clicar nunca discordam. O × limpa tudo. Gerencie etiquetas em Configurações do projeto → Etiquetas.",
	"help.board.priorityFilter.title": "Filtro de prioridade",
	"help.board.priorityFilter.body":
		"Toda tarefa tem uma prioridade de P0 (mais alta) a P4 (mais baixa, o padrão é P3). As colunas sempre ordenam por ela, então o trabalho mais importante fica no topo. Clique em um chip para mostrar só essa prioridade; arraste um cartão para outra faixa para repriorizá-lo.",
	"help.filters.dsl.title": "Busca e filtros",
	"help.filters.dsl.body":
		"Digite para buscar títulos e descrições por aproximação, ou filtre com tokens: priority:P0 label:\"Bug Fix\" agent:Codex status:review type:coordinator space:\"Client X\" epic:\"Payments v2\" children:1801 is:attention is:home is:hidden is:hibernated is:keepalive is:stalled has:port has:pr pr:open pr:merged pr:closed. Coloque aspas em valores com várias palavras. children:1801 (ou children:project/1801) mostra essa tarefa junto com as tarefas que ela criou. is:stalled encontra tarefas em andamento ou em revisão da IA sem mudança de status há 4 horas; pr:open/merged/closed correspondem ao estado do pull request atual. epic:\"Payments v2\" mostra as tarefas de um épico — clique no chip de épico de um cartão para adicioná-lo. Combine facetas (E); repita uma faceta para ampliar (OU). Os chips P0–P4, os chips de etiqueta e o funil editam esses mesmos tokens. Gerencie etiquetas em Configurações do projeto → Etiquetas.",
	"help.board.taskCard.title": "Cartão de tarefa",
	"help.board.taskCard.body":
		"Os pontos coloridos são variantes de agente em paralelo (cada uma no próprio worktree), o sino indica que o agente está chamando você, e o selo #123 é o PR da tarefa com o estado de CI e de revisão. Clique com o botão direito no cartão para ver todas as ações da tarefa.",

	// ── Dashboard ──
	"help.dashboard.projects.title": "Projetos",
	"help.dashboard.projects.body":
		"Cada projeto é um repositório git com o próprio quadro Kanban, etiquetas e scripts de ciclo de vida. Um quadro de Operações é um projeto virtual: as tarefas dele executam agentes em pastas gerenciadas, sem git.",
	"help.dashboard.statsEntry.title": "Estatísticas de produtividade",
	"help.dashboard.statsEntry.body":
		"Seu Velocity Cockpit — gráficos somente leitura de quanto você entrega: tarefas, linhas, velocidade, sequências. Ele celebra o progresso; não configura nada.",
	"help.dashboard.projectRow.title": "Linha do projeto",
	"help.dashboard.projectRow.body":
		"O número à direita é de agentes em execução agora. As linhas coloridas abaixo são tarefas esperando por você — dúvidas e revisões. Clique em uma para ir direto à tarefa.",
	"help.dashboard.spaces.title": "Espaços",
	"help.dashboard.spaces.body":
		"Um espaço agrupa projetos neste painel e nada mais: nunca move arquivos, nunca mexe em um quadro, e um projeto pode estar em vários. Clique em um espaço para filtrar a lista. O número ao lado de um espaço é quantos projetos há nele; o cabeçalho do grupo na lista acrescenta quantas tarefas desses projetos esperam por você. Arraste uma linha para reordenar; o menu ⋯ dela edita quais projetos pertencem ao espaço, renomeia ou exclui o agrupamento — os projetos em si ficam.",
	"help.dashboard.addProject.title": "Adicionar projeto",
	"help.dashboard.addProject.body":
		"Aponta o dev-3.0 para um repositório git nesta máquina — escolha uma pasta que você já tem, clone uma URL ou crie um repositório vazio. Adicionar não modifica nada nele. Cada tarefa do quadro resultante ganha a própria branch, pasta e terminal. A opção Operações cria um quadro sem git nenhum, para trabalho que não é código.",
	"help.dashboard.opsBoard.title": "O quadro de Operações",
	"help.dashboard.opsBoard.body":
		"Um quadro para trabalho que não gira em torno de um repositório: pesquisa, scripts avulsos, recados para um agente, qualquer coisa que você não saberia onde arquivar. As tarefas dele ganham uma pasta gerenciada em vez de um git worktree, então por padrão não há branch nem diff; escolha um repositório como pasta de trabalho, ou anexe um pela barra do Git, para ter o diff e a revisão — todo o resto, inclusive o agente e o terminal, funciona exatamente como em um quadro com git. Toda instalação começa com este, e você pode adicionar mais.",
	"help.dashboard.firstStart.title": "Primeiro início",
	"help.dashboard.firstStart.body":
		"Aparece em uma instalação nova até o primeiro trabalho rodar. Conecte uma IA que você paga, escolha uma pasta e diga o que quer: o dev3 abre um coordenador para essa pasta e executa o trabalho abaixo dele. Pular fecha esta tela, e o painel mantém o caminho de volta.",
	"help.dashboard.firstRun.title": "Primeiros passos",
	"help.dashboard.firstRun.body":
		"Aparece até você adicionar o primeiro repositório; depois é substituído pelo cartão de Estatísticas de produtividade. O caminho mais curto: adicione um projeto, abra o quadro dele, escreva uma tarefa em palavras simples e pressione Salvar e iniciar — isso lança um agente nela na hora.",

	// ── Task inspector ──
	"help.inspector.panel.title": "Inspetor da tarefa",
	"help.inspector.panel.body":
		"O centro de comando da tarefa ativa, organizado em quatro zonas: identidade da tarefa (superior esquerda), agentes e terminal (superior direita), branch e PR (inferior esquerda), execução e saídas (inferior direita).",
	"help.inspector.contextBar.title": "Identidade da tarefa",
	"help.inspector.contextBar.body":
		"Quem é esta tarefa: o status, as etiquetas e o selo do diff — clique no selo para abrir a revisão completa do diff. A chave de testes inclui ou exclui arquivos de teste das contagens do diff.",
	"help.inspector.sessionBar.title": "Sessão e agentes",
	"help.inspector.sessionBar.body":
		"Controle quem trabalha na tarefa: coloque um segundo agente na mesma sessão, solte um enxame de caçadores de bugs e divida, amplie ou reorganize painéis do tmux.",
	"help.task.completionStrip.title": "Pronta para concluir",
	"help.task.completionStrip.body": "A branch passou por merge, ou o agente diz que o trabalho acabou. Conclua quando não restar nada; até lá a faixa fica aqui esperando e não bloqueia nada. A engrenagem abre a configuração que interrompe as ofertas após merge.",
	"help.inspector.gitBar.title": "Git e PR",
	"help.inspector.gitBar.body":
		"Tudo o que envolve a branch: ver o diff, fazer rebase na branch base, fazer push, abrir um pull request, fazer merge. As operações do git rodam em um terminal visível, então você sempre vê o que acontece.",
	"help.inspector.runtimeBar.title": "Execução e acesso",
	"help.inspector.runtimeBar.body":
		"O que a tarefa produz e como chegar a isso: abrir o worktree no seu editor, executar scripts de pacote, iniciar ou parar o servidor de desenvolvimento, inspecionar portas e imagens compartilhadas.",
	"help.inspector.metadata.title": "Detalhes da tarefa",
	"help.inspector.metadata.body":
		"Identidade desta tarefa: a descrição (o prompt do agente), o caminho do worktree no disco — copie-o para dar cd lá você mesmo — e quando ela foi criada e mexida pela última vez.",
	"help.inspector.notes.title": "Notas",
	"help.inspector.notes.body":
		"Um rascunho durável para esta tarefa. As notas sobrevivem depois que a tarefa é concluída e o worktree é destruído, e agentes futuros podem pesquisá-las — então registre aqui decisões e descobertas suadas, não só lembretes.",

	// ── Diff viewer ──
	"help.diff.modes.title": "Modos do diff",
	"help.diff.modes.body":
		"Não commitado mostra o que o agente ainda não commitou. Branch mostra a branch inteira em relação à base. Sem push mostra commits que ainda não foram para o origin. Commits recentes mostra só o último commit — clique no ▾ para ver os últimos 2, 3, 5 ou 10 — limitado aos commits da própria branch.",
	"help.diff.review.title": "Revisão em linha",
	"help.diff.review.body":
		"Arraste pela margem de linhas para comentar um intervalo. Copiar coloca a revisão inteira na área de transferência como um único prompt; Enviar digita-a direto no agente — o último em que você deu foco quando vários estão rodando, ou então o painel em foco. Enviar agora, no editor, manda uma única observação imediatamente. Comentários enviados ficam marcados, nunca são apagados — limpe-os você mesmo com Redefinir. A revisão sobrevive a reinicializações por 3 dias.",
	"help.diff.filesAside.title": "Arquivos",
	"help.diff.filesAside.body":
		"Cada arquivo alterado com o progresso de leitura. Marque um arquivo ao revisá-lo — o contador sobe conforme você avança. Expanda ou recolha todos os arquivos, marque todos como lidos ou clique em um para ir até ele no diff.",
	"help.diff.githubReview.title": "Conversa do PR",
	"help.diff.githubReview.body":
		"Quando a tarefa tem um pull request, os threads de revisão dele no GitHub aparecem aqui e em linha no código — somente leitura. Alterne threads resolvidos, atualize ou abra qualquer comentário no GitHub. Envie um thread ao agente como prompt de correção; esta tela nunca escreve de volta no GitHub.",

	"help.diff.execConfig.title": "Arquivos que o dev3 executa",
	"help.diff.execConfig.body":
		"Um selo RUNS marca um arquivo alterado cujo conteúdo o dev3 ou o seu agente executa por conta própria: setup, scripts de dev e de cleanup e variáveis de ambiente do .dev3/config.json, comandos de servidor do .mcp.json, hooks do .claude. Uma única linha aqui pode executar qualquer coisa na sua máquina, então leia os comandos em vez de passar o olho no diff. Em uma tarefa marcada como código de outra pessoa, o dev3 ignora as versões desses arquivos daquela branch até você dizer o contrário.",

	// ── Settings sections ──
	"help.settings.agents.title": "Agentes",
	"help.settings.agents.body":
		"Os agentes de código que você inicia e suas predefinições. Cada configuração é uma receita de lançamento completa — modelo, modo, flags; cada tarefa escolhe uma ao iniciar. Arraste para reordenar o seletor.",
	"help.settings.appearance.title": "Aparência",
	"help.settings.appearance.body": "Modo simplificado, tema, idioma e zoom — como o app parece e se comporta.",
	"help.settings.tasks.title": "Tarefas e quadro",
	"help.settings.tasks.body":
		"Padrões de comportamento do quadro e das tarefas: onde um cartão solto cai na coluna, como as tarefas abrem, avisos de revisão e dicas de recursos.",
	"help.settings.notifications.title": "Notificações",
	"help.settings.notifications.body":
		"Escolha quando os eventos das tarefas chamam sua atenção e como este navegador ou dispositivo os entrega.",
	"help.settings.keyboard.title": "Teclado",
	"help.settings.keyboard.body":
		"Todos os atalhos do app em um só lugar. Clique nas teclas mostradas em uma linha e digite a combinação que quiser; se outro atalho já a usa, você é avisado de quem é antes de tomá-la. Cada atalho também tem uma segunda combinação opcional. Alguns ficam fixos — sequências de teclas como `g d`, a família ⌘1–9 de projetos, o seletor de tarefas de manter pressionado e o Esc — e cada um diz por quê.",
	"help.settings.terminal.title": "Terminal",
	"help.settings.terminal.body":
		"Como o terminal se comporta: velocidade de rolagem e redefinição do zoom. Também qual backend de terminal as tarefas NOVAS neste computador recebem — tmux (o padrão de hoje) ou o terminal nativo experimental; tarefas existentes nunca mudam. As teclas de atalho ficam em Teclado.",
	"help.settings.accounts.title": "Contas de agentes",
	"help.settings.accounts.body":
		"Entre em várias contas por agente (Claude Code, Codex), troque qual está ativa e gerencie perfis de chave de API.",
	"help.settings.system.title": "Sistema",
	"help.settings.system.body":
		"A engrenagem do app: o canal de atualização, manter a máquina acordada enquanto os agentes trabalham, confirmação ao sair, proxy e ferramentas de desenvolvedor.",
	"help.settings.workspace.title": "Espaço de trabalho",
	"help.settings.workspace.body":
		"Onde os worktrees das tarefas ficam no disco, quais editores e apps externos alimentam o abrir em e suas contas do GitHub.",
	"help.settings.devtools.title": "Ferramentas de desenvolvedor",
	"help.settings.devtools.body": "Predefinições de mapa de teclas do terminal e o status da instalação da CLI do dev3.",
	"help.settings.rateLimits.title": "Acompanhamento de limites de uso",
	"help.settings.rateLimits.body":
		`Mostra no cabeçalho o uso ao vivo dos limites do Claude/Codex, e os de uma assinatura do Claude nos chats do ${OWN_AGENT_FULL_NAME["pt-BR"]}, para você ver um limite chegando antes que ele trave seus agentes. A porcentagem fica amarela perto do teto; desligue se não quiser o indicador.`,
	"help.settings.pxpipe.title": "Proxy que economiza tokens",
	"help.settings.pxpipe.body":
		"Um proxy local experimental (pxpipe) que renderiza contexto volumoso como imagens para reduzir tokens de entrada — muitas vezes cerca de 2× mais barato, um pouco mais lento. Desligado por padrão; ativá-lo libera a predefinição \"Fable 5 (cost trick)\".",
	"help.settings.advancedExperience.title": "Experiência avançada",
	"help.settings.advancedExperience.body":
		"Comportamentos beta que valem a pena, mas não estão terminados, então cada item diz se vem ligado por padrão e você pode desligá-lo por recurso. A reordenação da direita para a esquerda é o primeiro e vem ligado: os painéis do terminal exibem hebraico e árabe na ordem de leitura, em vez de invertidos. É uma camada só de exibição sobre um motor de terminal que ainda não tem suporte próprio a escrita da direita para a esquerda, então a seleção com o mouse e o hover em links nessas linhas ainda seguem a ordem original.",

	// ── Project settings (tabs) ──
	"help.projectSettings.board.title": "Configuração do quadro",
	"help.projectSettings.board.body":
		"Configuração do quadro deste projeto: as colunas Kanban personalizadas por onde as tarefas podem passar e as etiquetas com que você pode marcá-las.",
	"help.projectSettings.project.title": "Configuração do projeto",
	"help.projectSettings.project.body":
		"Configurações do repositório todo: os scripts de setup / dev / cleanup, a branch base padrão, a conta do GitHub e se a revisão da IA roda automaticamente.",
	"help.projectSettings.worktree.title": "Configuração do worktree",
	"help.projectSettings.worktree.body":
		"Como os worktrees das tarefas são montados a partir deste repositório — caminhos de sparse-checkout e quais arquivos extras são copiados — para que cada agente receba exatamente a árvore de trabalho de que precisa.",
	"help.projectSettings.automations.title": "Automações",
	"help.projectSettings.automations.body":
		"Execuções agendadas de agentes neste projeto. Crie, ative, execute agora ou inspecione o histórico de execuções de cada automação; cada disparo vira uma tarefa comum no quadro.",

	// ── Stats ──
	"help.stats.overview.title": "Velocity Cockpit",
	"help.stats.overview.body":
		"Prova somente leitura da sua velocidade de entrega. Medidores e gráficos mudam de escopo com a chave de intervalo; percorra períodos passados com as setas. As contagens de linhas começam no dia em que o acompanhamento foi lançado — sem histórico inventado.",
	"help.stats.modelConfiguration.title": "Mix de configurações de modelo",
	"help.stats.modelConfiguration.body":
		"Este gráfico de rosca somente leitura mostra quais predefinições de lançamento produziram as tarefas entregues. As configurações mantêm os nomes completos, então Auto Opus, Sonnet, níveis de esforço e outros modos continuam distinguíveis.",

	// ── Modals ──
	"help.modal.createTask.title": "Criando uma tarefa",
	"help.modal.createTask.body":
		"A descrição vira o prompt do agente. Salvar deixa a tarefa em A fazer para depois; Executar inicia um agente nela imediatamente; Tarefa avulsa abre um terminal onde você explica o objetivo de forma interativa.",
	"help.modal.launchVariants.title": "Variantes",
	"help.modal.launchVariants.body":
		"N variantes significa N agentes independentes resolvendo a mesma tarefa em paralelo, cada um no próprio worktree e branch. Compare os resultados e fique com o melhor — o resto é cancelado.",
	"help.modal.addProject.title": "Adicionar um projeto",
	"help.modal.addProject.body":
		"Aponte o dev3 para um repositório git local, clone um remoto primeiro ou crie um quadro de Operações — um projeto virtual cujas tarefas executam agentes em pastas gerenciadas, sem git. Desligue Fluxo Git para adicionar qualquer pasta cujas tarefas rodam diretamente nela. Ative Configurar automaticamente para salvar em .dev3/config.local.json os comandos de instalação e de dev que o dev3 encontrar.",
	"help.modal.importConversations.title": "Importar conversas",
	"help.modal.importConversations.body":
		"Conversas do Claude Code e do Codex que rodaram na pasta deste projeto fora do dev3 viram tarefas comuns: um título, um relato da conversa como descrição e a etiqueta `imported`. O Claude dá nome às próprias conversas; uma do Codex recebe o nome do primeiro pedido. O trabalho da última semana mantém um worktree; o mais antigo vai para Concluída.",
	"help.modal.spawnAgent.title": "Iniciar um agente",
	"help.modal.spawnAgent.body":
		`Os agentes compartilham a árvore de trabalho. Agentes de terminal abrem em um painel. Escolha o ${OWN_AGENT_FULL_NAME["pt-BR"]}, para abrir um chat em outra aba.`,
	"help.modal.migrateToDev3.title": `Migrar para o ${OWN_AGENT_NAME}`,
	"help.modal.migrateToDev3.body":
		`O coordenador mantém o cartão, o worktree e o terminal. O ${OWN_AGENT_FULL_NAME["pt-BR"]}, resume esta conversa em uma aba de chat, que vira a principal quando o resumo fica pronto e continua uma vez. Pare você mesmo o agente do terminal quando não precisar mais dele.`,
	"help.modal.taskDetail.title": "Detalhes da tarefa",
	"help.modal.taskDetail.body":
		"Edite tudo sobre a tarefa: título, descrição (o prompt do agente), etiquetas, prioridade e status. A linha do backend de terminal substitui tmux/nativo no próximo lançamento desta tarefa e fica travada enquanto o terminal dela está ativo.",
	"help.modal.automation.title": "Automação",
	"help.modal.automation.body":
		"Um agendamento que dispara um agente em uma cadência recorrente. Escolha a cadência, o fuso horário, o prompt e o agente — cada execução cria uma tarefa comum no quadro.",
	"help.modal.scheduleMessage.title": "Enviar mensagem ao agente",
	"help.modal.scheduleMessage.body":
		"Escreva para o agente ativo fora do terminal dele, para que nada digitado no painel possa enviá-la. O texto é salvo automaticamente como rascunho da tarefa; mantenha-o como nota (Agora não), envie agora, quando o agente parar ou em outro horário (opcionalmente para um painel tmux escolhido).",
	"help.modal.bugHunters.title": "Caçadores de bugs",
	"help.modal.bugHunters.body":
		"Solte um enxame de agentes em paralelo sobre o código desta tarefa, cada um caçando bugs de um ângulo diferente no próprio worktree. Escolha quantos e qual agente; os achados voltam para você fazer a triagem.",

	// ── Viewers & workspace ──
	"help.viewer.images.title": "Imagens compartilhadas",
	"help.viewer.images.body":
		"Capturas de tela e renderizações que um agente trouxe com `dev3 show-image` ou mostrou em uma resposta do chat do dev3, as mais novas primeiro. Percorra o histórico, baixe uma imagem (também com o botão direito), copie o caminho dela ou mostre o arquivo original no disco. Dê zoom com os botões sobre a imagem, + e - (0 redefine), uma pinça ou Ctrl/⌘ + roda, também enquanto você anota; com Anotar desligado, cada clique duplo aproxima mais. Vídeo e áudio compartilhados com `dev3 show-media` tocam no lugar: nada começa sozinho. Um vídeo ganha controles próprios: avanço quadro a quadro (, e .), velocidade de 0,25× a 2× (< e >) e Comentar (C), que fixa uma nota no momento pausado; marcadores na linha do tempo voltam até ele, e Enviar entrega todos ao agente com seus tempos. A faixa Anotar acima da imagem vem ligada por padrão (M alterna): em uma imagem ou um quadro pausado, coloque marcadores numerados — um ponto (P), uma caixa (B), uma elipse (E), uma seta (A) ou um contorno à mão livre (D, [ e ] para a espessura), com Shift um quadrado ou um círculo; ⌘Z (Ctrl+Z) desfaz o último — e refira-se a eles como #1, #2 no comentário; o agente recebe uma cópia da imagem com eles desenhados. Um par compartilhado com `--vs` é uma única miniatura A|B que abre em comparação; V compara quaisquer duas versões, e os seletores A e B acima da imagem são a forma de trocar um lado. Um modelo 3D também abre aqui: arraste para girar, com o botão direito para mover, role ou use a pinça para o zoom, e o cubo no canto vira para uma face, aresta ou vértice (1 a 6 para as vistas principais, Z ajusta, 0 redefine). Acima ficam os modos de superfície e os mapas isolados; Cena tem a luz e o fundo, e Detalhes, os números. Com as anotações ativadas, um ponto fica preso à superfície do modelo e gira com ele, e as outras ferramentas desenham sobre a vista atual; clicar em um comentário traz a vista dele de volta.",
	"help.viewer.artifact.title": "Artefato",
	"help.viewer.artifact.body":
		"Um relatório HTML interativo que um agente criou com `dev3 show-artifact`, isolado em sandbox e aberto como popup sobre a tarefa — do mesmo jeito que as imagens. Vá para tela cheia, percorra artefatos anteriores ou baixe-o como HTML (ou ZIP quando ele inclui imagens). Escape fecha.",
	"help.workspace.topics.title": "Tópicos",
	"help.workspace.topics.body":
		"O que ainda está em aberto entre você e o coordenador, um cartão por assunto. Para você reúne o que espera por você, Em andamento o que o coordenador ainda lhe deve e Arquivo o que já terminou. Uma opção escolhida responde à pergunta; só o texto apenas a discute. Um clique na tarefa no cabeçalho do cartão a abre.",

	// ── Terminal ──
	"help.terminal.quickShell.title": "Shell do projeto",
	"help.terminal.quickShell.body":
		"Um terminal no nível do projeto, sem git worktree — para comandos rápidos que não são uma tarefa. Nada aqui é acompanhado no quadro nem ligado a uma branch, ao contrário de um terminal de tarefa.",
	"help.terminal.task.title": "O terminal do agente",
	"help.terminal.task.body":
		"Este é um shell de verdade dentro de uma sessão tmux, rodando no worktree próprio desta tarefa — então o que o agente digita aqui não alcança suas outras branches. A barra na parte de baixo é o tmux: cada item numerado é uma janela, e o da direita é o nome da sessão desta tarefa. O agente continua rodando quando você sai desta tela ou fecha o app; quem o mantém é a sessão, não a janela que você está olhando. Selecione texto para copiá-lo — sem precisar de ⌘C.",

	// ── Header / sidebar ──
	"help.header.utilities.title": "Utilitários do app",
	"help.header.utilities.body":
		"Ferramentas do app todo: a xícara de café mantém a máquina acordada enquanto os agentes rodam, o ícone de terminal gerencia sessões tmux e o selo de commit traz commits novos da branch principal.",
	"help.header.rateLimits.title": "Limites de uso dos agentes",
	"help.header.rateLimits.body":
		"Uso ao vivo, da conta toda, do limite de uso do seu agente. A porcentagem fica amarela aos 80% e vermelha aos 95%, para você ver um limite chegando antes que ele trave seus agentes. Alterne em Configurações → Agentes.",
	"help.header.tmuxSessions.title": "Sessões tmux",
	"help.header.tmuxSessions.body":
		"Todas as sessões tmux que o dev3 está rodando, de todas as tarefas. Copie um comando de attach para abrir uma no seu próprio terminal, ou encerre uma sessão obsoleta para liberá-la.",
	"help.sidebar.activeTasks.title": "Tarefas ativas",
	"help.sidebar.activeTasks.body":
		"Toda tarefa com um agente ativo, de todos os projetos. Clique para ir até ela; passe o mouse para ver uma prévia ao vivo do terminal.",

	// ── Form fields ──
	"help.field.taskBranch.title": "Por que esta branch?",
	"help.field.taskBranch.body":
		"Tarefas novas partem da branch atualmente em checkout do projeto quando ela não é a branch base — assim tarefas pequenas se empilham sobre uma funcionalidade grande que você está construindo. Limpe o campo para voltar à branch base padrão do projeto.",
	"help.field.streamerMode.title": "Ocultar informações privadas na transmissão",
	"help.field.streamerMode.body":
		"Quando ligado, valores que identificam você — e-mails e nomes de contas, organizações, caminhos da pasta pessoal, URLs de túnel e o QR code de acesso remoto — ficam desfocados em toda a interface. O conteúdo do terminal NÃO é mascarado: os painéis mostram tudo o que os agentes imprimem. Alterne rapidamente pela paleta de comandos ⇧⌘P.",
	"help.header.agentTraffic.title": "Tráfego de agentes: veja seus agentes se comunicando",
	"help.header.agentTraffic.body": "Selecione o ícone roxo de mensagem para abrir o tráfego ao vivo, ou pressione ⇧⌘M. Ele começa com as últimas 24 horas; o selo conta as mensagens não lidas.",
	"help.traffic.log.title": "Explore o tráfego de agentes ao vivo",
	"help.traffic.log.body": "Escolha uma apresentação à esquerda: o Experimento 2 desenha cartões de tarefa ligados a quem eles enviaram mensagens, o Experimento 1 leva você a voar por uma órbita 3D. Selecione uma tarefa ou mensagem para inspecionar o status de entrega; dê duplo clique em uma tarefa para abri-la. A linha do tempo filtra mensagens; as colunas de tarefas continuam atuais.",
	"help.header.memory.title": "O indicador de memória mostra o que SOBROU",
	"help.header.memory.body": `O número é a memória livre, não a usada — passe o mouse para ver quem realmente levou o resto. O próprio app, o motor do ${OWN_AGENT_FULL_NAME["pt-BR"]}, e cada tarefa têm uma linha própria, ao lado de tudo o mais que está rodando.`,
	"help.header.systemLoad.title": "Os indicadores de CPU e disco significam que está ficando apertado",
	"help.header.systemLoad.body": "Eles só aparecem enquanto a carga da CPU ou o espaço livre em disco ultrapassa os seus limites (Configurações → Sistema) e depois somem. Passe o mouse em um para ver quem o está usando.",
	"help.header.connectionQuality.title": "Quão lenta está esta conexão",
	"help.header.connectionQuality.body":
		"Só quando você vê o dev3 de outro dispositivo: o tempo de ida e volta de uma requisição real pela mesma conexão que o app usa. Ele aparece aqui quando o link deixa de ser rápido e, fora isso, fica esperando neste menu. Passe o mouse para ver quanto da espera foi gasto no seu computador e quanto na rede.",
	"help.sidebar.scope.title": "Quais projetos a lista cobre",
	"help.sidebar.scope.body":
		"Três ícones, três tamanhos de lista. A pasta mostra só as tarefas deste projeto. O anel mostra todos os projetos do mesmo espaço e fica riscado quando este projeto não está em nenhum. O globo mostra todas as tarefas da máquina, que é como você encontra trabalho que deixou rodando em outro lugar.",
	"help.sidebar.view.title": "Como esta lista é exibida",
	"help.sidebar.view.body":
		"Exibir reúne as opções desta lista. \"Aninhar tarefas filhas\" coloca uma tarefa abaixo da que a criou. A família fica no nível do seu membro mais urgente, então uma filha que precisa de você nunca fica enterrada, e a linha com a seta sob uma tarefa mãe recolhe as filhas. Se a mãe terminou ou foi filtrada, a filha vai para o ancestral mais próximo da lista. \"Mostrar tarefas ocultas\" traz de volta as tarefas que você ocultou, as hibernadas e as sem agente, esmaecidas e marcadas. Uma tarefa oculta continua trabalhando, continua notificando e continua no quadro; um ponto vermelho em Exibir significa que uma delas está chamando você. Os tokens is:hidden e is:hibernated do funil fazem o mesmo pelo filtro.",
	"help.tips.card.title": "Você sabia?",
	"help.tips.card.body":
		"Uma dica curta por vez sobre algo que o dev3 faz e que nenhum botão da tela anuncia — um atalho, um arrastar, um comando da CLI. Dispense e ela nunca volta; há uma chave em Configurações se você preferir não ver nenhuma.",
} as const;

export default help;
