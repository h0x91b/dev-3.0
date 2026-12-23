import { type ReactNode, useEffect, useId, useState } from "react";
import type { HarnessContextItem } from "../../shared/harness-context";
import { approxTokens } from "../../shared/harness-context";
import type { HarnessMcpDiscovery, HarnessMcpServerView } from "../../shared/harness-mcp";
import { MCP_IMPORT_APP_NAMES } from "../components/global-settings/harness-mcp-lines";
import { formatTokens } from "../harness/composer-commands";
import { HarnessIcon } from "../harness/HarnessIcon";
import { openMcpSettings } from "../harness/mcp-settings";
import type { TranslationKey } from "../i18n";
import { useT } from "../i18n";
import { api } from "../rpc";
import { isRemote } from "../utils/platform";
import type { ContextChoices } from "./context-choices";
import { Act, Card, Note, RING, RowToggle, Switch } from "./context-parts";
import { toolLabel } from "./context-pending";

const FIRST_TOOLS = 4;
const ROW = "flex items-center gap-2 border-t border-edge/40 py-1.5 first:border-t-0";

type Known = { status: "loading" | "failed" } | { status: "ready"; servers: HarnessMcpServerView[] };

/** The shared MCP list and, on the desktop, what other apps have set up. Reads settings only; nothing starts. */
function useMcpServers(readKey: string): { known: Known; discovery: HarnessMcpDiscovery | null } {
	const [known, setKnown] = useState<Known>({ status: "loading" });
	const [discovery, setDiscovery] = useState<HarnessMcpDiscovery | null>(null);
	useEffect(() => {
		let live = true;
		api.request.listHarnessMcpServers().then(({ servers }) => live && setKnown({ status: "ready", servers }), () => live && setKnown({ status: "failed" }));
		return () => {
			live = false;
		};
	}, [readKey]);
	useEffect(() => {
		if (isRemote()) return;
		let live = true;
		api.request.discoverHarnessMcpServers().then((next) => live && setDiscovery(next), () => {});
		return () => {
			live = false;
		};
	}, []);
	return { known, discovery };
}

