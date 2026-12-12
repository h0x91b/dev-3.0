const diagnostics = {
	// ── Bootstrap / loading screen ──
	"boot.phase.connecting": "Conectando ao seu computador…",
	"boot.phase.authenticating": "Autenticando…",
	"boot.phase.reconnecting": "Reconectando…",
	"boot.phase.checking": "Verificando o sistema…",
	"boot.phase.loading": "Carregando seus projetos…",
	"boot.stuck.title": "Está demorando mais que o normal",
	"boot.stuck.connecting":
		"O dev-3.0 não consegue alcançar seu computador. Verifique se o servidor remoto ainda está rodando e se a rede está estável.",
	"boot.stuck.generic": "A inicialização parece travada. Tente de novo ou recarregue o app.",
	"boot.connection": "Conexão",
	"boot.lastError": "Último erro",
	"boot.retry": "Tentar de novo",
	"boot.reload": "Recarregar",
	"boot.showDetails": "Mostrar detalhes",

	// ── Diagnostics panel ──
	"diagnostics.title": "Diagnóstico",
	"diagnostics.subtitle": "Erros capturados nesta sessão",
	"diagnostics.empty": "Nenhum problema capturado. Tudo parece saudável.",
	"diagnostics.copyAll": "Copiar tudo",
	"diagnostics.copied": "Copiado",
	"diagnostics.clear": "Limpar",
	"diagnostics.close": "Fechar",
	"diagnostics.reload": "Recarregar o app",
	"diagnostics.detail": "Detalhes",

	// Kind labels
	"diagnostics.kind.error": "Erro",
	"diagnostics.kind.rejection": "Rejeição não tratada",
	"diagnostics.kind.react": "Falha de renderização",
	"diagnostics.kind.rpc": "Conexão",

	// Connection-state labels
	"diagnostics.conn.connected": "Conectado",
	"diagnostics.conn.connecting": "Conectando",
	"diagnostics.conn.authenticating": "Autenticando",
	"diagnostics.conn.reconnecting": "Reconectando",
	"diagnostics.conn.closed": "Desconectado",
	"diagnostics.conn.authFailed": "Falha na autenticação",

	// Floating indicator (remote only, shown when errors exist)
	"diagnostics.indicatorLabel": "Mostrar diagnóstico",
	"diagnostics.issues_one": "{count} problema",
	"diagnostics.issues_other": "{count} problemas",
	// Floating connection pill (remote only, shown while the transport is unhealthy)
	"conn.pill.retry": "Toque para tentar de novo",
	"conn.pill.retryAria": "Conexão perdida — tentar agora",
	"conn.pill.restored": "De volta online",
	// ── Remote connection quality (header readout) ──
	"connQuality.title": "Qualidade da conexão",
	"connQuality.label": "Conexão",
	"connQuality.definition": "Ida e volta de uma requisição pela mesma conexão que o app usa.",
	"connQuality.ariaLabel": "Ida e volta da conexão: {ms} ms — abrir o detalhamento",
	"connQuality.ariaLabelUnreachable": "Nenhuma requisição está voltando — abrir o detalhamento",
	"connQuality.unreachable": "Nada respondeu nesta janela. A conexão está aberta, mas todas as requisições expiraram.",
	"connQuality.median": "Ida e volta típica",
	"connQuality.p95": "1 em 20 mais lentas",
	"connQuality.jitter": "Jitter",
	"connQuality.ours": "Gasto neste computador",
	"connQuality.network": "Gasto na rede",
	"connQuality.path": "Rota",
	"connQuality.pathTunnel": "Túnel Cloudflare",
	"connQuality.pathLan": "Direta, rede local",
	"connQuality.pathLocal": "Mesma máquina",
	"connQuality.pathOther": "Remota, rota desconhecida",
	"connQuality.samples": "Amostras",
	"connQuality.samplesWithLoss_one": "{samples} ({count} perdida)",
	"connQuality.samplesWithLoss_other": "{samples} ({count} perdidas)",
	"connQuality.host": "Endereço",
	"connQuality.compareHint": "Este é o ciclo inteiro. Para culpar o túnel, abra a URL direta da rede local e compare o mesmo número.",
} as const;

export default diagnostics;
