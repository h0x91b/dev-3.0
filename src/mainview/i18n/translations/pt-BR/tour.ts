/** Guided-tour copy. One card at a time: the title names the control, the body
 *  says what pressing it does. See `mainview/tour.ts`. */
const tour = {
	"tour.next": "Próximo",
	"tour.doIt": "Fazer",
	"tour.waiting": "Sua vez — escolha algo acima e eu acompanho.",
	"tour.pending": "Aguardando o agente. Leva o tempo que o trabalho levar.",
	"tour.exit": "Sair do passo a passo",
	"tour.lost.title": "Perdi o fio da meada",
	"tour.lost.body": "Nada do que este passo a passo apontava está mais na tela. Saia dele — você pode reiniciar a qualquer momento em Explicar esta tela.",
	"tour.back": "Voltar",
	"tour.finish": "Pronto",
	"tour.skip": "Vou explorar por conta própria",

	"tour.firstTask.title": "Sua primeira tarefa, do início ao fim",
	"tour.firstTask.newTask.title": "Comece por Nova tarefa",
	"tour.firstTask.newTask.body":
		"Toda tarefa começa aqui. Pressione e o dev-3.0 preenche o prompt para você — uma mudança pequena e visível para fazer neste repositório.",
	"tour.firstTask.prompt.title": "Isto é o que o agente recebe",
	"tour.firstTask.prompt.body":
		"O prompt já está escrito: este repositório serve uma página com um botão verde, e o agente é instruído a deixá-lo azul e mostrar o antes e o depois. O resto deste formulário é opcional.",
	"tour.firstTask.start.title": "Salvar guarda, Salvar e iniciar executa",
	"tour.firstTask.start.body":
		"O botão azul só salva a tarefa no quadro. O verde também cria uma branch própria para ela e inicia um agente.",
	"tour.firstTask.launch.title": "Quem faz o trabalho",
	"tour.firstTask.launch.body":
		"Escolha um agente e quanta liberdade ele tem. Adicione uma segunda linha e dois agentes resolvem a mesma tarefa separadamente, para você comparar e ficar com um. Pressione Iniciar, embaixo, quando estiver satisfeito. No sandbox ele começa em um modo que nunca para para pedir permissão — isto é uma lição, não o seu repositório.",
	"tour.firstTask.openTask.title": "Abra a tarefa",
	"tour.firstTask.openTask.body":
		"A tarefa saiu de A fazer e já tem a própria branch — pode estar trabalhando ou já fazendo uma pergunta. Clique no cartão para acompanhar; iniciar não leva você até lá sozinho, assim um quadro inteiro de agentes continua a uma tela de distância.",
	"tour.firstTask.terminal.title": "O agente trabalha aqui",
	"tour.firstTask.terminal.body":
		"Um terminal de verdade em uma cópia do repositório que pertence só a esta tarefa. Você pode digitar nele — é uma conversa, não uma barra de progresso.",
	"tour.firstTask.devServer.title": "Rode a página enquanto ele trabalha",
	"tour.firstTask.devServer.body":
		"Isto inicia o servidor do próprio sandbox em uma porta que o dev-3.0 reserva para esta tarefa, para você abrir a página no navegador e ver a mudança acontecer. Pressione play e volte aqui.",
	"tour.firstTask.artifact.title": "O relatório do próprio agente",
	"tour.firstTask.artifact.body":
		"Os agentes podem publicar uma página própria — aqui está ela, aberta sobre a tarefa. Feche e o terminal está exatamente onde você deixou; o relatório fica com a tarefa, então dá para reabri-lo depois.",
	"tour.firstTask.review.title": "Leia antes de ficar com a mudança",
	"tour.firstTask.review.body":
		"Esta linha mostra a branch e o que mudou nela. Abra o diff e só faça o merge quando gostar do que viu.",
	"tour.firstTask.merge.title": "Fique com a mudança",
	"tour.firstTask.merge.body":
		"Merge devolve a branch para a main. Nos seus repositórios, é o momento em que você decide que o trabalho valeu a pena. O Merge acende assim que o agente faz commit do trabalho — até lá, este botão fica esmaecido.",
	"tour.firstTask.complete.title": "E isso encerra a tarefa",
	"tour.firstTask.complete.body":
		"O dev-3.0 viu o merge e pergunta se a tarefa terminou. Pressione Concluir tarefa — a cópia do repositório em que ele trabalhou é limpa e o quadro fica livre. Esse é o ciclo todo.",
} as const;

export default tour;
