import { useState } from "react";
import { COORDINATOR_PROMPT, DEFAULT_AGENT_LAUNCH_AUTO_APPROVE_MINUTES, DEFAULT_AGENT_LAUNCH_LIMIT_MINUTES, DEFAULT_COMPLETION_OFFER_STYLE, type CompletionOfferStyle, DEFAULT_PR_REVIEW_PROMPT, type ArtifactTemplateMode, type AutoApproveHms, type GlobalSettings, autoApproveMinutesFromHms, splitAutoApproveHms } from "../../../shared/types";
import type { TFunction, TranslationKey } from "../../i18n";
import SettingsSection from "./SettingsSection";
import SettingsEntry from "./SettingsEntry";
import SettingsToggle from "./SettingsToggle";
import ArtifactTemplateFolderField from "./ArtifactTemplateFolderField";
import { DEFAULT_AUTO_HIBERNATE_MINUTES, MAX_AUTO_HIBERNATE_MINUTES, normalizeAutoHibernateMinutes, normalizeAutoHibernateConfirmMinutes } from "../../../shared/auto-hibernate";
import { useSaveOnPause } from "../../hooks/useSaveOnPause";

const AUTO_OPEN_IMAGES_KEY = "dev3-auto-open-shared-images";

function AutoHibernateEntry({ t, minutes, confirmMinutes, onChange, onConfirmChange }: { t: TFunction; minutes: number; confirmMinutes: number; onChange: (minutes: number) => void; onConfirmChange: (minutes: number) => void }) {
	const enabled = minutes > 0;
	const [remembered, setRemembered] = useState(minutes || DEFAULT_AUTO_HIBERNATE_MINUTES);
	const [draft, setDraft] = useState<string | null>(null);
	const shown = minutes || remembered;
	const [confirmDraft, setConfirmDraft] = useState<string | null>(null);
	const commit = () => {
		const next = normalizeAutoHibernateMinutes(draft === null ? shown : Number(draft));
		setDraft(null);
		if (!next) return;
		setRemembered(next);
		if (enabled) onChange(next);
	};
	return (
		<div>
			<p className="block text-fg text-sm font-semibold mb-2">{t("settings.autoHibernate")}</p>
			<p className="text-fg-3 text-sm mb-3">{t("settings.autoHibernateDesc")}</p>
			<SettingsToggle checked={enabled} ariaLabel={t("settings.autoHibernate")}
				onLabel={t("settings.on")} offLabel={t("settings.off")}
				onToggle={() => { setDraft(null); setRemembered(shown); onChange(enabled ? 0 : shown); }} />
			{enabled && (
				<div className="space-y-3 mt-3">
				<label className="flex flex-wrap items-center gap-3">
					<span className="text-fg-3 text-sm">{t("settings.autoHibernateAfter")}</span>
					<input type="number" inputMode="numeric" min={1} max={MAX_AUTO_HIBERNATE_MINUTES} step={1}
						aria-label={t("settings.autoHibernateAfter")} value={draft ?? String(shown)}
						onChange={e => setDraft(e.target.value)} onBlur={commit}
						onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
						className="w-24 px-3 py-3 bg-raised border border-edge rounded-xl text-fg text-sm text-center tabular-nums outline-none focus:border-edge-active" />
					<span className="text-fg-3 text-sm">{t("settings.autoHibernateMinutes")}</span>
				</label>
				<label className="flex flex-wrap items-center gap-3">
					<span className="text-fg-3 text-sm">{t("settings.autoHibernateConfirmAfter")}</span>
					<input type="number" inputMode="numeric" min={1} max={MAX_AUTO_HIBERNATE_MINUTES} step={1}
						aria-label={t("settings.autoHibernateConfirmAfter")} value={confirmDraft ?? String(confirmMinutes)}
						onChange={e => setConfirmDraft(e.target.value)} onBlur={() => {
							const value = Number(confirmDraft ?? confirmMinutes);
							setConfirmDraft(null);
							if (Number.isInteger(value) && value >= 1 && value <= MAX_AUTO_HIBERNATE_MINUTES) onConfirmChange(value);
						}}
						onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
						className="w-24 px-3 py-3 bg-raised border border-edge rounded-xl text-fg text-sm text-center tabular-nums outline-none focus:border-edge-active" />
					<span className="text-fg-3 text-sm">{t("settings.autoHibernateMinutes")}</span>
				</label>
				</div>
			)}
			<p className="text-fg-muted text-xs mt-3">{t("settings.autoHibernateWarning")}</p>
		</div>
	);
}

