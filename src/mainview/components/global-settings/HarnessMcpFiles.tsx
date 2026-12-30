import type { HarnessMcpOverview } from "../../../shared/harness-mcp";
import { useT } from "../../i18n";
import { MCP_IMPORT_APP_NAMES } from "./harness-mcp-lines";

/** The settings files the servers of other apps are read from. */
export default function HarnessMcpFiles({ files }: { files: HarnessMcpOverview["files"] }) {
	const t = useT();
	if (!files?.length) return null;
	return (
		<div className="text-xs text-fg-3" data-testid="harness-mcp-files">
			<p className="text-pretty">{t("harness.mcp.files")}</p>
			<ul>
				{files.map(({ app, path }) => (
					<li key={path} className="break-words">
						{MCP_IMPORT_APP_NAMES[app]}: <span className={`font-mono text-micro ${path.startsWith("~") ? "" : "streamer-private"}`}>{path}</span>
					</li>
				))}
			</ul>
		</div>
	);
}
