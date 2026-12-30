import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { KANBAN_VIEW_ID } from "../../../shared/board-view-state";
import { contributesToHarness, EXTENSION_AUTHOR_GUIDE_URL, EXTENSION_CHANGED_ERROR, type ExtensionSource, type ExtensionTrustReason, type ExtensionsOverview, type InstalledExtension } from "../../../shared/extensions";
import type { ExtensionFailureEvent } from "../../../shared/extension-failures";
import type { TFunction, TranslationKey } from "../../i18n";
import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { toast } from "../../toast";
import { openFolderPicker } from "../../folder-picker";
import { isRemote } from "../../utils/platform";
import { BUILTIN_BOARD_VIEWS } from "../../board-views/builtins";
import {
	clearExtensionFailure,
	getPluginsSnapshot,
	subscribePlugins,
	syncPlugins,
	type ExtensionLoadState,
} from "../../plugins/runtime";
import ExtensionDropArea, { type DroppedExtension } from "./ExtensionDropArea";
import ExtensionConsentModal, { type ExtensionConsentRequest } from "./ExtensionConsentModal";
import { useExtensionInstall } from "./useExtensionInstall";
import SettingsEntry from "./SettingsEntry";
import SettingsSection from "./SettingsSection";
import SettingsToggle from "./SettingsToggle";

const PRESS = "transition-[color,background-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96]";

const SETTINGS_ORIGIN = { source: "settings" } as const;

type ChipTone = "accent" | "muted" | "warning" | "danger";

const CHIP_CLASSES: Record<ChipTone, string> = {
	accent: "bg-accent/15 text-accent",
	muted: "bg-raised text-fg-3 border border-edge",
	warning: "bg-warning/15 text-warning-strong",
	danger: "bg-danger/15 text-danger",
};

function statusChip(ext: InstalledExtension, load: ExtensionLoadState | undefined, extensionsOn: boolean): { key: TranslationKey; tone: ChipTone } {
	if (ext.status === "invalid") return { key: "extensions.status.invalid", tone: "danger" };
	if (ext.status === "incompatible") return { key: "extensions.status.incompatible", tone: "warning" };
	if (ext.status === "untrusted") return { key: "extensions.status.untrusted", tone: "warning" };
	if (ext.status === "disabled") return { key: "extensions.status.disabled", tone: "muted" };
	if (!extensionsOn) return { key: "extensions.status.off", tone: "muted" };
	if (load?.state === "failed") return { key: "extensions.status.failed", tone: "danger" };
	return { key: "extensions.status.active", tone: "accent" };
}

function untrustedDetail(ext: InstalledExtension, t: TFunction): string {
	const reason = t(TRUST_REASON_KEYS[ext.trustReason ?? "never-trusted"]);
	return ext.disabled ? `${reason} ${t("extensions.untrustedStaysOff")}` : reason;
}

const TRUST_REASON_KEYS: Record<ExtensionTrustReason, TranslationKey> = {
	"never-trusted": "extensions.trustReason.neverTrusted",
	unverified: "extensions.trustReason.unverified",
	changed: "extensions.trustReason.changed",
};

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/**
 * Settings → Extensions (spec §5): the kill switch first, then the built-in
 * views, then installed extensions and "Install from folder…". Remote sessions
 * see it read-only, except that they may switch extensions off (D12); the host
 * refuses the rest on its own, this only keeps the controls honest.
 */
