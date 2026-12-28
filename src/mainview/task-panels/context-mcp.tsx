import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import type { HarnessContextItem } from "../../shared/harness-context";
import { approxTokens } from "../../shared/harness-context";
import type { HarnessMcpOverview, HarnessMcpServerView } from "../../shared/harness-mcp";
import HarnessMcpConsentModal from "../components/global-settings/HarnessMcpConsentModal";
import { MCP_IMPORT_APP_NAMES, mcpSourceLine, mcpTargetClass, mcpTargetLine } from "../components/global-settings/harness-mcp-lines";
import { formatTokens } from "../harness/composer-commands";
import { HarnessIcon } from "../harness/HarnessIcon";
import { checkMcpServer, forgetMcpCheck, type McpCheck, useMcpChecks } from "../harness/mcp-checks";
import { openMcpSettings } from "../harness/mcp-settings";
import type { TranslationKey } from "../i18n";
import { useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { isRemote } from "../utils/platform";
import type { ContextChoices } from "./context-choices";
import { Act, Card, Note, RING, RowToggle } from "./context-parts";
import { toolLabel } from "./context-pending";

const FIRST_TOOLS = 4;

type Known = { status: "loading" | "failed" } | ({ status: "ready" } & HarnessMcpOverview);

/** Every server the user has, in dev3's list or in another app. Reads settings only; nothing starts. */
function useMcpServers(readKey: string): { known: Known; reload: () => void } {
	const [known, setKnown] = useState<Known>({ status: "loading" });
	const [reads, setReads] = useState(0);
	useEffect(() => {
		let live = true;
		api.request.listHarnessMcpServers().then((next) => live && setKnown({ status: "ready", ...next }), () => live && setKnown({ status: "failed" }));
		return () => {
			live = false;
		};
	}, [readKey, reads]);
	return { known, reload: useCallback(() => setReads((count) => count + 1), []) };
}

/** Whether the chat has the server: on in every chat and not taken out here, or loaded here under a consent that still stands. */
const has = (server: HarnessMcpServerView, { serversOff, serversOn }: ContextChoices["chosen"]) =>
	server.state === "on" ? !serversOff.includes(server.name) : server.state === "off" && !!server.approval && serversOn[server.name] === server.approval;

/** What a click acts on: the server as shown, or with the settings its app has for it by now. */
const pickOf = (server: HarnessMcpServerView, hash = server.hash) => ({ name: server.name, hash, ...(server.found ? { found: server.found } : {}) });

/**
 * The chat's MCP servers, worked like its skills: Load and Unload in the row, for this chat and from its next message on.
 * The click on Load is the consent for a server the user's own app settings hold; any other shows its whole definition
 * first (`decisions/2026/12/28/one-click-mcp-servers.md`).
 */
export function McpCard({ id, projectId, taskId, items, manifestAt, running, choices, foreign, readKey }: { id: string; projectId: string; taskId: string; items: HarnessContextItem[]; manifestAt: number; running: boolean; choices: ContextChoices; foreign: boolean; readKey: string }) {
	const t = useT();
	const [locale] = useLocale();
	const { known, reload } = useMcpServers(readKey);
	const checks = useMcpChecks();
	const [asking, setAsking] = useState<HarnessMcpServerView | null>(null);
	const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
	const { compare } = new Intl.Collator(locale, { sensitivity: "accent" });
	// By what the newest message went out with, never by a waiting click: the row stays under the pointer. What cannot run is last.
	const rank = (server: HarnessMcpServerView) => (server.problems.length ? 2 : has(server, choices.applied) ? 0 : 1);
	const servers = (known.status === "ready" ? [...known.servers] : []).sort((a, b) => rank(a) - rank(b) || compare(a.name, b.name));
	const on = foreign ? [] : servers.filter((server) => has(server, choices.chosen));
	const tokens = items.reduce((total, item) => total + item.chars, 0);

	const load = async (server: HarnessMcpServerView, how: { hash?: string; reviewed?: true } = {}) => {
		const everyChat = server.state !== "off";
		if (server.state !== "on" && !server.trusted && !server.approval && !how.reviewed) return setAsking(server);
		setBusy((names) => new Set(names).add(server.name));
		try {
			let name = server.name;
			if (server.state !== "on" || how.hash) {
				const pick = { ...pickOf(server, how.hash), ...(how.reviewed ? { reviewed: true as const } : {}) };
				({ name } = await (everyChat ? api.request.approveHarnessMcpServer(pick) : api.request.loadHarnessMcpServer({ projectId, taskId, server: pick })));
			}
			if (everyChat && choices.chosen.serversOff.includes(name)) choices.change({ kind: "server", server: name, on: true, shared: true });
			void checkMcpServer(name);
		} catch (error) {
			toast.error(t("contextPanel.changeFailed", { error: error instanceof Error ? error.message : String(error) }));
		}
		reload();
		setBusy((names) => new Set([...names].filter((name) => name !== server.name)));
	};
	const unload = (server: HarnessMcpServerView) => {
		forgetMcpCheck(server.name);
		choices.change({ kind: "server", server: server.name, on: false, shared: server.state === "on" });
	};

	const meta = [known.status === "ready" && !foreign && servers.length > 0 && t("contextPanel.mcp.meta", { on: on.length, all: servers.length }), !foreign && tokens > 0 && `≈${formatTokens(approxTokens(tokens))}`].filter(Boolean).join(" · ");
	return (
		<Card id={id} title={t("contextPanel.section.mcp")} meta={meta || undefined} testId="context-section-mcp">
			{known.status === "failed" && <p className="text-xs text-fg-3">{t("contextPanel.mcp.loadFailed")}</p>}
			{foreign ? (
				<Note testId="context-mcp-foreign">{t("contextPanel.mcp.foreign")}</Note>
			) : (
				<>
					<ul>
						{servers.map((server) => (
							<ServerRow
								key={server.found ?? server.name}
								server={server}
								items={items.filter((item) => item.group === server.name)}
								check={checks[server.name]}
								manifestAt={manifestAt}
								running={running}
								busy={busy.has(server.name)}
								choices={choices}
								onLoad={(hash) => void load(server, { hash })}
								onUnload={() => unload(server)}
							/>
						))}
					</ul>
					{known.status === "ready" && servers.length === 0 && <p className="text-xs text-fg-3">{t("contextPanel.mcp.none")}</p>}
					{known.status === "ready" && !!known.unreadable?.length && (
						<p className="pt-1 text-xs text-fg-3 text-pretty">{t("contextPanel.mcp.unreadable", { apps: known.unreadable.map((app) => MCP_IMPORT_APP_NAMES[app]).join(", ") })}</p>
					)}
				</>
			)}
			<div className="mt-2 flex flex-col gap-1 border-t border-edge/60 pt-2 text-xs text-fg-3">
				{!foreign && servers.length > 0 && <p className="text-pretty">{t(isRemote() ? "contextPanel.mcp.remote" : "contextPanel.mcp.help")}</p>}
				<button type="button" onClick={openMcpSettings} className={`flex items-center gap-1 self-start rounded py-0.5 font-medium text-accent hover:text-accent-emphasis ${RING}`} data-testid="context-mcp-settings">
					{t("contextPanel.mcp.settings")}
					<HarnessIcon name="external-link" className="size-3" />
				</button>
			</div>
			{asking && known.status === "ready" && createPortal(
				<HarnessMcpConsentModal
					server={asking}
					baseEnv={known.baseEnv}
					chatOnly={asking.state === "off"}
					onCancel={() => setAsking(null)}
					onConfirm={() => {
						setAsking(null);
						void load(asking, { reviewed: true });
					}}
				/>,
				document.body,
			)}
		</Card>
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

interface ServerStatus {
	text: string;
	tone: string;
	/** It did not answer: why, in a line of its own with Retry. */
	trouble?: string;
}

/** The newest word on a loaded server: the check made on the click, or what the newest turn saw. */
function statusOf(t: ReturnType<typeof useT>, { server, items, check, manifestAt, running, busy, choices }: { server: HarnessMcpServerView; items: HarnessContextItem[]; check: McpCheck | undefined; manifestAt: number; running: boolean; busy: boolean; choices: ContextChoices }): ServerStatus | null {
	if (busy || (check && !check.result)) return { text: t("contextPanel.mcp.starting"), tone: "text-accent" };
	if (!has(server, choices.chosen)) return null;
	const trouble = items.find((item) => item.mcpState);
	// A reply that ended before the server connected says nothing about it now.
	const seen = has(server, choices.applied) && items.length > 0 && (trouble?.mcpState !== "pending" || running);
	if (check?.result && (!seen || check.at > manifestAt)) {
		const { result } = check;
		if (result.ok) return { text: t.plural("contextPanel.mcp.on", result.tools.length), tone: "text-success-strong" };
		return result.offline
			? { text: t("contextPanel.mcp.offline"), tone: "text-danger", trouble: t("contextPanel.mcp.offlineHelp") }
			: { text: t("contextPanel.mcpFailed"), tone: "text-danger", trouble: result.error };
	}
	if (!seen) return { text: t("contextPanel.mcp.next"), tone: "text-accent" };
	if (trouble?.mcpState === "failed") return { text: t("contextPanel.mcpFailed"), tone: "text-danger", trouble: trouble.detail ?? "" };
	if (trouble) return { text: t("contextPanel.mcpPending"), tone: "text-fg-3" };
	const tools = toolRows(items, choices);
	return { text: t.plural("contextPanel.mcp.on", tools.length), tone: "text-success-strong" };
}

function ServerRow({ server, items, check, manifestAt, running, busy, choices, onLoad, onUnload }: { server: HarnessMcpServerView; items: HarnessContextItem[]; check: McpCheck | undefined; manifestAt: number; running: boolean; busy: boolean; choices: ContextChoices; onLoad: (hash?: string) => void; onUnload: () => void }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const detailId = useId();
	const { name, newer } = server;
	const loaded = has(server, choices.chosen);
	const status = statusOf(t, { server, items, check, manifestAt, running, busy, choices });
	const blocked = server.problems.length > 0;
	const target = mcpTargetLine(server);
	// A browser may bring back what runs in every chat; any other Load is a consent, and that is the desktop's.
	const canLoad = !blocked && (server.state === "on" || !isRemote());
	const act = (action: TranslationKey, run: () => void, tone: "accent" | "quiet" = "accent") => (
		<Act label={t("contextPanel.actOn", { action: t(action), name })} tone={tone} disabled={busy || !choices.ready} onClick={run} testId="context-server-act">{t(action)}</Act>
	);
	return (
		<li className="border-t border-edge/40 py-1 first:border-t-0" data-testid="context-server">
			<div className="flex items-center gap-1">
				<RowToggle open={open} onToggle={() => setOpen(!open)} controls={detailId}>
					<span className={`block truncate ${loaded ? "" : "text-fg-2"}`}>{name}</span>
					<span className="block text-micro tabular-nums text-fg-3" role="status">
						{status && <><span className={status.tone}>{status.text}</span>{" · "}</>}
						{mcpSourceLine(server, t)}
					</span>
					{target && !open && <span className={`block truncate font-mono text-micro text-fg-3 ${mcpTargetClass(server)}`} title={target}>{target}</span>}
				</RowToggle>
				{loaded ? act("contextPanel.act.unload", onUnload, "quiet") : canLoad && act(server.state === "changed" ? "contextPanel.act.review" : "contextPanel.act.load", () => onLoad())}
			</div>
			{blocked && <RowNote>{`${t("contextPanel.mcp.cantRun")}: ${server.problems.join(" ")}`}</RowNote>}
			{server.state === "changed" && !blocked && <RowNote>{t("contextPanel.mcp.changed")}</RowNote>}
			{status?.trouble !== undefined && (
				<RowNote side={act("sessionPanel.retry", () => void checkMcpServer(name))} testId="context-server-trouble">{status.trouble}</RowNote>
			)}
			{newer && !isRemote() && (
				<RowNote side={act("contextPanel.mcp.useNewer", () => onLoad(newer.hash))}>
					{t("contextPanel.mcp.newer", { app: mcpSourceLine(server, t) })} <span className={`font-mono text-micro ${newer.target.startsWith("http://") ? "" : "streamer-private"}`}>{newer.target}</span>
				</RowNote>
			)}
			{open && (
				<div id={detailId} className="flex flex-col gap-1.5 pb-1.5 pl-[18px] pt-0.5 text-xs text-fg-2">
					<ServerFacts server={server} />
					{loaded && <Tools name={name} items={items} known={check?.result?.ok ? check.result.tools.map((tool) => tool.name) : []} choices={choices} />}
				</div>
			)}
		</li>
	);
}

function RowNote({ children, side, testId }: { children: ReactNode; side?: ReactNode; testId?: string }) {
	return (
		<div className="flex items-start gap-1 pb-1 pl-[18px] text-xs text-fg-2" data-testid={testId}>
			<p className="min-w-0 flex-1 break-words py-1 text-pretty">{children}</p>
			{side}
		</div>
	);
}

/** What the server is, in full: it stands where a dialog would otherwise ask. */
function ServerFacts({ server }: { server: HarnessMcpServerView }) {
	const t = useT();
	const fields = [...(server.env ?? []), ...(server.headers ?? [])];
	const target = mcpTargetLine(server);
	const facts: [label: TranslationKey, value: string, className: string][] = [
		...(target ? [[server.transport === "http" ? "harness.mcp.consent.url" : "harness.mcp.consent.runs", target, `font-mono ${mcpTargetClass(server)}`] as [TranslationKey, string, string]] : []),
		...(server.transport === "stdio" && target ? [["harness.mcp.consent.folder", server.cwd ?? t("harness.mcp.consent.home"), "streamer-private"] as [TranslationKey, string, string]] : []),
		...(fields.length ? [[server.transport === "http" ? "harness.mcp.consent.headers" : "harness.mcp.consent.env", fields.map((field) => `${field.name} = ${field.shown}`).join("\n"), "whitespace-pre-line font-mono streamer-private"] as [TranslationKey, string, string]] : []),
		...(server.source.kind === "import" ? [["harness.mcp.consent.source", server.source.path, "font-mono streamer-private"] as [TranslationKey, string, string]] : []),
	];
	return (
		<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-micro">
			{facts.map(([label, value, className]) => (
				<div key={label} className="contents">
					<dt className="text-fg-3">{t(label)}</dt>
					<dd className={`break-words ${className}`}>{value}</dd>
				</div>
			))}
		</dl>
	);
}

/** The server's tools: what the newest turn listed, or before that the names the check brought. */
function Tools({ name, items, known, choices }: { name: string; items: HarnessContextItem[]; known: string[]; choices: ContextChoices }) {
	const t = useT();
	const [all, setAll] = useState(false);
	const tools = toolRows(items, choices);
	if (tools.length === 0) return known.length ? <p className="break-words font-mono text-micro">{known.join(", ")}</p> : <p className="text-pretty">{t("contextPanel.mcp.notYet")}</p>;
	const shown = all ? tools : tools.slice(0, FIRST_TOOLS);
	const loaded = tools.filter((tool) => tool.loaded);
	const weight = loaded.reduce((total, tool) => total + tool.tokens, 0);
	return (
		<div>
			<p className="tabular-nums text-fg-3">{[t("contextPanel.mcp.toolsOf", { on: loaded.length, all: tools.length }), weight > 0 && `≈${formatTokens(weight)}`].filter(Boolean).join(" · ")}</p>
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
		</div>
	);
}
