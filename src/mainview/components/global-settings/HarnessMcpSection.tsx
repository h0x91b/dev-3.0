import { useCallback, useEffect, useState } from "react";
import type { HarnessMcpDiscovery, HarnessMcpOverview, HarnessMcpServerView, HarnessMcpState, HarnessMcpTestResult } from "../../../shared/harness-mcp";
import type { TFunction, TranslationKey } from "../../i18n";
import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { toast } from "../../toast";
import { MCP_SETTINGS_ANCHOR } from "../../harness/mcp-settings";
import { isRemote } from "../../utils/platform";
import HarnessMcpConsentModal from "./HarnessMcpConsentModal";
import HarnessMcpImportModal from "./HarnessMcpImportModal";
import HarnessMcpServerModal from "./HarnessMcpServerModal";
import { MCP_IMPORT_APP_NAMES, mcpSourceLine, mcpTargetLine } from "./harness-mcp-lines";
import SettingsEntry from "./SettingsEntry";
import SettingsSection from "./SettingsSection";
import SettingsToggle from "./SettingsToggle";

const PRESS = "transition-[color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";
const SECONDARY = `px-3 py-1.5 text-sm rounded-lg border border-edge text-fg hover:bg-raised-hover disabled:opacity-50 ${PRESS}`;
const GHOST = `px-2.5 py-1.5 text-sm rounded-lg text-fg-2 hover:text-fg hover:bg-raised-hover disabled:opacity-50 ${PRESS}`;

const CHIP: Record<HarnessMcpState, { key: TranslationKey; className: string }> = {
	off: { key: "harness.mcp.state.off", className: "bg-raised text-fg-3 border border-edge" },
	on: { key: "harness.mcp.state.on", className: "bg-accent/15 text-accent" },
	changed: { key: "harness.mcp.state.changed", className: "bg-warning/15 text-warning-strong" },
};

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

type TestState = { running: true } | { running: false; result: HarnessMcpTestResult };

/**
 * Settings → Extensions → MCP servers, shown while dev3 Agent (beta) is on. Turning a server on goes through
 * a consent bound to the exact definition; remote sessions may only test, switch off or remove (D12).
 * `decisions/2026/12/21/harness-mcp-servers.md`.
 */
