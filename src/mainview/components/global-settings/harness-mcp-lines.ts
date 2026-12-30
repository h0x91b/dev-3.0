import { type HarnessMcpImportApp, type HarnessMcpServerView, isLoopbackHost } from "../../../shared/harness-mcp";
import type { TFunction } from "../../i18n";

/** Product names: proper nouns, the same in every locale. */
export const MCP_IMPORT_APP_NAMES: Record<HarnessMcpImportApp, string> = {
	"claude-code": "Claude Code",
	"claude-desktop": "Claude Desktop",
	cursor: "Cursor",
	codex: "Codex",
	pi: "pi",
};

/** The command line or URL as a row or the consent shows it: secret-looking parts arrive masked from the host. */
export function mcpTargetLine(server: Pick<HarnessMcpServerView, "transport" | "command" | "args" | "url">): string {
	if (server.transport === "http") return server.url?.text ?? "";
	return [server.command ?? "", ...(server.args ?? []).map((arg) => (/\s/.test(arg.text) && !arg.masked ? JSON.stringify(arg.text) : arg.text))].join(" ");
}

/** Hidden in streamer mode, except an address on this computer: that names nobody. */
export function mcpTargetClass(server: Pick<HarnessMcpServerView, "transport" | "url">): string {
	if (server.transport !== "http" || !server.url || server.url.masked) return "streamer-private";
	try {
		return isLoopbackHost(new URL(server.url.text).hostname) ? "" : "streamer-private";
	} catch {
		return "streamer-private";
	}
}

/** Where the user set it up. */
export function mcpSourceLine(server: Pick<HarnessMcpServerView, "apps" | "source">, t: TFunction): string {
	if (server.apps.length) return server.apps.map((app) => MCP_IMPORT_APP_NAMES[app]).join(", ");
	return server.source.kind === "import" ? t("harness.mcp.sourceKept", { app: MCP_IMPORT_APP_NAMES[server.source.app] }) : t("harness.mcp.sourceManual");
}

/** The settings file it is read from; none once it is gone from that app. */
export function mcpSourcePath({ apps, source }: Pick<HarnessMcpServerView, "apps" | "source">): string | undefined {
	return source.kind === "import" && apps.includes(source.app) ? source.path : undefined;
}
