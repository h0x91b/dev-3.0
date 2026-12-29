import type { HarnessContextManifest } from "../../shared/harness-context";
import { harnessMcpNamespace } from "../../shared/harness-mcp";
import { formatTokens } from "../harness/composer-commands";
import type { TranslationKey } from "../i18n";
import { useT } from "../i18n";
import { type ContextChoices, pendingCacheCost } from "./context-choices";
import { Act } from "./context-parts";

const SHOWN_NAMES = 2;

/** An MCP tool's own name, without the server prefix every request carries. */
export const toolLabel = (tool: string, server: string): string => {
	const prefix = `mcp__${harnessMcpNamespace(server)}__`;
	return tool.startsWith(prefix) ? tool.slice(prefix.length) || tool : tool;
};

/** What the next message will change in this chat, said while it can still be taken back. */
export function PendingCard({ choices, manifest, total, running }: { choices: ContextChoices; manifest: HarnessContextManifest | null; total: number | null; running: boolean }) {
	const t = useT();
	const { skills, skillsListed, servers, tools, extensions } = choices.pending;
	const extensionName = ({ extension }: { extension: string }) => manifest?.items.find((item) => item.extension?.id === extension)?.extension?.name ?? extension;
	const toolName = ({ tool, extension }: { tool: string; extension?: string }) => {
		const server = extension ? undefined : manifest?.items.find((item) => item.section === "mcp" && item.name === tool)?.group;
		return server ? toolLabel(tool, server) : tool;
	};
	const present = new Set((manifest?.items ?? []).filter((item) => item.section === "skills" && item.skill?.present).map((item) => item.name));
	const skillsWhere = (match: (change: (typeof skills)[number]) => boolean) => skills.filter(match).map((change) => change.skill);
	const groups: [key: TranslationKey, names: string[]][] = [
		["contextPanel.pending.load", skillsWhere(({ skill, text }) => text === "loaded" && !present.has(skill))],
		["contextPanel.pending.refresh", skillsWhere(({ skill, text }) => text === "loaded" && present.has(skill))],
		["contextPanel.pending.unload", skillsWhere(({ text }) => text === "unloaded")],
		["contextPanel.pending.list", skillsListed.filter((each) => each.listed).map((each) => each.skill)],
		["contextPanel.pending.unlist", skillsListed.filter((each) => !each.listed).map((each) => each.skill)],
		["contextPanel.pending.pin", skillsWhere(({ pinned }) => pinned === true)],
		["contextPanel.pending.unpin", skillsWhere(({ pinned, text }) => pinned === false && text !== "unloaded")],
		["contextPanel.pending.serverOn", servers.filter((each) => each.on).map((each) => each.server)],
		["contextPanel.pending.serverOff", servers.filter((each) => !each.on).map((each) => each.server)],
		["contextPanel.pending.extensionOn", extensions.filter((each) => each.on).map(extensionName)],
		["contextPanel.pending.extensionOff", extensions.filter((each) => !each.on).map(extensionName)],
		["contextPanel.pending.toolOn", tools.filter((each) => each.on).map(toolName)],
		["contextPanel.pending.toolOff", tools.filter((each) => !each.on).map(toolName)],
	];
	const lines = groups.filter(([, names]) => names.length > 0);
	const named = (names: string[]) => (names.length > SHOWN_NAMES ? t("contextPanel.pending.more", { names: names.slice(0, SHOWN_NAMES).join(", "), more: names.length - SHOWN_NAMES }) : names.join(", "));
	// Nothing was sent yet: there is no cache to lose.
	const cost = manifest ? pendingCacheCost(choices.pending, manifest.items, total) : 0;
	return (
		<div role="status" className="sticky -top-4 z-10 empty:hidden">
			{lines.length > 0 && (
				<div className="rounded-xl bg-overlay px-3.5 py-2.5 text-xs text-fg-2 shadow-[0_0_0_1px_rgb(var(--accent)/0.55),0_8px_20px_-8px_rgb(0_0_0/0.6)]" data-testid="context-pending">
					<div className="flex items-center gap-2">
						<p className="min-w-0 flex-1 font-semibold text-fg">{t("contextPanel.pending.title")}</p>
						<Act onClick={() => choices.change({ kind: "undo" })} testId="context-undo">{t("contextPanel.pending.undo")}</Act>
					</div>
					<ul>{lines.map(([key, names]) => <li key={key} className="break-words">{t(key, { names: named(names) })}</li>)}</ul>
					{running && <p className="pt-1 text-fg-3 text-pretty">{t("contextPanel.pending.running")}</p>}
					{cost !== 0 && <p className="pt-1 text-warning-strong text-pretty" data-testid="context-pending-cost">{cost === null ? t("contextPanel.pending.costUnknown") : t("contextPanel.pending.cost", { tokens: formatTokens(cost) })}</p>}
				</div>
			)}
		</div>
	);
}