export default function HarnessMcpSection({ t }: { t: TFunction }) {
	const remote = isRemote();
	const [overview, setOverview] = useState<HarnessMcpOverview | null>(null);
	const [busy, setBusy] = useState(false);
	const [editing, setEditing] = useState<{ server: HarnessMcpServerView | null } | null>(null);
	const [consent, setConsent] = useState<HarnessMcpServerView | null>(null);
	const [importing, setImporting] = useState(false);
	const [tests, setTests] = useState<Record<string, TestState>>({});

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

	const [discovery, setDiscovery] = useState<HarnessMcpDiscovery | null>(null);
	// Read again whenever dev3's own list changes: an imported server is no longer "not added".
	useEffect(() => {
		if (remote || !overview) return;
		let live = true;
		api.request.discoverHarnessMcpServers().then((next) => live && setDiscovery(next), () => {});
		return () => {
			live = false;
		};
	}, [remote, overview]);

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

	const forgetTest = (name: string) => setTests(({ [name]: _gone, ...rest }) => rest);

	const test = useCallback(async (name: string) => {
		setTests((prev) => ({ ...prev, [name]: { running: true } }));
		let result: HarnessMcpTestResult;
		try {
			result = await api.request.testHarnessMcpServer({ name });
		} catch (err) {
			result = { ok: false, error: errorText(err), durationMs: 0 };
		}
		setTests((prev) => ({ ...prev, [name]: { running: false, result } }));
	}, []);

	const remove = useCallback(async (server: HarnessMcpServerView) => {
		const ok = await confirm({
			title: t("harness.mcp.removeTitle", { name: server.name }),
			message: t("harness.mcp.removeMessage"),
			confirmLabel: t("harness.mcp.remove"),
			danger: true,
		});
		if (!ok) return;
		forgetTest(server.name);
		await run(() => api.request.removeHarnessMcpServer({ name: server.name }));
	}, [run, t]);

	const servers = overview?.servers ?? [];
	const importable = (discovery?.found ?? []).some((server) => !server.added && !server.unsupported);

	return (
		<SettingsSection title={t("harness.mcp.title")} description={t("harness.mcp.desc")}>
			<SettingsEntry anchor={MCP_SETTINGS_ANCHOR}>
				<div className="space-y-3">
					{servers.length === 0 ? (
						<p className="text-fg-3 text-sm" data-testid="harness-mcp-empty">{overview ? t("harness.mcp.empty") : null}</p>
					) : (
						<ul className="divide-y divide-edge/50 rounded-xl border border-edge" data-testid="harness-mcp-servers">
							{servers.map((server) => (
								<ServerRow
									key={server.name}
									t={t}
									server={server}
									test={tests[server.name]}
									remote={remote}
									busy={busy}
									onToggle={() => {
										if (server.state === "off") {
											setConsent(server);
											return;
										}
										forgetTest(server.name);
										void run(() => api.request.disableHarnessMcpServer({ name: server.name }));
									}}
									onReview={() => setConsent(server)}
									onTest={() => void test(server.name)}
									onEdit={() => setEditing({ server })}
									onRemove={() => void remove(server)}
								/>
							))}
						</ul>
					)}
					{!remote && <FoundServers t={t} discovery={discovery} importable={importable} busy={busy} onImport={() => setImporting(true)} />}
					{remote ? (
						<p className="text-fg-muted text-xs" data-testid="harness-mcp-remote">{t("harness.mcp.remoteNote")}</p>
					) : (
						<div className="flex flex-wrap items-center gap-2">
							<button type="button" disabled={busy} onClick={() => setEditing({ server: null })} data-testid="harness-mcp-add" className={SECONDARY}>
								{t("harness.mcp.add")}
							</button>
							{/* One way in: servers found above bring their own button. */}
							{!importable && (
								<button type="button" disabled={busy} onClick={() => setImporting(true)} data-testid="harness-mcp-import" className={GHOST}>
									{t("harness.mcp.import")}
								</button>
							)}
						</div>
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
						forgetTest(saved.name);
						if (editing.server && editing.server.name !== saved.name) forgetTest(editing.server.name);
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
						const { name, hash } = consent;
						setConsent(null);
						void run(async () => {
							await api.request.approveHarnessMcpServer({ name, hash });
							forgetTest(name);
							toast.success(t("harness.mcp.turnedOn", { name }), { source: "settings" });
						});
					}}
				/>
			)}
			{importing && (
				<HarnessMcpImportModal
					onCancel={() => setImporting(false)}
					onImported={(count) => {
						setImporting(false);
						toast.success(t.plural("harness.mcp.import.done", count), { source: "settings" });
						void refresh();
					}}
				/>
			)}
		</SettingsSection>
	);
}

