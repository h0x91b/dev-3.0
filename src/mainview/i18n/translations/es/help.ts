import { OWN_AGENT_FULL_NAME, OWN_AGENT_NAME } from "../../../../shared/own-agent-name";

const help = {
	// ── UI chrome ──
	"help.ui.aboutSection": "Acerca de esta sección",
	"help.ui.modeBanner": "Modo ayuda — haz clic en cualquier zona resaltada para saber qué hace",
	"help.ui.exitHint": "Esc para salir",
	"help.ui.runTour": "Guíame en la primera tarea",
	"help.ui.whatYouCanDo": "Qué puedes hacer aquí",
	"help.ui.explainScreen": "Explicar esta pantalla…",
	"help.ui.openShortcuts": "Abrir atajos de teclado",

	// ── Board columns ──
	"help.board.column.todo.title": "Por hacer",
	"help.board.column.todo.body":
		"Tareas anotadas pero sin iniciar — sin worktree, sin agente, nada se ejecuta todavía. Al iniciar una tarea recibe un git worktree aislado y una terminal con el agente que elijas.",
	"help.board.column.inProgress.title": "En curso",
	"help.board.column.inProgress.body":
		"Un agente está trabajando activamente aquí. Cada tarea vive en su propio git worktree y terminal tmux — haz clic en la tarjeta para verlo en vivo. Las tarjetas avanzan solas cuando el agente termina o pregunta algo.",
	"help.board.column.userQuestions.title": "Preguntas para ti",
	"help.board.column.userQuestions.body":
		"El agente está bloqueado por ti: hizo una pregunta y espera. Abre la tarea, responde en la terminal y la tarjeta vuelve sola a En curso. Todo lo que esté aquí es un bloqueo — atiéndelo primero.",
	"help.board.column.reviewByAi.title": "Revisión por IA",
	"help.board.column.reviewByAi.body":
		"El trabajo está terminado y un segundo agente lo revisa automáticamente. No necesitas hacer nada — la tarjeta avanza sola cuando la revisión termina.",
	"help.board.column.reviewByUser.title": "Tu revisión",
	"help.board.column.reviewByUser.body":
		"El agente terminó y espera tu veredicto. Abre el diff desde el inspector de la tarea, revisa los cambios y completa la tarea — o devuélvela con comentarios.",
	"help.board.column.reviewByColleague.title": "Revisión de PR",
	"help.board.column.reviewByColleague.body":
		"La tarea espera la revisión del pull request por un colega. Sigue la insignia del PR en la tarjeta; completa la tarea cuando el PR se fusione.",
	"help.board.column.completed.title": "Completado",
	"help.board.column.completed.body":
		"Hecho y entregado. El worktree y la terminal de la tarea fueron destruidos; sus notas, resumen y registro de conversación sobreviven y siguen siendo buscables.",
	"help.board.column.cancelled.title": "Cancelado",
	"help.board.column.cancelled.body":
		"Tareas abandonadas. Igual que en Completado, el worktree desaparece — pero el registro (notas, resumen, historial) se conserva para el futuro.",

	// ── Board chrome ──
	"help.board.filterBar.title": "Búsqueda y filtros",
	"help.board.filterBar.body":
		"Una sola caja busca y filtra el tablero. Escribe texto libre para una búsqueda difusa por título/descripción, o filtra con tokens — priority:P0 label:\"Bug Fix\" agent:Codex status:review type:coordinator space:\"Client X\" epic:\"Payments v2\" children:1801 is:attention is:home is:hidden is:hibernated is:keepalive is:stalled has:port has:pr pr:open pr:merged pr:closed. Los chips de prioridad P0–P4, los chips de etiquetas y el embudo editan estos mismos tokens, así que escribir y hacer clic nunca se contradicen. La × lo borra todo. Gestiona las etiquetas en Configuración del proyecto → Etiquetas.",
	"help.board.priorityFilter.title": "Filtro de prioridad",
	"help.board.priorityFilter.body":
		"Cada tarea tiene una prioridad P0 (la más alta) … P4 (la más baja, P3 por defecto). Las columnas siempre se ordenan por ella, así lo más importante queda arriba. Haz clic en un chip para mostrar solo esa prioridad; arrastra una tarjeta a otra banda para recategorizarla.",
	"help.filters.dsl.title": "Búsqueda y filtros",
	"help.filters.dsl.body":
		"Escribe para una búsqueda difusa por títulos y descripciones, o filtra con tokens: priority:P0 label:\"Bug Fix\" agent:Codex status:review type:coordinator space:\"Client X\" epic:\"Payments v2\" children:1801 is:attention is:home is:hidden is:hibernated is:keepalive is:stalled has:port has:pr pr:open pr:merged pr:closed. Entrecomilla los valores con espacios. children:1801 (o children:proyecto/1801) muestra esa tarea con las tareas que creó. is:stalled encuentra tareas en curso o en revisión por IA sin cambio de estado en 4 horas; pr:open/merged/closed filtran por el estado del pull request actual. epic:\"Payments v2\" muestra las tareas de una épica — o haz clic en el chip de épica de una tarjeta. Combina facetas (Y); repite una faceta para ampliar (O). Los chips P0–P4, los chips de etiquetas y el embudo editan estos mismos tokens. Gestiona las etiquetas en Configuración del proyecto → Etiquetas.",
	"help.board.taskCard.title": "Tarjeta de tarea",
	"help.board.taskCard.body":
		"Los puntos de colores son variantes paralelas de agentes (cada una en su worktree), la campana significa que el agente te llama, y la insignia #123 es el PR de la tarea con su estado de CI y revisión. Clic derecho para todas las acciones.",

	// ── Dashboard ──
	"help.dashboard.projects.title": "Proyectos",
	"help.dashboard.projects.body":
		"Cada proyecto es un repositorio git con su propio tablero Kanban, etiquetas y scripts de ciclo de vida. Un tablero de Operaciones es un proyecto virtual: sus tareas ejecutan agentes en carpetas gestionadas, sin git.",
	"help.dashboard.statsEntry.title": "Estadísticas de productividad",
	"help.dashboard.statsEntry.body":
		"Tu Velocity Cockpit — gráficos de solo lectura de cuánto entregas: tareas, líneas, velocidad, rachas. Celebra el progreso; no configura nada.",
	"help.dashboard.projectRow.title": "Fila de proyecto",
	"help.dashboard.projectRow.body":
		"El número a la derecha son los agentes activos ahora. Las filas de colores debajo son tareas que te esperan — preguntas y revisiones. Haz clic en una para saltar directo a esa tarea.",
	"help.dashboard.spaces.title": "Espacios",
	"help.dashboard.spaces.body":
		"Un espacio agrupa proyectos en este panel y nada más: nunca mueve archivos, nunca toca un tablero y un proyecto puede estar en varios. Haz clic en un espacio para filtrar la lista. El número junto a un espacio es cuántos proyectos contiene; la cabecera del grupo en la lista añade cuántas de sus tareas te esperan. Arrastra una fila para reordenar; su menú ⋯ edita qué proyectos la componen, la renombra o borra la agrupación — los proyectos siguen intactos.",
	"help.dashboard.addProject.title": "Agregar proyecto",
	"help.dashboard.addProject.body":
		"Apunta dev-3.0 a un repositorio git de esta máquina: elige una carpeta que ya tengas, clona una URL o crea un repositorio vacío. Agregarlo no modifica nada dentro. Cada tarea del tablero resultante recibe su propia rama, carpeta y terminal. La opción Operations crea un tablero sin git, para trabajo que no es código.",
	"help.dashboard.opsBoard.title": "El tablero Operations",
	"help.dashboard.opsBoard.body":
		"Un tablero para el trabajo que no trata de un repositorio: investigación, scripts de una sola vez, notas para un agente, cualquier cosa que de otro modo no sabrías dónde archivar. Sus tareas reciben una carpeta gestionada en lugar de un worktree de git, así que por defecto no hay rama ni diff; elige un repositorio como carpeta de trabajo, o vincúlalo desde la barra Git, para ver su diff y revisarlo — todo lo demás, incluido el agente y la terminal, funciona igual que en un tablero git. Toda instalación empieza con este, y puedes añadir más.",
	"help.dashboard.firstStart.title": "Primer inicio",
	"help.dashboard.firstStart.body":
		"Se ve en una instalación nueva hasta que se ejecuta un trabajo. Conecta una IA que pagas, elige una carpeta y di qué quieres: dev3 abre un coordinador para esa carpeta y ejecuta el trabajo bajo él. Omitir cierra esta pantalla, y el panel conserva el camino de vuelta.",
	"help.dashboard.firstRun.title": "Cómo empezar",
	"help.dashboard.firstRun.body":
		"Se muestra hasta que agregas tu primer repositorio; después ocupa su lugar la tarjeta de estadísticas. El camino más corto: agrega un proyecto, abre su tablero, describe una tarea con palabras normales y pulsa Save & Start — eso lanza un agente de inmediato.",

	// ── Task inspector ──
	"help.inspector.panel.title": "Inspector de tarea",
	"help.inspector.panel.body":
		"El centro de mando de la tarea activa, organizado en cuatro zonas: identidad de la tarea (arriba izquierda), agentes y terminal (arriba derecha), rama y PR (abajo izquierda), runtime y accesos (abajo derecha).",
	"help.inspector.contextBar.title": "Identidad de la tarea",
	"help.inspector.contextBar.body":
		"Quién es esta tarea: su estado, etiquetas y la insignia de diff — haz clic en ella para abrir la revisión completa. El interruptor de tests incluye o excluye archivos de test del conteo del diff.",
	"help.inspector.sessionBar.title": "Sesión y agentes",
	"help.inspector.sessionBar.body":
		"Controla quién trabaja en la tarea: añade un segundo agente a la misma sesión, suelta un enjambre de cazadores de bugs, y divide, amplía o reorganiza los paneles de tmux.",
	"help.task.completionStrip.title": "Lista para completar",
	"help.task.completionStrip.body": "La rama se fusionó o el agente dice que el trabajo está hecho. Complétala cuando no quede nada; hasta entonces la franja espera aquí y no bloquea nada. El engranaje abre el ajuste que detiene las sugerencias tras una fusión.",
	"help.inspector.gitBar.title": "Git y PR",
	"help.inspector.gitBar.body":
		"Todo lo relacionado con la rama: ver el diff, hacer rebase sobre la rama base, hacer push, abrir un pull request, fusionar. Las operaciones git corren en una terminal visible — siempre ves qué pasa.",
	"help.inspector.runtimeBar.title": "Runtime y accesos",
	"help.inspector.runtimeBar.body":
		"Lo que la tarea produce y cómo llegar a ello: abre el worktree en tu editor, ejecuta scripts del paquete, arranca o detén el servidor de desarrollo, inspecciona puertos e imágenes compartidas.",
	"help.inspector.metadata.title": "Detalles de la tarea",
	"help.inspector.metadata.body":
		"La identidad de esta tarea: su descripción (el prompt del agente), la ruta del worktree en disco — cópiala para hacer cd allí tú mismo — y cuándo se creó y se tocó por última vez.",
	"help.inspector.notes.title": "Notas",
	"help.inspector.notes.body":
		"Un bloc de notas duradero para esta tarea. Las notas sobreviven después de que la tarea se complete y su worktree se destruya, y los agentes futuros pueden buscarlas — anota aquí decisiones y hallazgos difíciles, no solo recordatorios.",

	// ── Diff viewer ──
	"help.diff.modes.title": "Modos de diff",
	"help.diff.modes.body":
		"Uncommitted muestra lo que el agente aún no ha confirmado. Branch muestra toda la rama contra su base. Unpushed muestra los commits que no han salido hacia origin. Recent commits muestra solo el último commit; pulsa ▾ para ver los últimos 2, 3, 5 o 10, acotado a los commits propios de esta rama.",
	"help.diff.review.title": "Revisión inline",
	"help.diff.review.body":
		"Arrastra por el margen de líneas para comentar un rango. Copy pone toda la revisión en el portapapeles como un prompt; Send la escribe directamente en el agente — el que enfocaste por última vez si hay varios, si no el panel activo. «Enviar ya» en el compositor manda un comentario al instante. Los comentarios enviados se marcan, nunca se borran — límpialos tú con Reset. La revisión sobrevive reinicios durante 3 días.",
	"help.diff.filesAside.title": "Archivos",
	"help.diff.filesAside.body":
		"Todos los archivos modificados con su progreso de lectura. Marca un archivo a medida que lo revisas — el contador se llena. Expande o colapsa todos los archivos, márcalos todos como leídos, o haz clic en uno para saltar a él en el diff.",
	"help.diff.githubReview.title": "Conversación del PR",
	"help.diff.githubReview.body":
		"Cuando la tarea tiene un pull request, sus hilos de revisión de GitHub aparecen aquí y en línea sobre el código — solo lectura. Alterna los hilos resueltos, refresca, o abre cualquier comentario en GitHub. Envía un hilo al agente como prompt de corrección; esta superficie nunca escribe de vuelta en GitHub.",

	"help.diff.execConfig.title": "Archivos que dev3 ejecuta",
	"help.diff.execConfig.body":
		"La etiqueta EJECUTA marca un archivo modificado cuyo contenido dev3 o tu agente ejecuta por su cuenta: los scripts de setup, dev y cleanup y las variables de entorno de .dev3/config.json, los comandos de servidores de .mcp.json, los hooks de .claude. Una sola línea puede ejecutar cualquier cosa en tu máquina, así que lee los comandos en lugar de ojear el diff. Si la tarea está marcada como código de otra persona, dev3 ignora las versiones de esos archivos de esa rama hasta que lo autorices.",

	// ── Settings sections ──
	"help.settings.agents.title": "Agentes",
	"help.settings.agents.body":
		"Los agentes de código que lanzas y sus presets. Cada configuración es una receta de lanzamiento completa — modelo, modo, flags; cada tarea elige una al empezar. Arrastra para reordenar.",
	"help.settings.appearance.title": "Apariencia",
	"help.settings.appearance.body": "Modo simplificado, tema, idioma y zoom: cómo se ve y se siente la aplicación.",
	"help.settings.tasks.title": "Tareas y tablero",
	"help.settings.tasks.body":
		"Comportamiento por defecto del tablero y las tareas: dónde cae una tarjeta, cómo se abren las tareas, los prompts de revisión y los consejos.",
	"help.settings.notifications.title": "Notificaciones",
	"help.settings.notifications.body":
		"Elige cuándo los eventos de las tareas reclaman tu atención y cómo los entrega este navegador o dispositivo.",
	"help.settings.keyboard.title": "Teclado",
	"help.settings.keyboard.body":
		"Todos los atajos de la aplicación en un solo lugar. Haz clic en las teclas que muestra una fila y escribe la combinación que quieras; si otro atajo ya la tiene, se te dice cuál antes de quitársela. Cada atajo admite además una segunda combinación opcional. Unos pocos quedan fijos — secuencias como `g d`, la familia ⌘1–9, el conmutador de tareas que se mantiene pulsado y Esc — y cada uno explica por qué.",
	"help.settings.terminal.title": "Terminal",
	"help.settings.terminal.body":
		"Cómo se siente la terminal: la velocidad de desplazamiento y el restablecimiento del zoom. También qué backend de terminal reciben las tareas NUEVAS en este equipo: tmux (el predeterminado actual) o el terminal nativo experimental; las tareas existentes no cambian. Las teclas se configuran en Teclado.",
	"help.settings.accounts.title": "Cuentas de agentes",
	"help.settings.accounts.body":
		"Inicia sesión en varias cuentas por agente (Claude Code, Codex), cambia cuál está activa y gestiona los perfiles de claves API.",
	"help.settings.system.title": "Sistema",
	"help.settings.system.body":
		"Mecánica de la aplicación: canal de actualizaciones, mantener el equipo despierto, confirmación al salir, proxy y herramientas de desarrollo.",
	"help.settings.workspace.title": "Espacio de trabajo",
	"help.settings.workspace.body":
		"Dónde viven los worktrees de las tareas en disco, qué editores y aplicaciones externas alimentan open-in, y tus cuentas de GitHub.",
	"help.settings.devtools.title": "Herramientas de desarrollo",
	"help.settings.devtools.body": "Presets de teclado de la terminal y el estado de instalación del CLI dev3.",
	"help.settings.rateLimits.title": "Seguimiento de límites",
	"help.settings.rateLimits.body":
		`Muestra el uso en vivo de los límites de Claude/Codex en la cabecera, y los de una suscripción de Claude en los chats de ${OWN_AGENT_FULL_NAME.es}, para que veas venir un límite antes de que detenga a tus agentes. El porcentaje se vuelve amarillo cerca del tope; desactívalo si no quieres el indicador.`,
	"help.settings.pxpipe.title": "Proxy de ahorro de tokens",
	"help.settings.pxpipe.body":
		"Un proxy local experimental (pxpipe) que renderiza el contexto voluminoso como imágenes para recortar tokens de entrada — a menudo ~2× más barato, algo más lento. Desactivado por defecto; activarlo desbloquea el preset «Fable 5 (cost trick)».",
	"help.settings.advancedExperience.title": "Experiencia avanzada",
	"help.settings.advancedExperience.body":
		"Comportamiento en beta: vale la pena, pero no está terminado, así que cada entrada indica si viene activada y puedes desactivarla función por función. La primera es el reordenado de derecha a izquierda, que viene activado: los paneles de terminal pintan hebreo y árabe en orden de lectura en lugar de invertidos. Es una capa solo de visualización sobre un motor de terminal que aún no tiene soporte propio de derecha a izquierda, por lo que la selección con el ratón y el paso del cursor por los enlaces en esas líneas siguen el orden subyacente.",

	// ── Project settings (tabs) ──
	"help.projectSettings.board.title": "Configuración del tablero",
	"help.projectSettings.board.body":
		"Configuración a nivel de tablero para este proyecto: las columnas Kanban personalizadas por las que pasan las tareas, y las etiquetas con las que puedes marcarlas.",
	"help.projectSettings.project.title": "Configuración del proyecto",
	"help.projectSettings.project.body":
		"Ajustes a nivel de repositorio: los scripts de setup / dev / cleanup, la rama base por defecto, la cuenta de GitHub y si la revisión por IA se ejecuta automáticamente.",
	"help.projectSettings.worktree.title": "Configuración del worktree",
	"help.projectSettings.worktree.body":
		"Cómo se construyen los worktrees de las tareas a partir de este repo — rutas de sparse-checkout y qué archivos extra se copian dentro — para que cada agente reciba exactamente el árbol de trabajo que necesita.",
	"help.projectSettings.automations.title": "Automatizaciones",
	"help.projectSettings.automations.body":
		"Ejecuciones de agentes programadas para este proyecto. Crea, activa, ejecuta ahora o inspecciona el historial de ejecuciones de cada automatización; cada disparo cae como una tarea normal en el tablero.",

	// ── Stats ──
	"help.stats.overview.title": "Velocity Cockpit",
	"help.stats.overview.body":
		"Prueba de solo lectura de tu velocidad de entrega. Los medidores y gráficos se recalculan con el selector de rango; navega periodos pasados con las flechas. El conteo de líneas empieza el día en que se lanzó el seguimiento — sin historial inventado.",
	"help.stats.modelConfiguration.title": "Mezcla de configuraciones de modelo",
	"help.stats.modelConfiguration.body":
		"Este donut de solo lectura muestra qué presets de lanzamiento produjeron tus tareas entregadas. Conserva los nombres completos para distinguir Auto Opus, Sonnet, niveles de esfuerzo y otros modos.",

	// ── Modals ──
	"help.modal.createTask.title": "Crear una tarea",
	"help.modal.createTask.body":
		"La descripción se convierte en el prompt del agente. Save guarda la tarea en Por hacer; Run lanza un agente de inmediato; Scratch abre una terminal donde explicas el objetivo de forma interactiva.",
	"help.modal.launchVariants.title": "Variantes",
	"help.modal.launchVariants.body":
		"N variantes significa N agentes independientes resolviendo la misma tarea en paralelo, cada uno en su propio worktree y rama. Compara los resultados y quédate con el mejor — el resto se cancela.",
	"help.modal.addProject.title": "Añadir un proyecto",
	"help.modal.addProject.body":
		"Apunta dev3 a un repo git local, clona uno remoto primero, o crea un tablero de Operaciones — un proyecto virtual cuyas tareas ejecutan agentes en carpetas gestionadas, sin git. Desactiva el flujo de git para añadir cualquier carpeta cuyas tareas se ejecuten directamente en ella. Activa la configuración automática para guardar en .dev3/config.local.json los comandos de instalación y de desarrollo que encuentre dev3.",
	"help.modal.importConversations.title": "Importar conversaciones",
	"help.modal.importConversations.body":
		"Las conversaciones de Claude Code y Codex que se ejecutaron en la carpeta de este proyecto fuera de dev3 se convierten en tareas normales: un título, un resumen de la conversación como descripción y la etiqueta «imported». Claude titula sus propias conversaciones; una de Codex se titula con la primera petición. Lo reciente conserva un worktree; lo antiguo llega a Completado.",
	"help.modal.spawnAgent.title": "Añadir un agente",
	"help.modal.spawnAgent.body":
		`Los agentes comparten el árbol de trabajo. Los agentes de terminal se abren en un panel. Elige ${OWN_AGENT_FULL_NAME.es}, para abrir un chat en otra pestaña.`,
	"help.modal.migrateToDev3.title": `Migrar a ${OWN_AGENT_NAME}`,
	"help.modal.migrateToDev3.body":
		`El coordinador conserva su tarjeta, su worktree y su terminal. ${OWN_AGENT_FULL_NAME.es}, resume esta conversación en una pestaña de chat, que pasa a ser la principal cuando el resumen está listo y continúa una vez. Detén tú el agente de la terminal cuando ya no lo necesites.`,
	"help.modal.taskDetail.title": "Detalles de la tarea",
	"help.modal.taskDetail.body":
		"Edita todo sobre la tarea: título, descripción (el prompt del agente), etiquetas, prioridad y estado. La fila de backend de terminal cambia tmux/nativo para el próximo arranque de esta tarea y se bloquea mientras su terminal está activo.",
	"help.modal.automation.title": "Automatización",
	"help.modal.automation.body":
		"Un horario que dispara un agente con una cadencia recurrente. Elige la cadencia, la zona horaria, el prompt y el agente — cada ejecución crea una tarea normal en el tablero.",
	"help.modal.scheduleMessage.title": "Mensaje al agente",
	"help.modal.scheduleMessage.body":
		"Escribe al agente vivo fuera de su terminal, así nada escrito en el panel puede enviarlo. El texto se guarda solo como borrador de la tarea; guárdalo como nota («Ahora no»), envíalo ahora, cuando el agente pare o más tarde (opcionalmente a un panel tmux elegido).",
	"help.modal.bugHunters.title": "Cazadores de bugs",
	"help.modal.bugHunters.body":
		"Suelta un enjambre de agentes paralelos sobre el código de esta tarea, cada uno cazando bugs desde un ángulo distinto en su propio worktree. Elige cuántos y qué agente; los hallazgos vuelven para que los tries.",

	// ── Viewers & workspace ──
	"help.viewer.images.title": "Imágenes compartidas",
	"help.viewer.images.body":
		"Capturas y renders que un agente compartió con `dev3 show-image` o mostró en una respuesta del chat de dev3, las más nuevas primero. Recorre el historial, descarga una imagen (también con clic derecho), copia su ruta o revela el archivo original en disco. Amplía con los botones sobre la imagen, + y - (0 restablece), un pellizco o Ctrl/⌘ + rueda, también mientras anotas; con Anotar desactivado, cada doble clic acerca más. El vídeo y el audio compartidos con `dev3 show-media` se reproducen aquí mismo: nada empieza por sí solo. Un vídeo tiene su propia barra: paso por fotograma (, y .), velocidad de 0.25× a 2× (< y >) y Comentar (C), que fija una nota al momento en pausa; las marcas de la línea de tiempo vuelven a él, y Enviar entrega todas al agente con sus marcas de tiempo. La barra Anotar sobre la imagen está activada por defecto (M la alterna): en una imagen o un fotograma en pausa, pon marcas numeradas — un punto (P), un recuadro (B), una elipse (E), una flecha (A) o un contorno a mano alzada (D, [ y ] para el grosor), con Shift un cuadrado o un círculo; ⌘Z (Ctrl+Z) deshace la última — y menciónalas como #1, #2 en el comentario; el agente recibe una copia de la imagen con ellas dibujadas. Un par compartido con `--vs` es una sola miniatura A|B que se abre comparada; V compara dos versiones cualesquiera, y los selectores A y B sobre la imagen son la forma de cambiar un lado. Un modelo 3D también se abre aquí: arrastra para girarlo, con el botón derecho para desplazarlo, rueda o pellizco para el zoom, y el cubo de la esquina gira a una cara, una arista o un vértice (1 a 6 para las vistas principales, Z ajusta, 0 restablece). Encima están los modos de superficie y los mapas sueltos; Escena tiene la luz y el fondo, y Detalles, las cifras. Con las anotaciones activadas, un punto se fija a la superficie del modelo y gira con él, y las demás herramientas dibujan sobre la vista actual; al hacer clic en un comentario vuelve su vista.",
	"help.viewer.artifact.title": "Artefacto",
	"help.viewer.artifact.body":
		"Un informe HTML interactivo que un agente construyó con `dev3 show-artifact`, aislado y abierto como una ventana emergente sobre la tarea, igual que las imágenes. Ponlo a pantalla completa, recorre artefactos pasados o descárgalo como HTML (o un ZIP cuando incluye imágenes). Escape lo cierra.",
	"help.workspace.topics.title": "Temas",
	"help.workspace.topics.body":
		"Lo que sigue abierto entre tú y el coordinador, una tarjeta por asunto. Para ti reúne lo que te espera, En curso lo que el coordinador aún te debe y Archivo lo que ya terminó. Una opción elegida responde la pregunta; el texto solo la comenta. Un clic en la tarea del encabezado de la tarjeta la abre.",

	// ── Terminal ──
	"help.terminal.quickShell.title": "Terminal del proyecto",
	"help.terminal.quickShell.body":
		"Una terminal a nivel de proyecto sin git worktree — para comandos rápidos que no son una tarea. Aquí nada se rastrea en el tablero ni se ata a una rama, a diferencia de una terminal de tarea.",
	"help.terminal.task.title": "La terminal del agente",
	"help.terminal.task.body":
		"Es una shell real dentro de una sesión de tmux, ejecutándose en el worktree propio de esta tarea — así que lo que el agente escriba aquí no puede alcanzar tus otras ramas. La barra de abajo es tmux: cada entrada numerada es una ventana y la de la derecha es el nombre de la sesión de esta tarea. El agente sigue trabajando cuando sales de esta pantalla o cierras la app: la sesión es su dueña, no la ventana que estás mirando. Selecciona texto y se copia solo, sin ⌘C.",

	// ── Header / sidebar ──
	"help.header.utilities.title": "Utilidades de la aplicación",
	"help.header.utilities.body":
		"Herramientas globales: la taza de café mantiene despierta tu máquina mientras los agentes trabajan, el icono de terminal gestiona sesiones tmux, y la insignia de commits trae cambios frescos de la rama principal.",
	"help.header.rateLimits.title": "Límites del agente",
	"help.header.rateLimits.body":
		"Uso en vivo, a nivel de cuenta, del límite de peticiones de tu agente. El porcentaje se vuelve amarillo al 80% y rojo al 95% — ves venir el límite antes de que detenga a tus agentes. Actívalo en Configuración → Agentes.",
	"help.header.tmuxSessions.title": "Sesiones tmux",
	"help.header.tmuxSessions.body":
		"Todas las sesiones tmux que dev3 mantiene en todas las tareas. Copia un comando de attach para abrir una en tu propia terminal, o mata una sesión obsoleta para liberarla.",
	"help.sidebar.activeTasks.title": "Tareas activas",
	"help.sidebar.activeTasks.body":
		"Todas las tareas con un agente vivo, en todos los proyectos. Haz clic para saltar; pasa el cursor para una vista previa en vivo de la terminal.",

	// ── Form fields ──
	"help.field.taskBranch.title": "¿Por qué esta rama?",
	"help.field.taskBranch.body":
		"Las tareas nuevas parten de la rama activa del proyecto cuando no es la rama base, para que las tareas pequeñas se apilen sobre una función grande que estés creando. Vacía el campo para volver a la rama base predeterminada del proyecto.",
	"help.field.streamerMode.title": "Oculta datos privados en directo",
	"help.field.streamerMode.body":
		"Al activarlo, los valores que revelan identidad — correos y nombres de cuentas, organizaciones, rutas de la carpeta personal, URLs de túnel y el código QR de acceso remoto — se difuminan en toda la interfaz. El contenido del terminal NO se oculta: los paneles muestran lo que impriman los agentes. Actívalo rápido desde la paleta de comandos ⇧⌘P.",
	"help.header.agentTraffic.title": "Tráfico de agentes: sigue sus conversaciones",
	"help.header.agentTraffic.body": "Selecciona el icono morado de mensajes o pulsa ⇧⌘M para abrir el tráfico en vivo. Empieza con las últimas 24 horas; el contador muestra los mensajes sin leer.",
	"help.traffic.log.title": "Explora el tráfico de agentes en vivo",
	"help.traffic.log.body": "Elige la presentación a la izquierda: el Experimento 2 dibuja tarjetas de tareas unidas a quienes escribieron, el Experimento 1 te deja volar por una órbita 3D. Selecciona una tarea o un mensaje para consultar su estado de entrega; haz doble clic en una tarea para abrirla. La línea temporal filtra mensajes; las columnas de tareas siguen mostrando el estado actual.",
	"help.header.memory.title": "La píldora de memoria muestra lo que QUEDA",
	"help.header.connectionQuality.title": "Qué tan lenta es esta conexión",
	"help.header.connectionQuality.body":
		"Solo cuando ves dev3 desde otro dispositivo: es la ida y vuelta de una petición real por la misma conexión que usa la aplicación. Sube a la cabecera cuando el enlace deja de ser rápido; el resto del tiempo espera en este menú. Pasa el cursor para ver cuánto se gastó en tu ordenador y cuánto en la red.",
	"help.header.memory.body": `El número es memoria libre, no usada. Pasa el cursor para ver quién se llevó el resto: la aplicación en sí, el motor de ${OWN_AGENT_FULL_NAME.es}, y cada tarea tienen su propia línea, junto a lo demás que esté corriendo.`,
	"help.header.systemLoad.title": "Las píldoras de CPU y disco avisan de que va justo",
	"help.header.systemLoad.body": "Solo aparecen mientras la carga de CPU o el disco libre cruzan tus niveles (Ajustes → Sistema). Pasa el cursor para ver quién los usa.",
	"help.sidebar.scope.title": "Qué proyectos entran en la lista",
	"help.sidebar.scope.body":
		"Tres iconos, tres tamaños de lista. La carpeta muestra solo las tareas de este proyecto. El anillo muestra todos los proyectos del mismo espacio, y aparece tachado cuando este proyecto no está en ninguno. El globo muestra todas las tareas de la máquina: así encuentras trabajo que dejaste en otro sitio.",
	"help.sidebar.view.title": "Cómo se muestra esta lista",
	"help.sidebar.view.body":
		"Vista reúne las opciones de esta lista. «Anidar tareas hijas» pone una tarea debajo de la que la creó. La familia se queda en el nivel de su miembro más urgente, así que una hija que te necesita nunca queda enterrada, y la línea con la flecha bajo una tarea madre pliega sus hijas. Si la madre terminó o el filtro la oculta, la hija pasa al ancestro más cercano de la lista. «Mostrar tareas ocultas» devuelve las tareas que ocultaste, las hibernadas y las que no tienen agente, atenuadas y marcadas. Una tarea oculta sigue trabajando, sigue notificando y permanece en el tablero; un punto rojo en Vista indica que una de ellas te necesita. Los tokens is:hidden e is:hibernated del embudo hacen lo mismo desde el filtro.",
	"help.tips.card.title": "¿Sabías que...?",
	"help.tips.card.body":
		"Una pista corta cada vez sobre algo que dev3 hace y que ningún botón en pantalla anuncia: un atajo, un arrastre, un comando de la CLI. Si la cierras no vuelve, y en Ajustes hay un interruptor para quitarlas todas.",
} as const;

export default help;