const HMS_FIELDS: { field: keyof AutoApproveHms; labelKey: TranslationKey; max: number }[] = [
	{ field: "hours", labelKey: "settings.autoApproveHours", max: 24 },
	{ field: "minutes", labelKey: "settings.autoApproveMinutes", max: 59 },
	{ field: "seconds", labelKey: "settings.autoApproveSeconds", max: 59 },
];

/**
 * Hours/minutes/seconds picker for one of the two launch times: the dialog's countdown and the time limit.
 *
 * "Never" is its own switch rather than three zeros — the stored `0` has to keep
 * meaning "the user said never", not "the fields happen to be empty". Switching
 * it off remembers the delay for the session so turning it back on does not lose
 * a chosen 15 s.
 */
function LaunchTimeEntry({
	t,
	titleKey,
	descKey,
	offKey,
	defaultMinutes,
	minutes,
	unavailable = false,
	onChange,
}: {
	t: TFunction;
	titleKey: TranslationKey;
	descKey: TranslationKey;
	offKey: TranslationKey;
	defaultMinutes: number;
	minutes: number;
	/** The limit has no meaning while the countdown is off. */
	unavailable?: boolean;
	onChange: (minutes: number) => void;
}) {
	const enabled = minutes > 0;
	const [remembered, setRemembered] = useState(
		() => (enabled ? minutes : defaultMinutes),
	);
	const shown = splitAutoApproveHms(enabled ? minutes : remembered);
	// Free text per field while typing: the stored value is clamped, so echoing it
	// straight back would move digits under the cursor. Dropped on blur, when the
	// field snaps to what was actually stored.
	const [draft, setDraft] = useState<Partial<Record<keyof AutoApproveHms, string>>>({});

	const commit = (field: keyof AutoApproveHms, raw: string) => {
		const next = autoApproveMinutesFromHms({ ...shown, [field]: Number(raw) });
		setRemembered(next);
		if (enabled) onChange(next);
	};

	return (
		<div>
			<p className="block text-fg text-sm font-semibold mb-2">
				{t(titleKey)}
			</p>
			<p className="text-fg-3 text-sm mb-3">
				{t(descKey)}
			</p>
			<SettingsToggle
				checked={enabled}
				disabled={unavailable}
				ariaLabel={t(titleKey)}
				onLabel={t("settings.on")}
				offLabel={t(offKey)}
				onToggle={() => onChange(enabled ? 0 : remembered)}
			/>
			<div className="flex items-end gap-3 mt-3">
				{HMS_FIELDS.map(({ field, labelKey, max }) => (
					<label key={field} className="flex flex-col gap-1.5">
						<span className="text-fg-3 text-xs">{t(labelKey)}</span>
						<input
							type="number"
							inputMode="numeric"
							min={0}
							max={max}
							step={1}
							disabled={!enabled || unavailable}
							value={draft[field] ?? String(shown[field])}
							aria-label={t(labelKey)}
							onChange={(e) => {
								setDraft((d) => ({ ...d, [field]: e.target.value }));
								commit(field, e.target.value);
							}}
							onBlur={() => setDraft((d) => ({ ...d, [field]: undefined }))}
							className="w-20 px-3 py-3 bg-raised border border-edge rounded-xl text-fg text-sm text-center tabular-nums outline-none transition-colors duration-150 focus:border-edge-active disabled:opacity-50"
						/>
					</label>
				))}
			</div>
		</div>
	);
}

/** One label per mode, shared with Project Settings' select. */
export const ARTIFACT_TEMPLATE_MODE_LABELS: Record<ArtifactTemplateMode, TranslationKey> = {
	on: "settings.artifactTemplateOn",
	off: "settings.artifactTemplateOff",
	custom: "settings.artifactTemplateCustom",
	disabled: "settings.artifactTemplateDisabled",
};

/** What the mode in effect means, under the control on both screens. */
export const ARTIFACT_TEMPLATE_MODE_HINTS: Record<ArtifactTemplateMode, TranslationKey> = {
	on: "settings.artifactTemplateOnHint",
	off: "settings.artifactTemplateOffHint",
	custom: "settings.artifactTemplateCustomHint",
	disabled: "settings.artifactTemplateDisabledHint",
};