/** Servers other apps on this computer have set up: names only, read from their settings; nothing starts from here. */
function FoundServers({ t, discovery, importable, busy, onImport }: { t: TFunction; discovery: HarnessMcpDiscovery | null; importable: boolean; busy: boolean; onImport: () => void }) {
	const found = (discovery?.found ?? []).filter((server) => !server.added);
	const unreadable = discovery?.unreadable ?? [];
	if (found.length === 0 && unreadable.length === 0) return null;
	return (
		<div className="rounded-xl border border-edge px-4 py-2.5" data-testid="harness-mcp-discovered">
			{found.length > 0 && (
				<>
					<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
						<h4 className="text-fg text-sm font-semibold">{t("contextPanel.mcp.foundTitle")}</h4>
						{importable && <button type="button" disabled={busy} onClick={onImport} className={SECONDARY} data-testid="harness-mcp-discovered-import">{t("harness.mcp.found.choose")}</button>}
					</div>
					<ul className="mt-1">
						{found.map((server) => (
							<li key={`${server.app}\u0000${server.name}`} className="flex flex-wrap items-baseline gap-x-2 py-0.5 text-sm">
								<span className="min-w-0 break-words text-fg">{server.name}</span>
								<span className="text-fg-3 text-xs">{[MCP_IMPORT_APP_NAMES[server.app], server.unsupported && t("contextPanel.mcp.cantRun")].filter(Boolean).join(" · ")}</span>
							</li>
						))}
					</ul>
					<p className="mt-1 text-fg-3 text-xs text-pretty">{t("contextPanel.mcp.foundNote")}</p>
				</>
			)}
			{unreadable.length > 0 && <p className="text-fg-3 text-xs text-pretty">{t("contextPanel.mcp.unreadable", { apps: unreadable.map((app) => MCP_IMPORT_APP_NAMES[app]).join(", ") })}</p>}
		</div>
	);
}

function ServerRow({ t, server, test, remote, busy, onToggle, onReview, onTest, onEdit, onRemove }: {
	t: TFunction;
	server: HarnessMcpServerView;
	test: TestState | undefined;
	remote: boolean;
	busy: boolean;
	onToggle: () => void;
	onReview: () => void;
	onTest: () => void;
	onEdit: () => void;
	onRemove: () => void;
}) {
	const chip = CHIP[server.state];
	const blocked = server.problems.length > 0;
	// Remote may only move it towards off (D12); a definition with problems cannot be approved at all.
	const toggleDisabled = busy || (server.state === "off" && (remote || blocked));
	return (
		<li className="px-4 py-2.5 space-y-1.5" data-testid={`harness-mcp-row-${server.name}`}>
			<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2 min-w-0">
						<span className="text-fg text-sm font-semibold truncate">{server.name}</span>
						<span className={`shrink-0 px-1.5 py-0.5 rounded text-xs font-medium ${chip.className}`} data-testid="harness-mcp-state">
							{t(chip.key)}
						</span>
					</div>
					<p className="text-fg-2 text-xs font-mono truncate mt-0.5" title={mcpTargetLine(server)}>
						<span className="streamer-private">{mcpTargetLine(server)}</span>
					</p>
					<p className="text-fg-3 text-xs truncate">
						<span className="streamer-private">{mcpSourceLine(server.source, t)}</span>
					</p>
				</div>
				<div className="flex items-center gap-1.5">
					{server.state === "changed" && !remote && !blocked && (
						<button type="button" disabled={busy} onClick={onReview} className={SECONDARY} data-testid="harness-mcp-review">
							{t("harness.mcp.review")}
						</button>
					)}
					{server.state === "on" && (
						<button type="button" disabled={busy || test?.running === true} onClick={onTest} className={GHOST} data-testid="harness-mcp-test">
							{test?.running ? t("harness.mcp.testing") : t("harness.mcp.test")}
						</button>
					)}
					{!remote && (
						<button type="button" disabled={busy} onClick={onEdit} className={GHOST} data-testid="harness-mcp-edit">
							{t("harness.mcp.edit")}
						</button>
					)}
					<button
						type="button"
						disabled={busy}
						onClick={onRemove}
						data-testid="harness-mcp-remove"
						className={`px-2.5 py-1.5 text-sm rounded-lg text-fg-3 hover:text-danger hover:bg-danger/10 focus-visible:text-danger disabled:opacity-50 ${PRESS}`}
					>
						{t("harness.mcp.remove")}
					</button>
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
			{test && !test.running && <TestLine t={t} result={test.result} />}
		</li>
	);
}

function TestLine({ t, result }: { t: TFunction; result: HarnessMcpTestResult }) {
	if (!result.ok) {
		return (
			<p className="text-danger text-xs break-words whitespace-pre-line" role="status" data-testid="harness-mcp-test-result">
				{t("harness.mcp.testFailed", { error: result.error })}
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