export function McpCard({ id, items, choices, foreign, cacheNote, readKey }: { id: string; items: HarnessContextItem[]; choices: ContextChoices; foreign: boolean; cacheNote: string | null; readKey: string }) {
	const t = useT();
	const { known, discovery } = useMcpServers(readKey);
	const servers = known.status === "ready" ? known.servers : [];
	const approved = servers.filter((server) => server.state === "on");
	const waiting = servers.filter((server) => server.state !== "on");
	const here = foreign ? [] : approved.filter((server) => !choices.chosen.serversOff.includes(server.name));
	const found = (discovery?.found ?? []).filter((server) => !server.added);
	const tokens = items.reduce((total, item) => total + item.chars, 0);
	const cells: [label: TranslationKey, count: number][] = [
		...(discovery ? [["contextPanel.mcp.found", found.length] as [TranslationKey, number]] : []),
		["contextPanel.mcp.approved", approved.length],
		["contextPanel.mcp.here", here.length],
	];
	return (
		<Card id={id} title={t("contextPanel.section.mcp")} meta={foreign || !tokens ? undefined : `≈${formatTokens(approxTokens(tokens))}`} testId="context-section-mcp">
			{known.status === "failed" ? (
				<p className="text-xs text-fg-3">{t("contextPanel.mcp.loadFailed")}</p>
			) : known.status === "ready" && (
				<dl className="mb-2 flex items-stretch rounded-lg bg-base/40" data-testid="context-mcp-counts">
					{cells.map(([label, count], index) => (
						<div key={label} className={`flex min-w-0 flex-1 flex-col-reverse justify-end px-2.5 py-2 ${index ? "border-l border-edge/50" : ""}`}>
							<dt className="text-micro text-fg-2 text-pretty">{t(label)}</dt>
							<dd className={`text-base font-semibold tabular-nums ${label === "contextPanel.mcp.here" && count ? "text-success-strong" : ""}`}>{count}</dd>
						</div>
					))}
				</dl>
			)}
			{foreign ? (
				<Note testId="context-mcp-foreign">{t("contextPanel.mcp.foreign")}</Note>
			) : (
				<>
					{cacheNote && approved.length > 0 && <Note tone="plain">{cacheNote}</Note>}
					{approved.length > 0 && (
						<Group title={t("contextPanel.mcp.approvedTitle")} side={t("contextPanel.mcp.inThisChat")}>
							{approved.map((server) => <ServerRow key={server.name} name={server.name} items={items.filter((item) => item.group === server.name)} choices={choices} />)}
						</Group>
					)}
					{waiting.length > 0 && (
						<Group title={t("contextPanel.mcp.waiting")}>
							{waiting.map(({ name, state }) => (
								<li key={name} className={ROW}>
									<span className="min-w-0 flex-1">
										<span className="block truncate">{name}</span>
										<span className={`block text-micro ${state === "changed" ? "text-warning-strong" : "text-fg-3"}`}>{t(state === "changed" ? "contextPanel.mcp.changed" : "contextPanel.mcp.notApproved")}</span>
									</span>
									<SettingsAct action={state === "changed" ? "contextPanel.act.review" : "contextPanel.act.approve"} name={name} />
								</li>
							))}
						</Group>
					)}
					{known.status === "ready" && servers.length === 0 && found.length === 0 && <p className="text-xs text-fg-3">{t("contextPanel.mcp.none")}</p>}
				</>
			)}
			{!foreign && found.length > 0 && (
				<Group title={t("contextPanel.mcp.foundTitle")} note={t("contextPanel.mcp.foundNote")}>
					{found.map((server) => (
						<li key={`${server.app}\u0000${server.name}`} className={ROW} data-testid="context-mcp-found">
							<span className="min-w-0 flex-1">
								<span className="block truncate">{server.name}</span>
								<span className="block text-micro text-fg-3">{[MCP_IMPORT_APP_NAMES[server.app], server.unsupported && t("contextPanel.mcp.cantRun")].filter(Boolean).join(" · ")}</span>
							</span>
							{!server.unsupported && <SettingsAct action="contextPanel.act.import" name={server.name} />}
						</li>
					))}
				</Group>
			)}
			{!foreign && !!discovery?.unreadable.length && (
				<p className="pt-1 text-xs text-fg-3 text-pretty">{t("contextPanel.mcp.unreadable", { apps: discovery.unreadable.map((app) => MCP_IMPORT_APP_NAMES[app]).join(", ") })}</p>
			)}
			<div className="mt-2 flex flex-col gap-1 border-t border-edge/60 pt-2 text-xs text-fg-3">
				{!foreign && approved.length > 0 && <p className="text-pretty">{t("contextPanel.mcp.help")}</p>}
				<button type="button" onClick={openMcpSettings} className={`flex items-center gap-1 self-start rounded py-0.5 font-medium text-accent hover:text-accent-emphasis ${RING}`} data-testid="context-mcp-settings">
					{t("contextPanel.mcp.settings")}
					<HarnessIcon name="external-link" className="size-3" />
				</button>
			</div>
		</Card>
	);
}

function Group({ title, side, note, children }: { title: string; side?: string; note?: string; children: ReactNode }) {
	return (
		<div className="pt-1.5">
			<div className="flex items-baseline pb-0.5">
				<h4 className="flex-1 text-xs font-medium text-fg-2">{title}</h4>
				{side && <span className="text-micro text-fg-3">{side}</span>}
			</div>
			<ul>{children}</ul>
			{note && <p className="text-xs text-fg-3 text-pretty">{note}</p>}
		</div>
	);
}

/** Approving and importing stay in Settings, behind its consent: this only goes there. */
function SettingsAct({ action, name }: { action: TranslationKey; name: string }) {
	const t = useT();
	return (
		<Act label={t("contextPanel.actInSettings", { action: t(action), name })} onClick={openMcpSettings}>
			{t(action)}
			<HarnessIcon name="external-link" className="size-3" />
		</Act>
	);
}

interface ToolRow {
	tool: string;
	detail?: string;
	tokens: number;
	/** In every request once the next message goes out. */
	loaded: boolean;
	/** A click that has not gone out yet. */
	waits: boolean;
}

/** One server's tools as the newest turn listed them, the loaded ones first. */
function toolRows(items: readonly HarnessContextItem[], { pending }: ContextChoices): ToolRow[] {
	return items.filter((item) => item.name !== item.group).map((item): ToolRow => {
		const click = pending.tools.find(({ tool }) => tool === item.name);
		return { tool: item.name, detail: item.detail, tokens: approxTokens(item.chars || (item.onDemandChars ?? 0)), loaded: click?.loaded ?? !item.onDemand, waits: !!click };
	}).sort((a, b) => Number(b.loaded !== b.waits) - Number(a.loaded !== a.waits) || a.tool.localeCompare(b.tool));
}