export default function ExtensionsSettingsSection({ t, onOpenMcpServers }: {
	t: TFunction;
	/** Leads to the MCP servers on dev3 Agent's page; absent while dev3 Agent is off. */
	onOpenMcpServers?: () => void;
}) {
	const remote = isRemote();
	const runtime = useSyncExternalStore(subscribePlugins, getPluginsSnapshot);
	const [overview, setOverview] = useState<ExtensionsOverview | null>(runtime.overview);
	const [consent, setConsent] = useState<(ExtensionConsentRequest & { onConfirm: () => Promise<void> }) | null>(null);
	const [acting, setBusy] = useState(false);

	const refresh = useCallback(async () => {
		const next = await syncPlugins();
		if (next) setOverview(next);
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const run = useCallback(async (action: () => Promise<unknown>) => {
		setBusy(true);
		try {
			await action();
		} catch (err) {
			const text = errorText(err);
			toast.error(text.includes(EXTENSION_CHANGED_ERROR) ? t("extensions.changedWhileReviewing") : t("extensions.actionFailed", { error: text }), { source: "settings" });
		} finally {
			setBusy(false);
			await refresh();
		}
	}, [refresh, t]);

	const { start, busy: installing, dialog: installDialog } = useExtensionInstall({ origin: SETTINGS_ORIGIN, onSettled: refresh });
	const install = useCallback((source: ExtensionSource) => start({ inspect: () => api.request.inspectExtension(source), source }), [start]);

	const pickAndInstall = useCallback(async () => {
		const path = await openFolderPicker({ title: t("extensions.pickTitle"), find: "extension" });
		if (path) await install({ path });
	}, [install, t]);

	const installDropped = useCallback(async (reading: Promise<DroppedExtension>) => {
		const dropped = await reading.catch((err) => {
			toast.error(t("extensions.inspectFailed", { error: errorText(err) }), SETTINGS_ORIGIN);
			return null;
		});
		if (!dropped) return;
		if ("refusal" in dropped) toast.error(t(dropped.refusal, { name: dropped.name ?? "" }), SETTINGS_ORIGIN);
		else await install(dropped.source);
	}, [install, t]);

	const busy = acting || installing;
	const remove = useCallback(async (ext: InstalledExtension) => {
		const name = ext.manifest?.name ?? ext.id;
		const ok = await confirm({
			title: t("extensions.removeConfirmTitle", { name }),
			message: t("extensions.removeConfirmMessage"),
			confirmLabel: t("extensions.remove"),
			danger: true,
		});
		if (ok) await run(() => api.request.uninstallExtension({ id: ext.id }));
	}, [run, t]);

	const extensionsOn = overview?.enabled ?? true;
	const killSwitchLocked = overview?.lockedBy === "env";
	// Remote may only move the switch towards off (D12).
	const killSwitchDisabled = busy || killSwitchLocked || (remote && !extensionsOn);
	const builtins = BUILTIN_BOARD_VIEWS;
	const extensions = overview?.extensions ?? [];

	return (
		<>
			<SettingsSection title={t("extensions.killSwitch")} description={t("extensions.killSwitchDesc")}>
				<SettingsEntry anchor="extensions-kill-switch">
					<div>
						<SettingsToggle
							checked={extensionsOn}
							disabled={killSwitchDisabled}
							ariaLabel={t("extensions.killSwitch")}
							onLabel={t("settings.on")}
							offLabel={t("settings.off")}
							onToggle={() => void run(() => api.request.setExtensionsEnabled({ enabled: !(overview?.enabledSetting ?? true) }))}
						/>
						{killSwitchLocked && <p className="text-fg-muted text-xs mt-2">{t("extensions.killSwitchLockedEnv")}</p>}
						{!killSwitchLocked && remote && !extensionsOn && (
							<p className="text-fg-muted text-xs mt-2">{t("extensions.killSwitchRemoteOnlyOff")}</p>
						)}
					</div>
				</SettingsEntry>
			</SettingsSection>

			<SettingsSection title={t("extensions.builtinsTitle")} description={t("extensions.builtinsDesc")}>
				<SettingsEntry anchor="board-view-builtins">
					<ul className="divide-y divide-edge/50 rounded-xl border border-edge" data-testid="builtin-board-views">
						{builtins.map((view) => {
							const label = t(view.labelKey);
							const isKanban = view.id === KANBAN_VIEW_ID;
							const enabled = isKanban || !(overview?.disabledBuiltins ?? []).includes(view.id);
							return (
								<li key={view.id} className="flex min-h-12 items-center justify-between gap-4 px-4 py-2.5">
									<span className="text-fg text-sm">{label}</span>
									{isKanban ? (
										<span className="text-fg-3 text-xs text-right">{t("extensions.alwaysOn")}</span>
									) : (
										<SettingsToggle
											checked={enabled}
											disabled={busy || remote || !overview}
											ariaLabel={label}
											onToggle={() => void run(() => api.request.setBuiltinBoardViewEnabled({ viewId: view.id, enabled: !enabled }))}
										/>
									)}
								</li>
							);
						})}
					</ul>
				</SettingsEntry>
			</SettingsSection>

			<SettingsSection title={t("extensions.installedTitle")} description={t("extensions.installedDesc")}>
				<SettingsEntry anchor="extensions-installed">
					<div className="space-y-3">
						{extensions.length === 0 ? (
							<p className="text-fg-3 text-sm" data-testid="extensions-empty">
								{t("extensions.empty")} {t("extensions.emptyHint")}
							</p>
						) : (
							<ul className="divide-y divide-edge/50 rounded-xl border border-edge" data-testid="installed-extensions">
								{extensions.map((ext) => (
									<ExtensionRow
										key={ext.id}
										t={t}
										ext={ext}
										load={runtime.loads[ext.id]}
										failure={runtime.failures[ext.id]?.current ?? null}
										extensionsOn={extensionsOn}
										readOnly={remote || busy}
										onToggle={(enabled) => run(async () => {
											clearExtensionFailure(ext.id);
											await api.request.setExtensionEnabled({ id: ext.id, enabled });
										})}
										onTrust={() => ext.manifest && setConsent({
											manifest: ext.manifest,
											compatible: ext.status !== "incompatible",
											apiVersion: overview?.apiVersion ?? "",
											mode: "trust",
											keepsOff: ext.disabled,
											onConfirm: () => run(() => api.request.trustExtension({ id: ext.id, codeHash: ext.codeHash ?? "" })),
										})}
										onRemove={() => void remove(ext)}
									/>
								))}
							</ul>
						)}
						{remote ? (
							<p className="text-fg-muted text-xs">{t("extensions.remoteReadOnly")}</p>
						) : (
							<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
							<button
								type="button"
								disabled={busy}
								onClick={() => void pickAndInstall()}
								data-testid="extensions-install"
								className={`px-3 py-1.5 text-sm rounded-lg border border-edge text-fg hover:bg-raised-hover disabled:opacity-50 ${PRESS}`}
							>
								{t("extensions.install")}
							</button>
							<span className="text-fg-3 text-xs">{t("extensions.drop.hint")}</span>
							</div>
						)}
						<p className="text-fg-3 text-xs" data-testid="extensions-write-own">
							{t("extensions.writeOwn")}{" "}
							<a
								href={EXTENSION_AUTHOR_GUIDE_URL}
								target="_blank"
								rel="noopener noreferrer"
								className="text-accent hover:text-accent-emphasis underline underline-offset-2"
							>
								{t("extensions.guide")}
							</a>
						</p>
					</div>
				</SettingsEntry>
			</SettingsSection>

			{onOpenMcpServers && (
				<SettingsSection title={t("harness.mcp.title")} description={t("extensions.mcpMoved")}>
					<button type="button" onClick={onOpenMcpServers} data-testid="extensions-open-mcp" className="text-accent hover:text-accent-emphasis text-sm font-medium underline underline-offset-2">
						{t("extensions.mcpOpen")}
					</button>
				</SettingsSection>
			)}

			{installDialog}
			<ExtensionDropArea readOnly={remote} disabled={busy || consent !== null || !!installDialog} onDrop={(dropped) => void installDropped(dropped)} />

			{consent && (
				<ExtensionConsentModal
					request={consent}
					onCancel={() => setConsent(null)}
					onConfirm={() => {
						const { onConfirm } = consent;
						setConsent(null);
						void onConfirm();
					}}
				/>
			)}
		</>
	);
}

/** The current failure as one line: what went wrong, where, and the error's own message. */
function FailureLine({ t, failure }: { t: TFunction; failure: ExtensionFailureEvent }) {
	const where = failure.itemId ? [failure.slot, failure.itemId].filter(Boolean).join(" · ") : null;
	return (
		<p className="text-danger text-xs break-words" data-testid="extension-failure">
			<span className="font-medium">{t(`extensions.failureKind.${failure.kind}` as TranslationKey)}</span>
			{where && <span className="text-fg-3"> ({where})</span>}
			{": "}
			{failure.message}
		</p>
	);
}

function ExtensionRow({ t, ext, load, failure, extensionsOn, readOnly, onToggle, onTrust, onRemove }: {
	t: TFunction;
	ext: InstalledExtension;
	load: ExtensionLoadState | undefined;
	/** Bun's current failure for it, from any window; null once it has loaded cleanly since. */
	failure: ExtensionFailureEvent | null;
	extensionsOn: boolean;
	readOnly: boolean;
	onToggle: (enabled: boolean) => void;
	onTrust: () => void;
	onRemove: () => void;
}) {
	const chip = statusChip(ext, load, extensionsOn);
	const manifest = ext.manifest;
	const name = manifest?.name ?? ext.id;
	const toggleable = ext.status === "active" || ext.status === "disabled";
	const running = extensionsOn && ext.status === "active";
	const detail = ext.problem
		?? (ext.status === "untrusted" ? untrustedDetail(ext, t) : undefined)
		// The host's record wins; this window's own load error covers a host it could not reach.
		?? (running && !failure && load?.state === "failed" ? load.error : undefined);
	return (
		<li className="px-4 py-2.5 space-y-1.5" data-testid={`extension-row-${ext.id}`}>
			<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
				<div className="min-w-0">
					<div className="flex items-center gap-2 min-w-0">
						<span className="text-fg text-sm font-semibold truncate">{name}</span>
						<span className={`shrink-0 px-1.5 py-0.5 rounded text-xs font-medium ${CHIP_CLASSES[chip.tone]}`} data-testid="extension-status">
							{t(chip.key)}
						</span>
					</div>
					{manifest && (
						<p className="text-fg-3 text-xs truncate mt-0.5">
							{[
								t("extensions.byPublisher", { publisher: manifest.publisher, version: manifest.version }),
								manifest.contributes.boardViews.length > 0 && t("extensions.views", { views: manifest.contributes.boardViews.map((v) => v.label).join(", ") }),
								(manifest.contributes.commands?.length ?? 0) > 0 && t.plural("extensions.commands", manifest.contributes.commands!.length),
								contributesToHarness(manifest) && t("extensions.harness"),
								manifest.agent && t("extensions.agentPart"),
							].filter(Boolean).join(" · ")}
						</p>
					)}
				</div>
				<div className="flex items-center gap-3">
					{ext.status === "untrusted" && !readOnly && (
						<button
							type="button"
							onClick={onTrust}
							className={`px-3 py-1.5 text-sm rounded-lg border border-edge text-fg hover:bg-raised-hover ${PRESS}`}
						>
							{t("extensions.trust")}
						</button>
					)}
					{toggleable && (
						<SettingsToggle
							checked={ext.status === "active"}
							disabled={readOnly}
							ariaLabel={t("extensions.enableAria", { name })}
							onToggle={() => onToggle(ext.status !== "active")}
						/>
					)}
					{!readOnly && (
						<button
							type="button"
							onClick={onRemove}
							className={`px-2.5 py-1.5 text-sm rounded-lg text-fg-3 hover:text-danger hover:bg-danger/10 focus-visible:text-danger ${PRESS}`}
						>
							{t("extensions.remove")}
						</button>
					)}
				</div>
			</div>
			{detail && <p className="text-fg-3 text-xs break-words">{detail}</p>}
			{!detail && running && failure && <FailureLine t={t} failure={failure} />}
		</li>
	);
}