export const ARTIFACT_TEMPLATE_MODES: readonly ArtifactTemplateMode[] = ["on", "off", "custom", "disabled"];

interface BehaviorSettingsSectionProps {
	t: TFunction;
	globalSettings: GlobalSettings;
	tipsResetDone: boolean;
	onDefaultDiffViewModeChange: (mode: "split" | "unified" | "auto") => void;
	/** True = centred popup, false = the docked artifact panel. */
	onOpenArtifactsInPopupToggle: (enabled: boolean) => void;
	onArtifactTemplateChange: (mode: ArtifactTemplateMode) => void;
	/** Blank string = the default `~/.dev3.0` folder. */
	onArtifactTemplatePathChange: (path: string) => void;
	onSuggestCompletingTasksAfterMergeToggle: (enabled: boolean) => void;
	onResumeAgentsOnPrReviewThreadsToggle: (enabled: boolean) => void;
	onCompletionOfferStyleChange: (style: CompletionOfferStyle) => void;
	onPrOriginTaskLinkToggle: (enabled: boolean) => void;
	/** Minutes before an unanswered agent-launch dialog approves itself; 0 = never. */
	onAgentLaunchAutoApproveChange: (minutes: number) => void;
	/** Minutes a launch waits at most for a busy user; 0 = no limit. */
	onAgentLaunchLimitChange: (minutes: number) => void;
	onStartJobsAtOnceToggle: (enabled: boolean) => void;
	onConfirmExtraAgentCloseToggle: (enabled: boolean) => void;
	onAutoHibernateChange: (minutes: number) => void;
	onAutoHibernateConfirmChange: (minutes: number) => void;
	/** False on a host with no OS-registered `dev3://` handler (Windows, Linux) — the
	 *  toggle then reads Off and inert, while the stored preference on disk is untouched. */
	prOriginTaskLinkSupported: boolean;
	onTaskSortOrderChange: (order: GlobalSettings["taskSortOrder"]) => void;
	onTaskOpenModeChange: (mode: "split" | "fullscreen") => void;
	onReturnToBoardOnActiveTaskClickToggle: (enabled: boolean) => void;
	onTipsDisabledToggle: (disabled: boolean) => void;
	onTipsReset: () => void;
	/** Blank string = follow the localized built-in prompt. */
	onReviewModePromptChange: (prompt: string) => void;
	/** Blank string = follow the built-in COORDINATOR_PROMPT. */
	onCoordinatorPromptChange: (prompt: string) => void;
}

