import type { ReactNode } from "react";
import type { UpdateChangelog } from "../../shared/types";
import { parseDisplayVersion } from "../../shared/update-channel";
import { useT } from "../i18n";
import CanaryBadge from "./CanaryBadge";
import { UpdateReadyIcon } from "./HeaderIcons";

/** Static placeholder countdown shown in the simulator (no real timer runs). */
const PREVIEW_COUNTDOWN_SECONDS = 205;

interface UpdateWhatsNewProps {
	version: string;
	changelog?: UpdateChangelog | null;
	onSeeAllChanges: () => void;
	/** Extra classes for the root (e.g. top margin when embedded in the toast). */
	className?: string;
}

/**
 * The "what's new" section — version-scoped feature list + a "+N more · M fixes"
 * rollup + a link to the full Changelog screen. Shared by the header dropdown
 * popover and the auto-shown update toast so both surface the same preview.
 * Renders nothing when the incoming update carries no feature titles.
 */
export function UpdateWhatsNew({ version, changelog, onSeeAllChanges, className }: UpdateWhatsNewProps) {
	const t = useT();
	// IN vs SINCE, AND ON CANARY ONLY "SINCE" IS TRUE. The payload is the changelog window
	// after the previous release tag (scripts/build-update-changelog.ts), so on a tagged
	// stable release those entries ARE the release. On canary the same list is everything
	// that has landed on main since — "what's new in v1.42.3" names the one version these
	// features are provably NOT in.
	const { core, channel } = parseDisplayVersion(version);
	if (!changelog || changelog.features.length === 0) return null;
	const moreFeat = Math.max(0, changelog.featureCount - changelog.features.length);
	const parts: string[] = [];
	if (moreFeat > 0) parts.push(t.plural("update.moreFeatures", moreFeat));
	if (changelog.fixCount > 0) parts.push(t.plural("update.fixCount", changelog.fixCount));
	return (
		<div className={`border-t border-edge pt-2.5 space-y-1.5${className ? ` ${className}` : ""}`}>
			<div className="text-fg-3 text-dense font-semibold uppercase tracking-wider">
				{t(channel === "canary" ? "update.whatsNewSinceVersion" : "update.whatsNewVersion", { version: core })}
			</div>
			<div className="space-y-1">
				{changelog.features.map((feature, i) => (
					<div key={i} className="flex items-start gap-1.5 min-w-0">
						<span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-accent flex-shrink-0" />
						<span className="text-fg text-xs leading-snug truncate">{feature}</span>
					</div>
				))}
			</div>
			{parts.length > 0 && <div className="text-fg-muted text-micro">{parts.join(" · ")}</div>}
			<button
				type="button"
				onClick={onSeeAllChanges}
				className="text-accent text-xs font-medium hover:underline cursor-pointer"
			>
				{t("update.seeAllChanges")} →
			</button>
		</div>
	);
}

interface UpdateReadyPopoverProps {
	version: string;
	changelog?: UpdateChangelog | null;
	restarting: boolean;
	/** Terminal agents working right now: never a gate, so they are told apart from the chats that are. 0 renders nothing. */
	workingTasks?: number;
	/** A headless box: its supervisor can end those terminals with the restart, so the line warns. */
	interruptsTerminals?: boolean;
	/**
	 * True on a headless `dev3 remote` box, where the restart hands the live
	 * Cloudflare tunnel and the port to the new build — so the public URL and this
	 * browser session survive it. Worth saying, because "restart" on a phone
	 * otherwise reads as "lose the link I am holding".
	 */
	keepsRemoteLink?: boolean;
	/** dev3 Agent chats working now: the restart waits for them instead of cutting them off. */
	agentsWorking?: number;
	/** Set while a requested restart waits for that many chats; the panel offers Cancel instead of Restart. */
	waitingForAgents?: number | null;
	/** What that restart waits for now, in a sentence. */
	waitingText?: string;
	/** Nobody types; unsent chat input in this many windows or tabs holds the restart. */
	waitingForDrafts?: number;
	/** The restart that waits is an automatic one: Restart Now makes it the user's own. */
	canTakeOver?: boolean;
	/** The background commands it waits for, by name; Restart Now cuts these off. */
	commands?: ReactNode;
	onCutCommands?: () => void;
	/** The row that opens the chats holding the restart (`RestartBlockerList`). */
	blockers?: ReactNode;
	/** Restart anyway: the caller asks the user to agree to lose the drafts. */
	onDiscardDrafts?: () => void;
	onCancelRestart?: () => void;
	onRestart: () => void;
	onSeeAllChanges: () => void;
	/** Preview (simulator) mode: disable the restart button so it never quits the app. */
	preview?: boolean;
}

/**
 * The update-ready popover panel body — version header, features-first "what's
 * new" window, and the Restart button. Shared by the header dropdown
 * (`GlobalHeader`) and the dev-only simulator so both render identically. Owns
 * the panel box; callers own positioning (dropdown absolute vs modal center).
 */
