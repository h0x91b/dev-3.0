import { OWN_AGENT_FULL_NAME } from "../../../../shared/own-agent-name";

// Rich tooltip details (`ttip.*`) — Spanish.
export const tooltips = {
	// Global header
	"ttip.header.navBack":
		"El historial de navegación funciona como un navegador: cada tablero, tarea y pantalla de ajustes que visitas se convierte en un paso al que puedes volver.",
	"ttip.header.navForward": "Vuelve a la pantalla de la que acabas de retroceder. El historial guarda tus pantallas recientes en orden.",
	"ttip.header.switchProject": "Salta directamente al tablero de otro proyecto sin pasar por el panel principal.",
	"ttip.header.switchVariant": "Esta tarea tiene varias variantes: salta a otro intento sin salir de la pantalla (también \u21e7\u2318[ / \u21e7\u2318]).",
	"ttip.header.updateReady": "Hay una versión nueva descargada y lista. Haz clic para reiniciar la app y aplicarla.",
	"ttip.header.quickShell":
		"Una terminal desechable para comandos rápidos. Corre como tarea scratch en el tablero Operations, así que no toca los worktrees de tus proyectos.",
	"ttip.header.projectTerminal": "Una terminal en la carpeta raíz del proyecto — el árbol de trabajo principal, no el worktree de una tarea.",
	"ttip.header.remoteAccess":
		"Sirve esta app a tu teléfono u otro navegador mediante un túnel seguro. Observa a los agentes y responde sus preguntas desde cualquier lugar.",
	"ttip.header.stats": "Tareas completadas, líneas cambiadas y velocidad de los agentes en el tiempo — por proyecto y en total.",
	"ttip.header.github": "Abre el repositorio de GitHub de este proyecto en tu navegador.",
	"ttip.header.reportBug": "¿Algo en dev-3.0 no funciona? Crea un issue de GitHub desde aquí mismo.",
	"ttip.header.changelog": "Novedades de dev-3.0 — funciones y arreglos agrupados por día de lanzamiento.",
	"ttip.header.moreActions": "Las acciones que no caben en la barra con este ancho de ventana viven aquí.",
	"ttip.header.tmuxSessions": "Sesiones tmux de dev3 de larga duración en esta máquina. Clic para verlas, conectarte o terminarlas.",
	"ttip.header.projectSettings":
		"Todo a nivel de proyecto: scripts de ciclo de vida, rama base, asignación de puertos, columnas personalizadas, revisión por IA.",
	"ttip.header.globalSettings": "Preferencias de toda la app: agentes, apariencia, comportamiento, idioma e integraciones.",
	"ttip.header.helpMode":
		"Activa el modo de ayuda: cada zona de la pantalla actual recibe una insignia (i) — haz clic en una para saber qué hace esa área y cómo usarla.",

	// Task card
	"ttip.task.openPR": "El estado del pull request de un vistazo — abierto, fusionado o cerrado. Clic para verlo en GitHub.",
	"ttip.task.reviewedPr": "El pull request que revisa esta tarea. Clic para abrirlo en GitHub.",
	"ttip.task.ci": "Estado en vivo del CI del pull request de esta tarea. Clic para abrir las comprobaciones en GitHub.",
	"ttip.task.review": "Estado de revisión del pull request — aprobado, cambios solicitados o aún esperando revisor.",
	"ttip.task.showDescription": "Lee la descripción completa de la tarea sin abrirla.",
	"ttip.task.nativeBackendMark": "El terminal de esta tarea usa el backend nativo en lugar de tmux. No indica si hay un terminal en ejecución ahora mismo.",
	"ttip.task.foreignCodeMark": "Esta tarea trata de código que no escribiste, así que dev3 ignora los scripts de setup, dev y cleanup de esta rama, sus variables de entorno y la confianza del agente, y usa la configuración del proyecto. Nada queda en solo lectura: puedes editar, hacer commit y push.",
	"ttip.infoPanel.diffExecConfig": "dev3 o tu agente ejecuta comandos de este archivo por su cuenta. Lee los comandos, no solo el diff.",
	"ttip.task.cancel":
		"Detiene al agente y elimina el worktree de la tarea (tras ejecutar el script de limpieza). La tarjeta pasa a Cancelled.",
	"ttip.task.delete": "Elimina definitivamente esta tarea cancelada del tablero.",
	"ttip.task.watch":
		"Esto solo cambia esta tarea. Para observar automáticamente todas las tareas nuevas, activa el ajuste «Observar tareas de forma predeterminada».",
	"ttip.task.manualCompletion":
		"Quién decide que la tarea está terminada: dev3 lo sugiere tras una fusión, la completas tú o el agente la completa sin diálogo de aprobación. Haz clic para elegir.",
	"ttip.task.siblings":
		"Abre el resumen de variantes para comparar títulos y estados, y cambia a cualquier variante activa.",
	"ttip.task.devOpen":
		"El servidor de desarrollo está activo en {ports}. Abre el puerto más bajo en el navegador.",
	"ttip.task.devStarting":
		"El servidor de desarrollo arrancó, pero todavía no escucha en ningún puerto.",
	"ttip.task.devConflict":
		"Otro proceso ya ocupa {ports}. El script fallará al enlazar hasta que se libere.",
	"ttip.task.devStop":
		"Detiene el servidor de desarrollo de esta tarea. No se pierde nada: se reinicia con un clic.",
	"ttip.task.ports":
		"Puertos de red asignados a esta tarea. Cada tarea tiene los suyos, así los dev servers paralelos nunca chocan.",
	"ttip.task.run": "Crea el git worktree, abre la terminal y lanza el agente en esta tarea.",
	"ttip.task.addVariant":
		"Lanza un agente más sobre la misma tarea en su propio worktree. Las variantes exploran de forma independiente — compara resultados y quédate con el mejor.",

	// Task info panel
	"ttip.infoPanel.includeTests":
		"Cuando está apagado, los archivos de test se excluyen del diff y de los contadores +/− — ves solo la huella del código de producción.",
	"ttip.infoPanel.changesSummaryUncommitted": "Los números +/− cuentan líneas aún sin commit: staged, unstaged y archivos nuevos. Ahead / behind cuenta commits respecto a {branch}. El contador de archivos de arriba solo cuenta trabajo con commit.",
	"ttip.infoPanel.changesSummaryUncommittedOnly": "Los números +/− cuentan líneas aún sin commit: staged, unstaged y archivos nuevos. Esta rama aún no tiene commits.",
	"ttip.infoPanel.changesSummaryBranch": "Ahead / behind cuenta commits respecto a {branch}. El árbol de trabajo está limpio, así que se abre el diff de la rama con commits.",
	"ttip.infoPanel.showDiff": "Los cambios con commit de este archivo en la rama, comparados con la rama base.",
	"ttip.infoPanel.spawnAgent":
		`Los agentes comparten el árbol de trabajo. Los agentes de terminal se abren en un panel. Elige ${OWN_AGENT_FULL_NAME.es}, para abrir un chat en otra pestaña.`,
	"ttip.infoPanel.spawnAgentDev3":
		`Los agentes comparten el árbol de trabajo. Los agentes de terminal se abren en una pestaña de terminal junto a ${OWN_AGENT_FULL_NAME.es}, que sigue siendo el principal.`,
	"ttip.infoPanel.bugHunters":
		"Lanza varios agentes de solo lectura que peinan este worktree en paralelo buscando bugs y reportan lo que encuentran. No pueden modificar archivos.",
	"ttip.infoPanel.worktreeConfig": "Ajustes específicos de cómo se prepara el worktree de esta tarea.",
	"ttip.infoPanel.copyBranch": "La barra recorta los nombres de rama largos — haz clic para copiar el nombre completo.",
	"ttip.infoPanel.copyPath": "Copia la ruta absoluta del git worktree de esta tarea — pégala en cualquier terminal o editor.",
	"ttip.infoPanel.actions": "Todas las acciones de la tarea en una hoja: git, scripts, dev server, abrir-en y más.",
	"ttip.infoPanel.fullScreen": "La terminal ocupa toda la ventana. Pulsa de nuevo para volver. Atajos: {shortcuts}.",
	"ttip.infoPanel.expand": "Abre el panel completo: acciones git, scripts, dev server y controles de ejecución.",
	"ttip.infoPanel.collapse": "Reduce el panel a una sola fila compacta.",
	"ttip.infoPanel.showPanel": "Devuelve el panel de Tareas activas junto a la terminal.",

	// Active tasks sidebar
	"ttip.sidebar.scopeProject": "Mostrar solo las tareas activas de este proyecto.",
	"ttip.sidebar.view": "Elige cómo se muestra esta lista.",
	"ttip.sidebar.scopeGlobal": "Mostrar tareas activas de todos los proyectos — las tarjetas llevan la insignia del proyecto.",
	"ttip.sidebar.scopeSpace": "Tareas de todos los proyectos que comparten un espacio con este.",
	"ttip.sidebar.scopeSpaceDisabled": "Este proyecto no está en ningún espacio, no hay nada más amplio que mostrar. Añádelo en la configuración del proyecto o con el botón «Espacios…» en su fila del panel.",
	"ttip.sidebar.hide": "La terminal ocupa todo el ancho. Recupera el panel con el mismo icono en la esquina superior derecha de la barra de la tarea.",
	"ttip.filter.funnel": "Filtra la lista por prioridad, estado, etiquetas o agente. Los valores marcados se convierten en tokens del campo de búsqueda.",

	// tmux pane controls
	"ttip.tmux.splitH": "tmux: divide el panel actual en dos, apilados — el nuevo se abre debajo del activo.",
	"ttip.tmux.splitV":
		"tmux: divide el panel actual en dos, lado a lado. Ejecuta un shell, un tail de logs o una segunda herramienta junto al agente.",
	"ttip.tmux.nextLayout": "El agente principal se queda en la mitad izquierda y los demás paneles de la derecha van alternando su disposición: filas, columnas, cuadrícula.",
	"ttip.tmux.zoom":
		"tmux: maximiza temporalmente el panel activo a toda la ventana. Pulsa otra vez para restaurar el diseño — no se cierra nada.",
	"ttip.tmux.closePane":
		"tmux: cierra un panel y termina lo que corre dentro. Primero se abre un selector, así eliges exactamente qué panel muere.",
	"ttip.tmux.closeWindow":
		"tmux: cierra la ventana (pestaña) que estás viendo y todo lo que corre en ella. Las demás ventanas se quedan; la última no se puede cerrar.",

	// Git bar
	"ttip.infoPanel.branchChip":
		"La rama git de la tarea. Un clic muestra el nombre completo y copias en un clic: la rama, la ruta del worktree y un comando checkout listo.",
	"ttip.git.commit":
		"Delega el commit al agente en la terminal de la tarea: revisa los cambios, los prepara y escribe el mensaje. No hace push.",
	"ttip.git.rebase": "Reaplica los commits de la tarea sobre la rama base más reciente. El diff se mantiene honesto y los conflictos aparecen antes.",
	"ttip.git.push": "Publica la rama de la tarea en el remoto. El primer push crea la rama remota.",
	"ttip.git.createPR": "Abre un pull request desde la rama de esta tarea. La insignia de la tarjeta seguirá su CI y su revisión.",
	"ttip.git.autoMerge": "GitHub fusiona el pull request automáticamente en cuanto pasan las comprobaciones y llegan las revisiones requeridas.",
	"ttip.git.merge": "Fusiona la rama de esta tarea en la rama base.",
	"ttip.git.refresh": "Vuelve a comprobar la rama ahora mismo: ahead/behind, PR, CI y estado de revisión.",

	// Open in / files
	"ttip.openIn.menu": "Abre el worktree de esta tarea en tu editor, terminal, gestor de archivos o en GitHub.",
	"ttip.openIn.fileBrowser": "Muestra los archivos del worktree en un panel lateral. Fíjalo o deja que se oculte solo.",

	// Scripts / dev server / ports / images
	"ttip.scripts.run": "Ejecuta un script de package.json o un target de Makefile de este worktree en un panel tmux — ves la salida en vivo.",
	"ttip.scripts.runHeadless": "Ejecuta un script de package.json o un target de Makefile de este worktree en segundo plano; la salida aparece en la pestaña Salida.",
	"ttip.devServer":
		"Arranca el dev script del proyecto en su propia ventana tmux, en los puertos asignados a esta tarea — las tareas paralelas nunca pelean por un puerto.",
	"ttip.devServerHeadless": "Inicia el script dev del proyecto en segundo plano, en los puertos asignados a esta tarea; la salida aparece en la pestaña Salida.",
	"ttip.devServerRemoteWarning":
		"Modo remoto: el dev server está pensado para uso local y aquí sigue siendo experimental — puede no arrancar o comportarse raro a través del túnel. Úsalo bajo tu propio riesgo mientras lo pulimos.",
	"ttip.sharedImages": "Capturas, imágenes de QA y diagramas que el agente compartió contigo en esta tarea. Clic para verlos.",
	"ttip.sharedArtifacts": "Informes HTML interactivos compartidos por el agente para esta tarea. Haz clic para abrirlos.",
	"ttip.ports.copyUrl": "Copia la URL pública del túnel para este puerto — compártela o ábrela en otro dispositivo.",
	"ttip.ports.section": "Puertos que escucha esta tarea: ábrelos en el navegador o expónlos a través del túnel remoto.",
	"ttip.ports.remoteWarning":
		"Beta en remoto: los túneles de puertos todavía fallan a través del transporte del navegador — exponer o alcanzar un puerto puede fallar o cortarse. Úsalo bajo tu propio riesgo mientras lo pulimos.",
};
