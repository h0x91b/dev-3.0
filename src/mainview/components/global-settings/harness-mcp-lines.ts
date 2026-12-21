import type { HarnessMcpImportApp, HarnessMcpServerView, HarnessMcpSource } from "../../../shared/harness-mcp";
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

export function mcpSourceLine(source: HarnessMcpSource, t: TFunction): string {
	return source.kind === "manual" ? t("harness.mcp.sourceManual") : t("harness.mcp.sourceImport", { app: MCP_IMPORT_APP_NAMES[source.app], path: source.path });
}