function ToolState({ row }: { row: ToolRow }) {
	const t = useT();
	const state: [TranslationKey, string] | null = row.waits
		? [row.loaded ? "contextPanel.skillState.willLoad" : "contextPanel.skillState.willLeave", "text-accent"]
		: row.loaded ? ["contextPanel.skillState.here", "text-success-strong"] : null;
	return (
		<span className="block truncate text-micro tabular-nums text-fg-3" title={row.detail}>
			{state && <><span className={state[1]}>{t(state[0])}</span>{" · "}</>}
			{[`≈${formatTokens(row.tokens)}`, row.detail].filter(Boolean).join(" · ")}
		</span>
	);
}

function ToolAct({ row, name, disabled, onClick }: { row: ToolRow; name: string; disabled: boolean; onClick: () => void }) {
	const t = useT();
	const action = t(row.waits ? (row.loaded ? "contextPanel.act.cancel" : "contextPanel.act.keep") : row.loaded ? "contextPanel.act.unload" : "contextPanel.act.load");
	return <Act label={t("contextPanel.actOn", { action, name })} tone={row.loaded ? "quiet" : "accent"} disabled={disabled} onClick={onClick} testId="context-tool-act">{action}</Act>;
}

function ServerRow({ name, items, choices }: { name: string; items: HarnessContextItem[]; choices: ContextChoices }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const [all, setAll] = useState(false);
	const detailId = useId();
	const on = !choices.chosen.serversOff.includes(name);
	const trouble = items.find((item) => item.mcpState);
	const tools = toolRows(items, choices);
	const loaded = tools.filter((tool) => tool.loaded);
	const weight = loaded.reduce((total, tool) => total + tool.tokens, 0);
	const failed = on && trouble?.mcpState === "failed";
	const line = !on ? t("contextPanel.mcp.off")
		: choices.applied.serversOff.includes(name) || items.length === 0 ? t("contextPanel.mcp.next")
		: failed ? t("contextPanel.mcpFailed")
		: trouble ? t("contextPanel.mcpPending")
		: tools.length === 0 ? t("contextPanel.noTools")
		: [t("contextPanel.mcp.toolsOf", { on: loaded.length, all: tools.length }), weight > 0 && `≈${formatTokens(weight)}`].filter(Boolean).join(" · ");
	const shown = all ? tools : tools.slice(0, FIRST_TOOLS);
	return (
		<li className="border-t border-edge/40 py-1 first:border-t-0" data-testid="context-server">
			<div className="flex items-center gap-1">
				<RowToggle open={open} onToggle={() => setOpen(!open)} controls={detailId}>
					<span className={`block truncate ${on ? "" : "text-fg-2"}`}>{name}</span>
					<span className={`block text-micro tabular-nums ${failed ? "text-danger" : "text-fg-3"}`}>{line}</span>
				</RowToggle>
				<Switch on={on} disabled={!choices.ready} label={t("contextPanel.mcp.serverSwitch", { name })} onToggle={() => choices.change({ kind: "server", server: name, on: !on })} testId="context-server-on" />
			</div>
			{open && (
				<div id={detailId} className="pb-1.5 pl-[18px] text-xs text-fg-2">
					{!on ? <p className="text-pretty">{t("contextPanel.mcp.offHelp")}</p>
						: trouble?.detail ? <p className="break-words">{trouble.detail}</p>
						: tools.length === 0 ? <p className="text-pretty">{t("contextPanel.mcp.notYet")}</p>
						: (
							<>
								<ul>
									{shown.map((row) => (
										<li key={row.tool} className="flex items-center gap-1 py-0.5" data-testid="context-tool">
											<span className="min-w-0 flex-1">
												<span className={`block truncate font-mono ${row.loaded ? "text-fg" : "text-fg-2"}`}>{toolLabel(row.tool, name)}</span>
												<ToolState row={row} />
											</span>
											<ToolAct row={row} name={toolLabel(row.tool, name)} disabled={!choices.ready} onClick={() => choices.change({ kind: "tool", server: name, tool: row.tool, loaded: !row.loaded })} />
										</li>
									))}
								</ul>
								{tools.length > shown.length && <div className="-ml-1.5"><Act onClick={() => setAll(true)}>{t("contextPanel.showMore", { more: tools.length - shown.length })}</Act></div>}
							</>
						)}
				</div>
			)}
		</li>
	);
}