export default function UpdateReadyPopover({
	version,
	changelog,
	restarting,
	workingTasks = 0,
	interruptsTerminals = false,
	keepsRemoteLink = false,
	agentsWorking = 0,
	waitingForAgents = null,
	waitingText,
	waitingForDrafts = 0,
	canTakeOver = false,
	commands,
	onCutCommands,
	blockers,
	onDiscardDrafts,
	onCancelRestart,
	onRestart,
	onSeeAllChanges,
	preview = false,
}: UpdateReadyPopoverProps) {
	const t = useT();
	// WHICH BUILD IS BEING OFFERED IS READ OFF THE VERSION STRING, not off local state.
	// During a channel crossing the local channel is the one being LEFT, so it answers the
	// wrong question; the `+canary.<sha>` suffix in the published manifest is the only thing
	// that describes the build on offer. A manifest without one renders exactly as before.
	const { core, channel, sha } = parseDisplayVersion(version);
	return (
		<div data-flyout-host className="w-80 max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto glass-float border border-edge rounded-xl shadow-2xl p-4 space-y-3">
			<div className="flex items-center gap-2">
				<UpdateReadyIcon className="w-5 h-5 text-accent flex-shrink-0" />
				<div>
					<div className="text-fg text-sm font-semibold">
						{t("update.readyTitle", { version: core })}
						{channel === "canary" && sha && (
							<>
								{" "}
								<CanaryBadge sha={sha} fullVersion={version} />
							</>
						)}
					</div>
					<div className="text-fg-3 text-xs mt-0.5">{t("update.sessionsNote")}</div>
				</div>
			</div>
			<UpdateWhatsNew version={version} changelog={changelog} onSeeAllChanges={onSeeAllChanges} />
			{(waitingForAgents !== null || agentsWorking > 0 || workingTasks > 0) && (
				<div className="space-y-2.5 border-t border-edge pt-2.5">
					{waitingForAgents !== null ? (
						<p className="text-fg-2 text-xs" role="status" data-testid="update-waiting-for-agents">{waitingText}</p>
					) : agentsWorking > 0 && (
						<p className="text-fg-3 text-xs" data-testid="update-agents-wait-note">
							{t.plural("update.agentsWorkingNote", agentsWorking)}
						</p>
					)}
					{commands}
					{(waitingForAgents !== null || agentsWorking > 0) && blockers}
					{workingTasks > 0 && (interruptsTerminals ? (
						<p className="text-fg-2 text-xs flex items-start gap-1.5">
							<span aria-hidden="true">⚠️</span>
							<span>{t.plural("update.workingTasksWarning", workingTasks)}</span>
						</p>
					) : (
						<p className="text-fg-3 text-xs" data-testid="update-terminal-agents-note">{t.plural("update.terminalAgentsNote", workingTasks)}</p>
					))}
				</div>
			)}
			{keepsRemoteLink && (
				<p className="text-fg-3 text-xs">{t("update.remoteLinkSurvives")}</p>
			)}
			{preview ? (
				// Preview mimics the auto-shown toast layout (restart-with-countdown +
				// Postpone) so the simulator looks like the real update prompt. The
				// countdown is a static placeholder — no real timer, both disabled.
				<div className="flex gap-2">
					<button
						disabled
						className="flex-1 px-3 py-2 text-sm font-medium rounded-lg bg-accent-fill text-white transition-colors disabled:opacity-50"
					>
						{t("update.restartCountdown", { seconds: String(PREVIEW_COUNTDOWN_SECONDS) })}
					</button>
					<button
						disabled
						className="px-3 py-2 text-sm font-medium rounded-lg bg-raised text-fg border border-edge transition-colors disabled:opacity-50"
					>
						{t("update.postponeBtn")}
					</button>
				</div>
			) : waitingForAgents !== null ? (
				<div className="flex flex-wrap gap-2">
					{canTakeOver ? (
						// With unsaved text it asks first, as Restart Anyway does.
						<button
							type="button"
							onClick={onRestart}
							disabled={restarting}
							data-testid="update-restart-now"
							className="flex-1 whitespace-nowrap px-3 py-2 text-sm font-medium rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover transition-colors disabled:opacity-50"
						>
							{t("update.restartNow")}
						</button>
					) : onCutCommands ? (
						<button
							type="button"
							onClick={onCutCommands}
							data-testid="update-cut-commands"
							className="flex-1 whitespace-nowrap px-3 py-2 text-sm font-medium secondary-lift rounded-lg text-fg border transition-colors"
						>
							{t("update.restartNow")}
						</button>
					) : waitingForDrafts > 0 && onDiscardDrafts && (
						<button
							type="button"
							onClick={onDiscardDrafts}
							data-testid="update-restart-anyway"
							className="flex-1 whitespace-nowrap px-3 py-2 text-sm font-medium rounded-lg bg-raised text-danger border border-edge hover:bg-raised-hover transition-colors"
						>
							{t("update.restartAnyway")}
						</button>
					)}
					<button
						type="button"
						onClick={onCancelRestart}
						data-testid="update-cancel-restart"
						className="flex-1 whitespace-nowrap px-3 py-2 text-sm font-medium secondary-lift rounded-lg text-fg border transition-colors"
					>
						{t("update.cancelRestart")}
					</button>
				</div>
			) : (
				<button
					onClick={onRestart}
					disabled={restarting}
					className="w-full px-3 py-2 text-sm font-medium rounded-lg bg-accent-fill text-white hover:bg-accent-fill-hover transition-colors disabled:opacity-50"
				>
					{restarting ? t("update.restarting") : t("update.restartBtn")}
				</button>
			)}
		</div>
	);
}
