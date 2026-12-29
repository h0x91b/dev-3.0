import { OWN_AGENT_FULL_NAME } from "../../../../shared/own-agent-name";

// Rich tooltip details (`ttip.*`) — the second, explanatory tier of the
// Tooltip primitive. The first line (content) says WHAT the control is; these
// strings explain WHY it exists and what happens when you use it.
export const tooltips = {
	// Global header
	"ttip.header.navBack":
		"O histórico de navegação funciona como o de um navegador: cada quadro, tarefa e tela de configurações que você visita vira um passo para voltar.",
	"ttip.header.navForward": "Volta para a tela de onde você acabou de recuar. O histórico mantém suas telas recentes em ordem.",
	"ttip.header.switchProject": "Vá direto para o quadro de outro projeto sem passar pelo painel.",
	"ttip.header.switchVariant": "Esta tarefa roda várias variantes — pule para outra tentativa sem sair da tela (também ⇧⌘[ / ⇧⌘]).",
	"ttip.header.updateReady": "Uma nova versão foi baixada e está pronta. Clique para reiniciar o app e aplicá-la.",
	"ttip.header.quickShell":
		"Um terminal descartável para comandos rápidos e avulsos. Roda como uma tarefa temporária no quadro Operações, então nada toca nos worktrees do seu projeto.",
	"ttip.header.projectTerminal": "Um terminal na pasta raiz deste projeto — a árvore de trabalho principal, não o worktree de uma tarefa.",
	"ttip.header.remoteAccess":
		"Sirva este app para o celular ou outro navegador por um túnel seguro. Acompanhe os agentes e responda às perguntas deles de qualquer lugar.",
	"ttip.header.stats": "Tarefas concluídas, linhas alteradas e velocidade dos agentes ao longo do tempo — por projeto e no geral.",
	"ttip.header.github": "Abre o repositório deste projeto no GitHub, no navegador.",
	"ttip.header.reportBug": "Algo no dev-3.0 se comporta mal? Abra uma issue no GitHub direto daqui.",
	"ttip.header.changelog": "As novidades do dev-3.0 — recursos e correções agrupados por dia de lançamento.",
	"ttip.header.moreActions": "As ações que não cabem na barra de ferramentas nesta largura de janela ficam aqui.",
	"ttip.header.tmuxSessions": "Sessões tmux do dev3 de longa duração nesta máquina. Clique para ver, anexar ou encerrar.",
	"ttip.header.projectSettings":
		"Tudo no nível do projeto: scripts de ciclo de vida, branch base, alocação de portas, colunas personalizadas, revisão por IA.",
	"ttip.header.globalSettings": "Preferências do app inteiro: agentes, aparência, comportamento, idioma e integrações.",
	"ttip.header.helpMode":
		"Ativa o modo de ajuda: cada zona da tela atual ganha um selo (i) — clique em um para saber o que aquela área faz e como usá-la.",

	// Task card
	"ttip.task.openPR": "Mostra o estado do pull request num relance — aberto, mesclado ou fechado. Clique para ver no GitHub.",
	"ttip.task.reviewedPr": "O pull request que esta tarefa revisa. Clique para abrir no GitHub.",
	"ttip.task.ci": "Status do CI do pull request desta tarefa, ao vivo. Clique para abrir as verificações no GitHub.",
	"ttip.task.review": "Estado da revisão do pull request — aprovado, com alterações solicitadas ou ainda aguardando um revisor.",
	"ttip.task.showDescription": "Leia a descrição completa da tarefa sem abri-la.",
	"ttip.task.nativeBackendMark": "O terminal desta tarefa roda no backend nativo em vez do tmux. Isso não diz se há um terminal em execução agora.",
	"ttip.task.foreignCodeMark": "Esta tarefa trata de código que você não escreveu, então o dev3 ignora os scripts de setup, dev e limpeza desta branch, as variáveis de ambiente e a confiança do agente dela, e usa a configuração do próprio projeto. Nada aqui é somente leitura — você ainda pode editar, fazer commit e push.",
	"ttip.infoPanel.diffExecConfig": "O dev3 ou seu agente executa comandos deste arquivo por conta própria. Leia os comandos, não só o diff.",
	"ttip.task.cancel":
		"Para o agente e remove o worktree da tarefa (depois de rodar o script de limpeza). O cartão vai para Cancelada.",
	"ttip.task.delete": "Remove esta tarefa cancelada do quadro de vez.",
	"ttip.task.watch":
		"Isso muda só esta tarefa. Para acompanhar automaticamente toda tarefa nova, ative a configuração “Acompanhar tarefas por padrão”.",
	"ttip.task.manualCompletion":
		"Quem decide que esta tarefa terminou: o dev3 sugere depois de um merge, você a conclui por conta própria, ou o agente a conclui sem diálogo de aprovação. Clique para escolher.",
	"ttip.task.siblings":
		"Abra o resumo das tarefas irmãs para comparar títulos e status das variantes e pular para qualquer variante ativa.",
	"ttip.task.devOpen":
		"O servidor de desenvolvimento da tarefa está ativo em {ports}. Abre a menor porta no navegador.",
	"ttip.task.devStarting":
		"O servidor de desenvolvimento foi iniciado, mas ainda não há nada escutando.",
	"ttip.task.devConflict":
		"Outro processo já ocupa {ports}. O script de dev vai falhar ao se conectar até que a porta seja liberada.",
	"ttip.task.devStop":
		"Encerra o servidor de desenvolvimento desta tarefa. Nada se perde — ele reinicia com um clique.",
	"ttip.task.ports":
		"Portas de rede alocadas para esta tarefa. Cada tarefa tem as suas, então servidores de desenvolvimento em paralelo nunca colidem.",
	"ttip.task.run": "Cria o worktree do git, abre o terminal e inicia o agente nesta tarefa.",
	"ttip.task.addVariant":
		"Inicia mais um agente na mesma tarefa, em um worktree próprio. As variantes exploram de forma independente — compare os resultados e fique com a melhor.",

	// Task info panel
	"ttip.infoPanel.includeTests":
		"Desativado, os arquivos de teste ficam fora da visualização do diff e dos contadores +/− — você vê só o impacto no código de produção.",
	"ttip.infoPanel.changesSummaryUncommitted": "Os números +/− contam as linhas ainda sem commit: staged, unstaged e arquivos novos. À frente / atrás conta commits em relação a {branch}. O contador de arquivos acima considera só o trabalho já commitado.",
	"ttip.infoPanel.changesSummaryUncommittedOnly": "Os números +/− contam as linhas ainda sem commit: staged, unstaged e arquivos novos. Ainda não há commits nesta branch.",
	"ttip.infoPanel.changesSummaryBranch": "À frente / atrás conta commits em relação a {branch}. A árvore de trabalho está limpa, então isto abre o diff da branch commitada.",
	"ttip.infoPanel.showDiff": "As alterações commitadas deste arquivo na branch, comparadas com a branch base.",
	"ttip.infoPanel.spawnAgent":
		`Os agentes compartilham a árvore de trabalho. Agentes de terminal abrem em um painel. Escolha o ${OWN_AGENT_FULL_NAME["pt-BR"]}, para abrir um chat em outra aba.`,
	"ttip.infoPanel.spawnAgentDev3":
		`Os agentes compartilham a árvore de trabalho. Agentes de terminal abrem em uma aba de terminal ao lado do ${OWN_AGENT_FULL_NAME["pt-BR"]}, que continua sendo o principal.`,
	"ttip.infoPanel.bugHunters":
		"Inicia vários agentes somente leitura que vasculham este worktree em busca de bugs, em paralelo, e relatam o que acharem. Eles não podem modificar arquivos.",
	"ttip.infoPanel.worktreeConfig": "Substituições por tarefa de como este worktree é configurado.",
	"ttip.infoPanel.copyBranch": "A barra corta nomes de branch longos — clique para copiar o nome completo para a área de transferência.",
	"ttip.infoPanel.copyPath": "Copia o caminho absoluto do worktree git desta tarefa — cole em qualquer terminal ou editor.",
	"ttip.infoPanel.actions": "Todas as ações da tarefa em uma folha: git, scripts, servidor de desenvolvimento, abrir em e mais.",
	"ttip.infoPanel.fullScreen": "O terminal ocupa a janela inteira. Pressione de novo para voltar. Atalhos: {shortcuts}.",
	"ttip.infoPanel.expand": "Abre o painel de informações completo: ações do git, scripts, servidor de desenvolvimento e controles de execução.",
	"ttip.infoPanel.collapse": "Reduz o painel de informações de volta a uma única linha compacta.",
	"ttip.infoPanel.showPanel": "Traz de volta o painel Tarefas ativas ao lado do terminal.",

	// Active tasks sidebar
	"ttip.sidebar.scopeProject": "Mostra só as tarefas ativas deste projeto.",
	"ttip.sidebar.view": "Escolha como esta lista é exibida.",
	"ttip.sidebar.scopeGlobal": "Mostra as tarefas ativas de todos os projetos — os cartões ganham um selo do projeto.",
	"ttip.sidebar.scopeSpace": "Tarefas de todos os projetos que dividem um espaço com este.",
	"ttip.sidebar.scopeSpaceDisabled": "Este projeto não está em nenhum espaço, então não há nada mais amplo para mostrar. Adicione-o a um em Configurações do projeto, ou pelo botão Espaços… na linha dele no Painel.",
	"ttip.sidebar.hide": "O terminal ocupa a largura toda. Traga o painel de volta com o mesmo ícone no canto superior direito da barra de ferramentas da tarefa.",
	"ttip.filter.funnel": "Filtre a lista por prioridade, status, etiquetas ou agente. Os valores marcados viram tokens no campo de busca.",

	// tmux pane controls
	"ttip.tmux.splitH": "tmux: divide o painel atual em dois, empilhados — o novo painel abre abaixo do ativo.",
	"ttip.tmux.splitV":
		"tmux: divide o painel atual em dois, lado a lado. Rode um shell, um tail de log ou uma segunda ferramenta ao lado do agente.",
	"ttip.tmux.nextLayout": "O agente principal fica na metade esquerda e os demais painéis da direita alternam a disposição: linhas, colunas, grade.",
	"ttip.tmux.zoom":
		"tmux: maximiza temporariamente o painel ativo para a janela inteira. Pressione de novo para restaurar o layout — nada é fechado.",
	"ttip.tmux.closePane":
		"tmux: fecha um painel e encerra tudo o que roda dentro dele. Um seletor abre antes, para você escolher exatamente qual painel morre.",
	"ttip.tmux.closeWindow":
		"tmux: fecha a janela (aba) que você está vendo e tudo o que roda nela. As outras janelas ficam; a última não pode ser fechada.",

	// Git bar
	"ttip.infoPanel.branchChip":
		"A branch git da tarefa. Clique para ver o nome completo e copiar com um clique: a branch, o caminho do worktree e um comando de checkout pronto.",
	"ttip.git.commit":
		"Passa o commit para o agente no terminal da tarefa: ele revisa as alterações, faz o stage e escreve a mensagem. Nada é enviado por push.",
	"ttip.git.rebase": "Reaplica os commits desta tarefa sobre a branch base mais recente. Mantém o diff honesto e revela conflitos cedo.",
	"ttip.git.push": "Publica a branch da tarefa no remoto. O primeiro push cria a branch remota.",
	"ttip.git.createPR": "Abre um pull request a partir da branch desta tarefa. O selo do cartão passa a acompanhar o CI e o estado da revisão.",
	"ttip.git.autoMerge": "O GitHub mescla o pull request automaticamente quando as verificações passam e as revisões exigidas chegam.",
	"ttip.git.merge": "Mescla a branch desta tarefa na branch base.",
	"ttip.git.refresh": "Reverifica a branch agora: contagem à frente/atrás, PR, CI e estado da revisão.",

	// Open in / files
	"ttip.openIn.menu": "Abra o worktree desta tarefa no editor, no terminal, no gerenciador de arquivos ou no GitHub.",
	"ttip.openIn.fileBrowser": "Mostra os arquivos do worktree em um painel lateral. Fixe-o ou deixe ocultar sozinho.",

	// Scripts / dev server / ports / images
	"ttip.scripts.run": "Executa um script do package.json ou alvo do Makefile deste worktree em um painel tmux, para você acompanhar a saída ao vivo.",
	"ttip.scripts.runHeadless": "Roda em segundo plano um script do package.json ou um alvo do Makefile deste worktree; a saída aparece na aba Saída.",
	"ttip.devServer":
		"Inicia o script de dev do projeto em uma janela tmux própria, nas portas alocadas para esta tarefa — tarefas em paralelo nunca disputam uma porta.",
	"ttip.devServerHeadless": "Inicia em segundo plano o script de dev do projeto, nas portas reservadas para esta tarefa; a saída aparece na aba Saída.",
	"ttip.devServerRemoteWarning":
		"Modo remoto: o servidor de desenvolvimento é ajustado para uso local e ainda é experimental aqui — pode falhar ao iniciar ou se comportar de forma estranha pelo túnel. Use por sua conta e risco enquanto seguimos aprimorando.",
	"ttip.sharedImages": "Capturas de tela, imagens de QA e diagramas que o agente compartilhou com você nesta tarefa. Clique para vê-los.",
	"ttip.sharedArtifacts": "Relatórios HTML interativos que o agente compartilhou nesta tarefa. Clique para abrir o espaço de artefatos.",
	"ttip.ports.copyUrl": "Copia a URL pública do túnel para esta porta — compartilhe ou abra em outro dispositivo.",
	"ttip.ports.section": "Portas em que esta tarefa escuta: abra no navegador ou exponha pelo túnel remoto.",
	"ttip.ports.remoteWarning":
		"Beta no acesso remoto: os túneis de porta ainda são instáveis pelo transporte do navegador — expor ou alcançar uma porta pode falhar ou cair. Use por sua conta e risco enquanto seguimos aprimorando.",
};
