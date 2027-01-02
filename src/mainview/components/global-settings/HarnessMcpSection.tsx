import { useCallback, useEffect, useState } from "react";
import type { HarnessMcpOverview, HarnessMcpServerView, HarnessMcpState, HarnessMcpTestResult } from "../../../shared/harness-mcp";
import type { TFunction, TranslationKey } from "../../i18n";
import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { toast } from "../../toast";
import { checkMcpServer, forgetMcpCheck, type McpCheck, useMcpChecks } from "../../harness/mcp-checks";
import { MCP_SETTINGS_ANCHOR } from "../../harness/mcp-settings";
import { isRemote } from "../../utils/platform";
import HarnessMcpConsentModal from "./HarnessMcpConsentModal";
import HarnessMcpFiles from "./HarnessMcpFiles";
import HarnessMcpServerModal from "./HarnessMcpServerModal";
import { MCP_IMPORT_APP_NAMES, mcpSourceLine, mcpTargetClass, mcpTargetLine } from "./harness-mcp-lines";
import SettingsEntry from "./SettingsEntry";
import SettingsToggle from "./SettingsToggle";

const PRESS = "transition-[color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";
const SECONDARY = `px-3 py-1.5 text-sm rounded-lg border border-edge text-fg hover:bg-raised-hover disabled:opacity-50 ${PRESS}`;
const GHOST = `px-2.5 py-1.5 text-sm rounded-lg text-fg-2 hover:text-fg hover:bg-raised-hover disabled:opacity-50 ${PRESS}`;

/** Off needs no word: the switch says it. */
const CHIP: Record<Exclude<HarnessMcpState, "off">, { key: TranslationKey; className: string }> = {
	on: { key: "harness.mcp.state.on", className: "bg-accent/15 text-accent" },
	changed: { key: "harness.mcp.state.changed", className: "bg-warning/15 text-warning-strong" },
};

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/**
 * Settings → Agents → dev3 Agent → MCP servers: every server the user has, with a switch for all chats. One their other
 * apps have set up turns on with that one click; one typed in here shows its exact definition first. Remote sessions may
 * only test, switch off or remove (D12). `decisions/2026/12/28/one-click-mcp-servers.md`.
 */