export default function BehaviorSettingsSection({
	t,
	globalSettings,
	tipsResetDone,
	onDefaultDiffViewModeChange,
	onOpenArtifactsInPopupToggle,
	onArtifactTemplateChange,
	onArtifactTemplatePathChange,
	onSuggestCompletingTasksAfterMergeToggle,
	onResumeAgentsOnPrReviewThreadsToggle,
	onCompletionOfferStyleChange,
	onPrOriginTaskLinkToggle,
	onAgentLaunchAutoApproveChange,
	onAgentLaunchLimitChange,
	onStartJobsAtOnceToggle,
	onConfirmExtraAgentCloseToggle,
	onAutoHibernateChange,
	onAutoHibernateConfirmChange,
	prOriginTaskLinkSupported,
	onTaskSortOrderChange,
	onTaskOpenModeChange,
	onReturnToBoardOnActiveTaskClickToggle,
	onTipsDisabledToggle,
	onTipsReset,
	onReviewModePromptChange,
	onCoordinatorPromptChange,
}: BehaviorSettingsSectionProps) {
	const launchDelayMinutes = globalSettings.agentLaunchAutoApproveMinutes ?? DEFAULT_AGENT_LAUNCH_AUTO_APPROVE_MINUTES;
	const builtinReviewPrompt = DEFAULT_PR_REVIEW_PROMPT;
	// Edited locally and persisted on a pause or on blur: a save per keystroke would
	// rewrite settings.json on every character, and a restart takes what no save has.
	const [reviewPrompt, setReviewPrompt] = useState(
		globalSettings.reviewModePrompt ?? builtinReviewPrompt,
	);
	const reviewPromptIsCustom = reviewPrompt.trim() !== builtinReviewPrompt.trim();
	const commitReviewPrompt = (value: string) => {
		// Storing the built-in text verbatim would freeze the prompt to today's
		// locale, so an untouched field stays "not set".
		onReviewModePromptChange(value.trim() === builtinReviewPrompt.trim() ? "" : value);
	};
	const reviewPromptSave = useSaveOnPause(commitReviewPrompt);
	// Same shape for the coordinator preamble. Its built-in is a plain constant, not
	// an i18n string: the rules were written in English and a translation that
	// softens one clause changes how the agent behaves.
	const [coordinatorPrompt, setCoordinatorPrompt] = useState(
		globalSettings.coordinatorPrompt ?? COORDINATOR_PROMPT,
	);
	const coordinatorPromptIsCustom = coordinatorPrompt.trim() !== COORDINATOR_PROMPT.trim();
	const commitCoordinatorPrompt = (value: string) => {
		onCoordinatorPromptChange(value.trim() === COORDINATOR_PROMPT.trim() ? "" : value);
	};
	const coordinatorPromptSave = useSaveOnPause(commitCoordinatorPrompt);
	// Auto-open the shared-image viewer when an agent pushes an image while you're
	// already looking at the task. Local UI preference (like theme/task-open-mode).
	const [autoOpenImages, setAutoOpenImages] = useState(() => {
		try {
			return localStorage.getItem(AUTO_OPEN_IMAGES_KEY) !== "off";
		} catch {
			return true;
		}
	});
	const toggleAutoOpenImages = () => {
		const next = !autoOpenImages;
		setAutoOpenImages(next);
		try {
			localStorage.setItem(AUTO_OPEN_IMAGES_KEY, next ? "on" : "off");
		} catch {
			/* storage blocked — in-memory value still applies this session */
		}
	};
	return (
		<SettingsSection title={t("settings.categoryTasks")} helpTopicId="settings.tasks">
			<SettingsEntry anchor="task-sort-order">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.taskSortOrder")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.taskSortOrderDesc")}
				</p>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<SortOrderCard
						label={t("settings.taskSortOldest")}
						description={t("settings.taskSortOldestDesc")}
						active={globalSettings.taskSortOrder !== "newest-first"}
						onClick={() => onTaskSortOrderChange("oldest-first")}
						icon="↑"
					/>
					<SortOrderCard
						label={t("settings.taskSortNewest")}
						description={t("settings.taskSortNewestDesc")}
						active={globalSettings.taskSortOrder === "newest-first"}
						onClick={() => onTaskSortOrderChange("newest-first")}
						icon="↓"
					/>
				</div>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="suggest-completing-after-merge">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.suggestCompletingTasksAfterMerge")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.suggestCompletingTasksAfterMergeDesc")}
				</p>
				<SettingsToggle
					checked={globalSettings.suggestCompletingTasksAfterMerge !== false}
					ariaLabel={t("settings.suggestCompletingTasksAfterMerge")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={() =>
						onSuggestCompletingTasksAfterMergeToggle(globalSettings.suggestCompletingTasksAfterMerge === false)
					}
				/>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="resume-agents-on-pr-review-threads">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.resumeAgentsOnPrReviewThreads")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.resumeAgentsOnPrReviewThreadsDesc")}
				</p>
				<SettingsToggle
					checked={globalSettings.resumeAgentsOnPrReviewThreads !== false}
					ariaLabel={t("settings.resumeAgentsOnPrReviewThreads")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={() =>
						onResumeAgentsOnPrReviewThreadsToggle(globalSettings.resumeAgentsOnPrReviewThreads === false)
					}
				/>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="completion-offer-style">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.completionOfferStyle")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.completionOfferStyleDesc")}
				</p>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<SortOrderCard
						label={t("settings.completionOfferStyleDialog")}
						description={t("settings.completionOfferStyleDialogDesc")}
						active={(globalSettings.completionOfferStyle ?? DEFAULT_COMPLETION_OFFER_STYLE) === "dialog"}
						onClick={() => onCompletionOfferStyleChange("dialog")}
						icon="▣"
					/>
					<SortOrderCard
						label={t("settings.completionOfferStyleInline")}
						description={t("settings.completionOfferStyleInlineDesc")}
						active={(globalSettings.completionOfferStyle ?? DEFAULT_COMPLETION_OFFER_STYLE) === "inline"}
						onClick={() => onCompletionOfferStyleChange("inline")}
						icon="▁"
					/>
				</div>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="auto-hibernate">
				<AutoHibernateEntry t={t} minutes={normalizeAutoHibernateMinutes(globalSettings.autoHibernateMinutes)} confirmMinutes={normalizeAutoHibernateConfirmMinutes(globalSettings.autoHibernateConfirmMinutes)} onChange={onAutoHibernateChange} onConfirmChange={onAutoHibernateConfirmChange} />
			</SettingsEntry>

			<SettingsEntry anchor="agent-launch-auto-approve">
			<LaunchTimeEntry
				t={t}
				titleKey="settings.agentLaunchAutoApprove"
				descKey="settings.agentLaunchAutoApproveDesc"
				offKey="settings.agentLaunchAutoApproveOff"
				defaultMinutes={DEFAULT_AGENT_LAUNCH_AUTO_APPROVE_MINUTES}
				minutes={launchDelayMinutes}
				onChange={onAgentLaunchAutoApproveChange}
			/>
			</SettingsEntry>

			<SettingsEntry anchor="agent-launch-limit">
			<LaunchTimeEntry
				t={t}
				titleKey="settings.agentLaunchLimit"
				descKey="settings.agentLaunchLimitDesc"
				offKey="settings.agentLaunchLimitOff"
				defaultMinutes={DEFAULT_AGENT_LAUNCH_LIMIT_MINUTES}
				minutes={globalSettings.agentLaunchLimitMinutes ?? DEFAULT_AGENT_LAUNCH_LIMIT_MINUTES}
				unavailable={launchDelayMinutes <= 0}
				onChange={onAgentLaunchLimitChange}
			/>
			</SettingsEntry>

			<SettingsEntry anchor="start-jobs-at-once">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">{t("settings.startJobsAtOnce")}</p>
				<p className="text-fg-3 text-sm mb-3">{t("settings.startJobsAtOnceDesc")}</p>
				<SettingsToggle
					checked={globalSettings.startJobsAtOnce === true}
					ariaLabel={t("settings.startJobsAtOnce")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={() => onStartJobsAtOnceToggle(globalSettings.startJobsAtOnce !== true)}
				/>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="confirm-extra-agent-close">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">{t("settings.confirmExtraAgentClose")}</p>
				<p className="text-fg-3 text-sm mb-3">{t("settings.confirmExtraAgentCloseDesc")}</p>
				<SettingsToggle
					checked={globalSettings.confirmExtraAgentClose !== false}
					ariaLabel={t("settings.confirmExtraAgentClose")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={() => onConfirmExtraAgentCloseToggle(globalSettings.confirmExtraAgentClose === false)}
				/>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="pr-origin-task-link">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.prOriginTaskLink")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.prOriginTaskLinkDesc")}
				</p>
				{prOriginTaskLinkSupported ? null : (
					<p
						className="text-warning-strong text-xs mb-3 break-words"
						data-testid="pr-origin-task-link-unsupported"
					>
						{t("settings.prOriginTaskLinkUnsupported")}
					</p>
				)}
				<SettingsToggle
					checked={prOriginTaskLinkSupported && globalSettings.prOriginTaskLink !== false}
					disabled={!prOriginTaskLinkSupported}
					ariaLabel={t("settings.prOriginTaskLink")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={() =>
						onPrOriginTaskLinkToggle(globalSettings.prOriginTaskLink === false)
					}
				/>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="auto-open-images">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.autoOpenImages")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.autoOpenImagesDesc")}
				</p>
				<SettingsToggle
					checked={autoOpenImages}
					ariaLabel={t("settings.autoOpenImages")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={toggleAutoOpenImages}
				/>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="task-open-mode">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.taskOpenMode")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.taskOpenModeDesc")}
				</p>
				<div className="flex flex-col gap-3 sm:flex-row">
					{(["split", "fullscreen"] as const).map((mode) => (
						<button
							key={mode}
							onClick={() => onTaskOpenModeChange(mode)}
							className={`flex items-center gap-2 px-4 py-2.5 rounded-xl border text-sm transition-colors ${
								(globalSettings.taskOpenMode ?? "split") === mode
									? "border-accent bg-accent/10 text-accent"
									: "border-edge bg-raised text-fg hover:border-edge-active"
							}`}
						>
							{mode === "split"
								? t("settings.taskOpenModeSplit")
								: t("settings.taskOpenModeFullscreen")}
						</button>
					))}
				</div>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="return-to-board-on-active-task-click">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.returnToBoardOnActiveTaskClick")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.returnToBoardOnActiveTaskClickDesc")}
				</p>
				<SettingsToggle
					checked={globalSettings.returnToBoardOnActiveTaskClick !== false}
					ariaLabel={t("settings.returnToBoardOnActiveTaskClick")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={() => onReturnToBoardOnActiveTaskClickToggle(globalSettings.returnToBoardOnActiveTaskClick === false)}
				/>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="artifact-popup">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.artifactPopup")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.artifactPopupDesc")}
				</p>
				<SettingsToggle
					checked={globalSettings.openArtifactsInPopup === true}
					ariaLabel={t("settings.artifactPopup")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={() => onOpenArtifactsInPopupToggle(globalSettings.openArtifactsInPopup !== true)}
				/>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="artifact-template">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.artifactTemplate")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.artifactTemplateDesc")}
				</p>
				<div role="radiogroup" aria-label={t("settings.artifactTemplate")} aria-describedby="artifact-template-hint" className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
					{ARTIFACT_TEMPLATE_MODES.map((mode) => {
						const active = (globalSettings.artifactTemplate ?? "on") === mode;
						return (
							<button
								key={mode}
								type="button"
								role="radio"
								aria-checked={active}
								onClick={() => onArtifactTemplateChange(mode)}
								className={`px-4 py-2.5 rounded-xl border text-sm transition-colors ${
									active ? "border-accent bg-accent/10 text-accent" : "border-edge bg-raised text-fg hover:border-edge-active"
								}`}
							>
								{t(ARTIFACT_TEMPLATE_MODE_LABELS[mode])}
							</button>
						);
					})}
				</div>
				<p id="artifact-template-hint" className="mt-3 text-fg-3 text-sm">
					{t(ARTIFACT_TEMPLATE_MODE_HINTS[globalSettings.artifactTemplate ?? "on"])}
				</p>
				{globalSettings.artifactTemplate === "custom" && (
					<div className="mt-4">
						<ArtifactTemplateFolderField
							value={globalSettings.artifactTemplatePath ?? ""}
							onChange={onArtifactTemplatePathChange}
						/>
					</div>
				)}
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="default-diff-view">
			<div>
				<p className="block text-fg text-sm font-semibold mb-2">
					{t("settings.defaultDiffViewMode")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.defaultDiffViewModeDesc")}
				</p>
				<div className="flex flex-col gap-3 sm:flex-row">
					{(["auto", "split", "unified"] as const).map((mode) => (
						<button
							key={mode}
							onClick={() => onDefaultDiffViewModeChange(mode)}
							className={`flex items-center gap-2 px-4 py-2.5 rounded-xl border text-sm transition-colors ${
								(globalSettings.defaultDiffViewMode ?? "auto") === mode
									? "border-accent bg-accent/10 text-accent"
									: "border-edge bg-raised text-fg hover:border-edge-active"
							}`}
						>
							{mode === "split"
								? t("settings.defaultDiffViewModeSplit")
								: mode === "unified"
									? t("settings.defaultDiffViewModeUnified")
									: t("settings.defaultDiffViewModeAuto")}
						</button>
					))}
				</div>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="review-mode-prompt">
			<div>
				<label htmlFor="review-mode-prompt" className="block text-fg text-sm font-semibold mb-2">
					{t("settings.reviewModePrompt")}
				</label>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.reviewModePromptDesc")}
				</p>
				<textarea
					id="review-mode-prompt"
					value={reviewPrompt}
					onChange={(e) => {
						setReviewPrompt(e.target.value);
						reviewPromptSave.later(e.target.value);
					}}
					onBlur={(e) => reviewPromptSave.now(e.target.value)}
					rows={8}
					autoCapitalize="off"
					autoCorrect="off"
					spellCheck={false}
					className="w-full px-4 py-3 bg-raised border border-edge rounded-xl text-fg text-sm font-mono placeholder-fg-muted outline-none focus:border-accent/40 transition-colors resize-y"
				/>
				<div className="mt-3 flex items-center gap-3">
					<button
						type="button"
						disabled={!reviewPromptIsCustom}
						onClick={() => {
							setReviewPrompt(builtinReviewPrompt);
							onReviewModePromptChange("");
						}}
						className="text-sm text-fg-3 hover:text-accent transition-colors px-3 py-1.5 rounded-lg border border-edge hover:border-accent/30 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-fg-3 disabled:hover:border-edge"
					>
						{t("settings.reviewModePromptReset")}
					</button>
					{reviewPromptIsCustom && (
						<span className="text-fg-muted text-xs">{t("settings.reviewModePromptCustom")}</span>
					)}
				</div>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="coordinator-prompt">
			<div>
				<label htmlFor="coordinator-prompt" className="block text-fg text-sm font-semibold mb-2">
					{t("settings.coordinatorPrompt")}
				</label>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.coordinatorPromptDesc")}
				</p>
				<textarea
					id="coordinator-prompt"
					value={coordinatorPrompt}
					onChange={(e) => {
						setCoordinatorPrompt(e.target.value);
						coordinatorPromptSave.later(e.target.value);
					}}
					onBlur={(e) => coordinatorPromptSave.now(e.target.value)}
					rows={8}
					autoCapitalize="off"
					autoCorrect="off"
					spellCheck={false}
					className="w-full px-4 py-3 bg-raised border border-edge rounded-xl text-fg text-sm font-mono placeholder-fg-muted outline-none focus:border-accent/40 transition-colors resize-y"
				/>
				<div className="mt-3 flex items-center gap-3">
					<button
						type="button"
						disabled={!coordinatorPromptIsCustom}
						onClick={() => {
							setCoordinatorPrompt(COORDINATOR_PROMPT);
							onCoordinatorPromptChange("");
						}}
						className="text-sm text-fg-3 hover:text-accent transition-colors px-3 py-1.5 rounded-lg border border-edge hover:border-accent/30 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-fg-3 disabled:hover:border-edge"
					>
						{t("settings.coordinatorPromptReset")}
					</button>
					{coordinatorPromptIsCustom && (
						<span className="text-fg-muted text-xs">{t("settings.coordinatorPromptCustom")}</span>
					)}
				</div>
			</div>
			</SettingsEntry>

			<SettingsEntry anchor="tips">
			<div>
				<p className="block text-fg text-sm font-semibold mb-3">
					{t("settings.tipsSection")}
				</p>
				<p className="text-fg-3 text-sm mb-3">
					{t("settings.tipsDesc")}
				</p>
				<div className="flex flex-wrap items-center gap-4">
					<label className="inline-flex items-center gap-3 cursor-pointer select-none">
						<div
							role="switch"
							aria-checked={globalSettings.tipsDisabled !== true}
							aria-label={t("settings.tipsDisabled")}
							tabIndex={0}
							className={`relative w-11 h-6 rounded-full transition-colors ${
								globalSettings.tipsDisabled
									? "bg-raised border border-edge"
									: "bg-accent"
							}`}
							onClick={() =>
								onTipsDisabledToggle(!globalSettings.tipsDisabled)
							}
							onKeyDown={(event) => {
								if (event.key === "Enter" || event.key === " ") {
									event.preventDefault();
									onTipsDisabledToggle(!globalSettings.tipsDisabled);
								}
							}}
						>
							<div
								className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${
									globalSettings.tipsDisabled ? "" : "translate-x-5"
								}`}
							/>
						</div>
						<span className="text-fg text-sm">
							{t("settings.tipsDisabled")}
						</span>
					</label>
					<button
						onClick={onTipsReset}
						className="text-sm text-fg-3 hover:text-accent transition-colors px-3 py-1.5 rounded-lg border border-edge hover:border-accent/30"
					>
						{tipsResetDone
							? t("settings.tipsResetDone")
							: t("settings.tipsReset")}
					</button>
				</div>
			</div>
			</SettingsEntry>
		</SettingsSection>
	);
}

function SortOrderCard({
	label,
	description,
	active,
	onClick,
	icon,
}: {
	label: string;
	description: string;
	active: boolean;
	onClick: () => void;
	icon: string;
}) {
	return (
		<button
			onClick={onClick}
			className={`flex-1 p-4 rounded-xl border-2 transition-[border-color,box-shadow] text-left ${
				active
					? "border-accent shadow-lg shadow-accent/10"
					: "border-edge hover:border-edge-active"
			}`}
		>
			<div className="text-2xl mb-2 font-mono text-fg-2 font-bold">{icon}</div>
			<div className="text-fg text-sm font-semibold">{label}</div>
			<div className="text-fg-3 text-xs mt-0.5">{description}</div>
		</button>
	);
}
