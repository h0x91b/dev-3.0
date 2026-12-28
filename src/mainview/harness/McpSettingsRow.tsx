import { useEffect, useState } from "react";
import { useT } from "../i18n";
import { api } from "../rpc";
import { HarnessIcon } from "./HarnessIcon";
import { openMcpSettings } from "./mcp-settings";
import { POPOVER_TOUCH_TARGET } from "./touch-target";

/** The model menu's way to the MCP servers on dev3 Agent's page in Settings. It counts them when the menu opens, never before. */
export function McpSettingsRow({ opens }: { opens: number }) {
	const t = useT();
	const [counts, setCounts] = useState<{ on: number; changed: number } | null>(null);
	useEffect(() => {
		if (opens === 0) return;
		let live = true;
		api.request.listHarnessMcpServers().then(
			({ servers }) => live && setCounts({ on: servers.filter((server) => server.state === "on").length, changed: servers.filter((server) => server.state === "changed").length }),
			() => live && setCounts(null),
		);
		return () => {
			live = false;
		};
	}, [opens]);
	return (
		<button type="button" onClick={openMcpSettings} title={t("harness.mcp.rowTitle")} className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`} data-testid="harness-settings-mcp">
			<span className="shrink-0 text-fg">{t("harness.mcp.title")}</span>
			<span className="ms-auto flex min-w-0 items-center gap-2 text-xs tabular-nums text-fg-2">
				{counts && <span className="min-w-0 truncate">{t(counts.changed ? "harness.mcp.rowOnChanged" : "harness.mcp.rowOn", counts)}</span>}
				<HarnessIcon name="external-link" className="size-3 shrink-0" />
			</span>
		</button>
	);
}