export default function HarnessMcpSection({ t }: { t: TFunction }) {
	const remote = isRemote();
	const [overview, setOverview] = useState<HarnessMcpOverview | null>(null);
	const [busy, setBusy] = useState(false);
	const [editing, setEditing] = useState<{ server: HarnessMcpServerView | null } | null>(null);
	const [consent, setConsent] = useState<HarnessMcpServerView | null>(null);
	const checks = useMcpChecks();

	const refresh = useCallback(async () => {
		try {
			setOverview(await api.request.listHarnessMcpServers());
		} catch (err) {
			toast.error(t("harness.mcp.actionFailed", { error: errorText(err) }), { source: "settings" });
		}
	}, [t]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const run = useCallback(async (action: () => Promise<unknown>) => {
		setBusy(true);
		try {
			await action();
		} catch (err) {
			toast.error(t("harness.mcp.actionFailed", { error: errorText(err) }), { source: "settings" });
		} finally {
			setBusy(false);
			await refresh();
		}
	}, [refresh, t]);

	const turnOn = useCallback((server: HarnessMcpServerView, how: { hash?: string; reviewed?: true } = {}) => run(async () => {
		const { name } = await api.request.approveHarnessMcpServer({ name: server.name, hash: how.hash ?? server.hash, ...(server.found ? { found: server.found } : {}), ...(how.reviewed ? { reviewed: true } : {}) });
		void checkMcpServer(name);
	}), [run]);

	const remove = useCallback(async (server: HarnessMcpServerView) => {
		const ok = await confirm({
			title: t("harness.mcp.removeTitle", { name: server.name }),
			message: t("harness.mcp.removeMessage"),
			confirmLabel: t("harness.mcp.remove"),
			danger: true,
		});
		if (!ok) return;
		forgetMcpCheck(server.name);
		await run(() => api.request.removeHarnessMcpServer({ name: server.name }));
	}, [run, t]);

	// By name, whether dev3 has it yet or not: a row stays under the switch that was just clicked.
	const servers = [...(overview?.servers ?? [])].sort((a, b) => Number(a.problems.length > 0) - Number(b.problems.length > 0) || a.name.localeCompare(b.name));

	return (
		<>
			<SettingsEntry anchor={MCP_SETTINGS_ANCHOR}>
				<p className="text-fg text-sm font-semibold mb-2">{t("harness.mcp.title")}</p>
				<p className="text-fg-3 text-sm mb-3">{t("harness.mcp.desc")}</p>
				<div className="space-y-3">
					{servers.length === 0 ? (
						<p className="text-fg-3 text-sm" data-testid="harness-mcp-empty">{overview ? t(remote ? "contextPanel.mcp.none" : "harness.mcp.empty") : null}</p>
					) : (
						<ul className="divide-y divide-edge/50 rounded-xl border border-edge" data-testid="harness-mcp-servers">
							{servers.map((server) => (
								<ServerRow
									key={server.found ?? server.name}
									t={t}
									server={server}
									check={checks[server.name]}
									remote={remote}
									busy={busy}
									onToggle={() => {
										if (server.state === "off") return server.trusted ? void turnOn(server) : setConsent(server);
										forgetMcpCheck(server.name);
										void run(() => api.request.disableHarnessMcpServer({ name: server.name }));
									}}
									onReview={() => setConsent(server)}
									onTest={() => void checkMcpServer(server.name)}
									onNewer={(hash) => void turnOn(server, { hash })}
									onEdit={() => setEditing({ server })}
									onRemove={() => void remove(server)}
								/>
							))}
						</ul>
					)}
					<HarnessMcpFiles files={overview?.files} />
					{!!overview?.unreadable?.length && <p className="text-fg-3 text-xs text-pretty">{t("contextPanel.mcp.unreadable", { apps: overview.unreadable.map((app) => MCP_IMPORT_APP_NAMES[app]).join(", ") })}</p>}
					{remote ? (
						<p className="text-fg-muted text-xs" data-testid="harness-mcp-remote">{t("harness.mcp.remoteNote")}</p>
					) : (
						<button type="button" disabled={busy} onClick={() => setEditing({ server: null })} data-testid="harness-mcp-add" className={SECONDARY}>
							{t("harness.mcp.add")}
						</button>
					)}
				</div>
			</SettingsEntry>

			{editing && overview && (
				<HarnessMcpServerModal
					server={editing.server}
					baseEnv={overview.baseEnv}
					onCancel={() => setEditing(null)}
					onSaved={(saved, isNew) => {
						setEditing(null);
						forgetMcpCheck(saved.name);
						if (editing.server && editing.server.name !== saved.name) forgetMcpCheck(editing.server.name);
						if (isNew) toast.success(t("harness.mcp.form.saved", { name: saved.name }), { source: "settings" });
						void refresh();
					}}
				/>
			)}
			{consent && overview && (
				<HarnessMcpConsentModal
					server={consent}
					baseEnv={overview.baseEnv}
					onCancel={() => setConsent(null)}
					onConfirm={() => {
						setConsent(null);
						void turnOn(consent, { reviewed: true });
					}}
				/>
			)}
		</>
	);
}

function ServerRow({ t, server, check, remote, busy, onToggle, onReview, onTest, onNewer, onEdit, onRemove }: {
	t: TFunction;
	server: HarnessMcpServerView;
	check: McpCheck | undefined;
	remote: boolean;
	busy: boolean;
	onToggle: () => void;
	onReview: () => void;
	onTest: () => void;
	onNewer: (hash: string) => void;
	onEdit: () => void;
	onRemove: () => void;
}) {
	const chip = server.state === "off" ? null : CHIP[server.state];
	const starting = !!check && !check.result;
	const failed = check?.result?.ok === false;
	const blocked = server.problems.length > 0;
	// Remote may only move it towards off (D12); a definition with problems cannot be approved at all.
	const toggleDisabled = busy || (server.state === "off" && (remote || blocked));
	return (
		<li className="px-4 py-2.5 space-y-1.5" data-testid={`harness-mcp-row-${server.name}`}>
			<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2 min-w-0">
						<span className="text-fg text-sm font-semibold truncate">{server.name}</span>
						{chip && (
							<span className={`shrink-0 px-1.5 py-0.5 rounded text-xs font-medium ${chip.className}`} data-testid="harness-mcp-state">
								{t(chip.key)}
							</span>
						)}
					</div>
					<p className="text-fg-2 text-xs font-mono truncate mt-0.5" title={mcpTargetLine(server)}>
						<span className={mcpTargetClass(server)}>{mcpTargetLine(server)}</span>
					</p>
					<p className="text-fg-3 text-xs text-pretty">{mcpSourceLine(server, t)}</p>
				</div>
				<div className="flex items-center gap-1.5">
					{server.state === "changed" && !remote && !blocked && (
						<button type="button" disabled={busy} onClick={onReview} className={SECONDARY} data-testid="harness-mcp-review">
							{t("harness.mcp.review")}
						</button>
					)}
					{server.state === "on" && (
						<button type="button" disabled={busy || starting} onClick={onTest} className={GHOST} data-testid="harness-mcp-test">
							{t(starting ? "contextPanel.mcp.starting" : failed ? "sessionPanel.retry" : "harness.mcp.test")}
						</button>
					)}
					{!remote && !server.found && (
						<button type="button" disabled={busy} onClick={onEdit} className={GHOST} data-testid="harness-mcp-edit">
							{t("harness.mcp.edit")}
						</button>
					)}
					{/* One of another app's stays in the list as long as it is there: off is all there is to do. */}
					{!server.trusted && !server.found && <button
						type="button"
						disabled={busy}
						onClick={onRemove}
						data-testid="harness-mcp-remove"
						className={`px-2.5 py-1.5 text-sm rounded-lg text-fg-3 hover:text-danger hover:bg-danger/10 focus-visible:text-danger disabled:opacity-50 ${PRESS}`}
					>
						{t("harness.mcp.remove")}
					</button>}
					<span className="pl-1.5">
						<SettingsToggle
							checked={server.state !== "off"}
							disabled={toggleDisabled}
							ariaLabel={t("harness.mcp.enableAria", { name: server.name })}
							onToggle={onToggle}
						/>
					</span>
				</div>
			</div>
			{blocked && <p className="text-danger text-xs break-words">{t("harness.mcp.problems", { problems: server.problems.join(" ") })}</p>}
			{!blocked && server.state === "changed" && <p className="text-warning-strong text-xs">{t("harness.mcp.changedDetail")}</p>}
			{server.newer && !remote && server.state !== "off" && (
				<p className="flex flex-wrap items-baseline gap-x-2 text-fg-2 text-xs">
					<span className="min-w-0 break-words">{t("contextPanel.mcp.newer", { app: mcpSourceLine(server, t) })} <span className="font-mono streamer-private">{server.newer.target}</span></span>
					<button type="button" disabled={busy} onClick={() => server.newer && onNewer(server.newer.hash)} className="rounded font-medium text-accent hover:text-accent-emphasis">{t("contextPanel.mcp.useNewer")}</button>
				</p>
			)}
			{check?.result && server.state === "on" && <TestLine t={t} result={check.result} />}
		</li>
	);
}

function TestLine({ t, result }: { t: TFunction; result: HarnessMcpTestResult }) {
	if (!result.ok) {
		return (
			<p className="text-danger text-xs break-words whitespace-pre-line" role="status" data-testid="harness-mcp-test-result">
				{result.offline ? `${t("contextPanel.mcp.offline")}. ${t("contextPanel.mcp.offlineHelp")}` : t("harness.mcp.testFailed", { error: result.error })}
			</p>
		);
	}
	const seconds = (result.durationMs / 1000).toFixed(1);
	return (
		<p className="text-fg-2 text-xs break-words" role="status" data-testid="harness-mcp-test-result">
			{t.plural("harness.mcp.testOk", result.tools.length, { seconds, tools: result.tools.map((tool) => tool.name).join(", ") })}
		</p>
	);
}
