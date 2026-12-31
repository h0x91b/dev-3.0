import { useState, useEffect, useRef, type Dispatch } from "react";
import type { AgentCheckResult, CodingAgent, GlobalSettings, Project, Task, TaskStatus } from "../../shared/types";
import { getTaskTitle, hasGitWorkflow, isCoordinatorTask } from "../../shared/types";
import { isHarnessThinkingLevel, type HarnessThinkingLevel } from "../../shared/harness-conversation";
import { coordinatorFallbackName, coordinatorLaunchDefault, coordinatorStartDefault, dev3SwitchStart } from "../../shared/coordinator-launch";
import { findAgentConfig, geoConfigId } from "../../shared/agent-live-models";
import { agentAwsProvider } from "../../shared/llm-provider";
import { DEV3_AGENT_ID, isDev3Variant, launchDefault, onDefaultDev3Account, parseDev3ConfigId, storedDev3Config } from "../../shared/dev3-agent";
import { ownHarnessOn } from "../../shared/own-harness";
import type { ScheduleMode } from "../../shared/schedule";
import { launchFailureHintKey } from "../../shared/launch-failure";
import { isAgentNotInstalledError } from "../../shared/agent-install";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { moveFocusOffRemoved, useRowKeys } from "../hooks/useRowKeys";
import { COORDINATOR_BLOCK_KEYS, useCoordinatorDev3Block } from "../hooks/useCoordinatorDev3Block";
import { useToggleFavorite } from "../hooks/useToggleFavorite";
import type { AppAction } from "../state";
import { api } from "../rpc";
import { useT } from "../i18n";
import { trackAgentLaunched, trackEvent } from "../analytics";
import posthog from "../posthog";
import { useDialogKeyboardGuard } from "../utils/dialog-keyboard-guard";
import { startErrorMessage } from "../utils/preparationFailureMessage";
import { isTopmostTrap, useFocusTrap } from "../utils/useFocusTrap";
import { useReducedMotion } from "../utils/useReducedMotion";
import HelpSpot from "./HelpSpot";
import Tooltip from "./Tooltip";
import { leaveLaunchForAccountSettings } from "./AgentAccountIndicator";
import { useDev3LaunchBlocked } from "../harness/use-dev3-launch";
import AgentConfigPicker, {
	PICKER_HEADER_CONTAINER_CLASS,
	pickerLabelsHeaderClass,
} from "./AgentConfigPicker";
import SchedulePicker from "./SchedulePicker";
import StartAfterPicker, { type StartAfterChoice } from "./StartAfterPicker";
import MemoryPressureBanner from "./MemoryPressureBanner";
import OpenDependenciesNote from "./OpenDependenciesNote";
import { dependencyIds, summarizeDependencies } from "../../shared/task-dependencies";
import { SendLaterIcon, WatchIcon, WatchingIcon } from "./TaskIcons";
import AgentInstallNotice, { findMissingVariantAgent, type AgentCheckState } from "./AgentInstallNotice";

const AGENT_NOTICE_ID = "launch-agent-install-notice";

interface VariantRow {
	agentId: string | null;
	configId: string | null;
	/** Per-launch managed account: `undefined` → default; `null` → system login;
	 *  string → that account. Seeded from the source task on retry. */
	accountId?: string | null;
	/** AWS profile pick for a Bedrock agent; seeded from the source task on retry. */
	bedrockProfile?: string | null;
	/** dev3's effort pick; seeded from the source task on retry. */
	harnessThinkingLevel?: HarnessThinkingLevel | null;
}

type LaunchMode = "spawn" | "addAttempts";

interface LaunchVariantsModalProps {
	task: Task;
	project: Project;
	targetStatus: TaskStatus;
	agents: CodingAgent[];
	globalSettings: GlobalSettings;
	dispatch: Dispatch<AppAction>;
	onClose: () => void;
	mode?: LaunchMode;
	/**
	 * Called when a launch-picker action changes global settings, such as
	 * adding or removing a favorite agent configuration.
	 */
	onGlobalSettingsChange?: (settings: GlobalSettings) => void;
	/** Open with Launch later → After task already picked. */
	initialStartAfter?: boolean;
}

function LaunchVariantsModal({
	task,
	project,
	targetStatus,
	agents,
	globalSettings,
	dispatch,
	onClose,
	mode = "spawn",
	onGlobalSettingsChange,
	initialStartAfter = false,
}: LaunchVariantsModalProps) {
	const t = useT();

	const dev3Offered = agents.some((agent) => agent.id === DEV3_AGENT_ID);
	// A task on someone else's code that already holds a dev3 mode starts on it: an Ask stored there is never loosened.
	const storedReview = task.foreignCode && dev3Offered && mode === "spawn" ? storedDev3Config(task) : null;

	const settingsStart = dev3SwitchStart(globalSettings, { coordinator: isCoordinatorTask(task), foreignCode: task.foreignCode });
	const dev3Start = settingsStart && { ...settingsStart, configId: storedReview ?? settingsStart.configId };

	// The setting may mean dev3 while no account can run it: the start then takes the terminal agent, as an unattended one does.
	const coordinatorDev3 = isCoordinatorTask(task) && dev3Offered && !isDev3Variant(task) ? coordinatorStartDefault(agents, globalSettings, true, task) : null;
	const coordinatorBlock = useCoordinatorDev3Block(coordinatorDev3?.agentId === DEV3_AGENT_ID ? coordinatorDev3.configId : null, coordinatorDev3?.accountId ?? undefined);

	function makeDefaultVariant(): VariantRow {
		// Coordinators start on their own setting; everything else on the global default, then the first agent.
		const coordinatorStart = isCoordinatorTask(task) ? coordinatorStartDefault(agents, globalSettings, dev3Offered && !coordinatorBlock, task) : null;
		const preset = isCoordinatorTask(task)
			? coordinatorStart
			: storedReview ? { agentId: DEV3_AGENT_ID, configId: storedReview } : null;
		const fallback = launchDefault(globalSettings, ownHarnessOn(globalSettings));
		let agentId: string | null = preset?.agentId ?? fallback.agentId ?? null;
		let agent = agentId ? agents.find((a) => a.id === agentId) : null;

		// If agent not found (null, undefined, or removed), use first available
		if (!agent && agents.length > 0) {
			agent = agents[0];
			agentId = agent.id;
		}

		// Settings resolution can pair defaultAgentId with a defaultConfigId from a
		// *different* harness (stale builtin id reset to the Claude default); using
		// it verbatim renders an empty Mode. Guard it like Spawn/Bug Hunters.
		const globalConfigMatchesAgent =
			!!fallback.configId &&
			(agent?.id === DEV3_AGENT_ID
				? parseDev3ConfigId(fallback.configId) != null
				: !!agent?.configurations.some((c) => c.id === fallback.configId));
		const normalConfigId =
			preset?.configId ??
			(globalConfigMatchesAgent ? fallback.configId : null) ??
			agent?.defaultConfigId ??
			agent?.configurations[0]?.id ??
			null;
		// The sandbox is a lesson, not anyone's repository: a first-run user meeting
		// "do you want to proceed?" from the agent CLI has no way to judge it, and the
		// guided tour would sit there waiting on work that never starts. So swap in the
		// bypass TWIN of what the user would normally get — same model, same effort —
		// because taking the first bypass preset instead silently changed the model too
		// (live QA: an Opus 5 default launched the sandbox on Fable 5).
		const normalConfig = agent && findAgentConfig(agent, normalConfigId);
		const sandboxBypass = project.sandbox
			? (agent?.configurations.find(
					(c) =>
						c.permissionMode === "bypassPermissions" &&
						c.model === normalConfig?.model &&
						c.effort === normalConfig?.effort,
				) ?? agent?.configurations.find((c) => c.permissionMode === "bypassPermissions"))
			: undefined;
		const configId = sandboxBypass ? geoConfigId(sandboxBypass.id, normalConfig?.bedrockGeo ?? null) : normalConfigId;
		// On retry (addAttempts) seed the source task's account so the attempt
		// re-runs under the same one; a fresh todo has none → the default preselect.
		// One of another agent stays out of an agent AWS pays for: its login field is not there to show it.
		const hidesLogin = agentId !== task.agentId && !!agent && !!agentAwsProvider(agent, findAgentConfig(agent, configId)?.baseCommandOverride);
		const row = { agentId, configId, accountId: hidesLogin ? undefined : task.accountId };
		return {
			...(dev3Start ? onDefaultDev3Account(row, dev3Start) : row),
			bedrockProfile: task.bedrockProfile,
			...(isHarnessThinkingLevel(task.harnessThinkingLevel) ? { harnessThinkingLevel: task.harnessThinkingLevel } : {}),
		};
	}

	const [variants, setVariants] = useState<VariantRow[]>(() => [makeDefaultVariant()]);
	const labelsOnce = !variants.some((variant) => variant.agentId === DEV3_AGENT_ID);
	const { keys: rowKeys, dropKey } = useRowKeys(variants.length);
	// Once: a dev3 row picked by hand after the answer stays, and its Account field says what is missing.
	const blockApplied = useRef(false);
	useEffect(() => {
		if (!coordinatorBlock || blockApplied.current) return;
		blockApplied.current = true;
		setVariants((prev) => prev.map((variant) => variant.agentId === DEV3_AGENT_ID ? makeDefaultVariant() : variant));
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [coordinatorBlock]);
	const [launching, setLaunching] = useState(false);
	// A double click lands before the disabled state renders; held after success, the dialog closes.
	const launchingRef = useRef(false);
	const [error, setError] = useState<string | null>(null);
	const [agentAvailability, setAgentAvailability] = useState<AgentCheckResult[]>([]);
	const [agentCheckState, setAgentCheckState] = useState<AgentCheckState>("checking");
	const [installedNow, setInstalledNow] = useState<string | null>(null);
	// A freshly created task has no explicit `watched` flag → fall back to the
	// remembered preference; an existing task with an explicit value keeps it.
	const [watched, setWatched] = useState(task.watched ?? globalSettings.watchByDefault ?? false);
	// "Start in…" — a deferred launch instead of spawning now (see handleSchedule).
	const [scheduleOpen, setScheduleOpen] = useState(initialStartAfter);
	const [scheduleTarget, setScheduleTarget] = useState<Date | null>(null);
	const [scheduleMode, setScheduleMode] = useState<ScheduleMode>("in");
	// "After task" — the Launch later panel's third mode: arm a start-after condition instead of a time.
	const [afterMode, setAfterMode] = useState(initialStartAfter);
	const [afterChoice, setAfterChoice] = useState<StartAfterChoice>({ prerequisiteId: null, until: "completed" });
	// A start-after condition always starts the task in progress, with one agent.
	const offersAfter = mode === "spawn" && targetStatus === "in-progress";
	const scheduleAfter = scheduleOpen && offersAfter && afterMode;
	const reducedMotion = useReducedMotion();
	const errorRef = useRef<HTMLDivElement>(null);

	// Asked of the bun process, i.e. the machine that will run the agent — in
	// remote mode that is the host, never the browser's machine.
	function recheckAgents() {
		const missingBefore = findMissingVariantAgent(variants, agents, agentAvailability)?.agent.name ?? null;
		setAgentCheckState("checking");
		setInstalledNow(null);
		api.request.checkAgentAvailability()
			.then((next) => {
				setAgentAvailability(next);
				setAgentCheckState("ready");
				if (findMissingVariantAgent(variants, agents, next)) return;
				if (missingBefore) setInstalledNow(missingBefore);
				// A refusal the host sent for a harness that is now present is history.
				setError((prev) => (isAgentNotInstalledError(prev) ? null : prev));
			})
			.catch(() => setAgentCheckState("unknown"));
	}

	useEffect(() => {
		recheckAgents();
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	const missingAgent = findMissingVariantAgent(variants, agents, agentAvailability);
	// A dev3 row with no signed-in account cannot run; its account line says why and signs in right there.
	const dev3Blocked = useDev3LaunchBlocked(variants, project.id);

	// Starting a To Do task that still depends on open tasks warns, and never refuses.
	const [openDependencies, setOpenDependencies] = useState<number[]>([]);
	// Keyed on the links, not the task object: an unrelated push for this task must not refetch the board.
	const dependencyKey = dependencyIds(task).join(",");
	useEffect(() => {
		if (mode !== "spawn" || task.status !== "todo" || !dependencyKey) return;
		let live = true;
		Promise.resolve()
			.then(() => api.request.getTasks({ projectId: project.id }))
			.then((all) => { if (live) setOpenDependencies(summarizeDependencies(task, all).open.map((d) => d.seq)); })
			.catch(() => {});
		return () => { live = false; };
	}, [mode, task.status, dependencyKey, project.id]);

	// Keep Tab/Shift+Tab inside the dialog — otherwise focus escapes to the
	// Kanban board behind the modal (labels, task cards), letting the user
	// operate hidden UI.
	const trapRef = useFocusTrap<HTMLDivElement>();
	// A held Enter from the gesture that opened this must not launch agents.
	useDialogKeyboardGuard(trapRef);

	useEscapeKey(onClose);
	// Enter → the dialog's CURRENT default action. With the Schedule panel open the
	// primary button says "Schedule", so Enter must schedule, never spawn — and it
	// does nothing until a time is set.
	useEffect(() => {
		function handleKey(e: KeyboardEvent) {
			if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
				// A control already handled it (a Select picking a row that opens a dialog),
				// or a dialog opened over this one (Connect a provider) owns the key.
				if (e.defaultPrevented || !isTopmostTrap(trapRef.current)) return;
				// Only an "implicit" Enter (nothing interactive focused) should launch.
				// If the user tab-focused a control, Enter must trigger that control's
				// own action — the agent/config pickers render as <button> (Select.tsx),
				// as do Watch/Cancel/Add/Remove — otherwise keyboard navigation causes
				// accidental, costly agent spawns.
				const el = document.activeElement as HTMLElement | null;
				const tag = el?.tagName;
				if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON" || tag === "SELECT" || tag === "A" || el?.isContentEditable) return;
				if (launching || variants.length === 0) return;
				if (scheduleAfter) {
					if (afterChoice.prerequisiteId && variants.length === 1) handleScheduleAfter();
					return;
				}
				if (scheduleOpen) {
					if (scheduleTarget) handleSchedule();
					return;
				}
				handleLaunch();
			}
		}
		window.addEventListener("keydown", handleKey);
		return () => window.removeEventListener("keydown", handleKey);
	// eslint-disable-next-line react-hooks/exhaustive-deps
	// agentAvailability: the handler's missing-harness guard must see the probe's answer.
	}, [launching, variants, scheduleOpen, scheduleTarget, agentAvailability, scheduleAfter, afterChoice]);

	function addVariant() {
		setVariants((prev) => [...prev, makeDefaultVariant()]);
	}

	function removeVariant(index: number, button: HTMLElement) {
		moveFocusOffRemoved(button);
		dropKey(index);
		setVariants((prev) => prev.filter((_, i) => i !== index));
	}

	/** A coordinator switched back to its own terminal agent gets the coordinator preset, not that agent's generic default. */
	function withCoordinatorPreset(variant: VariantRow, next: { agentId: string | null; configId: string | null }) {
		if (!isCoordinatorTask(task) || next.agentId === variant.agentId || next.agentId === DEV3_AGENT_ID) return next;
		const preset = coordinatorLaunchDefault(agents, globalSettings);
		return preset && preset.agentId === next.agentId ? { ...next, configId: preset.configId } : next;
	}

	function updateVariant(index: number, updates: Partial<VariantRow>) {
		setVariants((prev) =>
			prev.map((v, i) => (i === index ? { ...v, ...updates } : v)),
		);
	}

	// Star / unstar the given combo; bubbles fresh settings up so every variant
	// picker's favorites trigger + menu reflect the change.
	const handleToggleFavorite = useToggleFavorite(onGlobalSettingsChange);

	// Apply the (possibly preference-derived) Watch choice to the source task
	// before spawning/scheduling, so the toggle actually watches/unwatches it —
	// even when the user never clicked it. Variants inherit `watched` from the
	// source, so this must run first. Best-effort; never blocks the launch.
	async function applyWatchPreference() {
		if (watched === !!task.watched) return;
		try {
			const updated = await api.request.toggleTaskWatch({
				taskId: task.id,
				projectId: project.id,
				watched,
			});
			dispatch({ type: "updateTask", task: updated });
		} catch {
			// Watch is best-effort; never block the launch on it.
		}
	}

	async function handleLaunch() {
		if (missingAgent || dev3Blocked || launchingRef.current) return;
		launchingRef.current = true;
		setLaunching(true);
		setError(null);
		try {
			await applyWatchPreference();
			if (mode === "addAttempts") {
				const result = await api.request.addAttempts({
					taskId: task.id,
					projectId: project.id,
					variants,
				});
				// First element is the updated source task, rest are new attempts
				const [updatedSource, ...newAttempts] = result;
				dispatch({ type: "addAttempts", sourceTaskId: task.id, newAttempts, updatedSource });
				trackEvent("task_add_attempts", { attempt_count: newAttempts.length });
				posthog.capture("task_add_attempts", { attempt_count: newAttempts.length });
				for (const variant of variants) {
					trackAgentLaunched(agents, variant.agentId, variant.configId);
				}
			} else {
				const resultTasks = await api.request.spawnVariants({
					taskId: task.id,
					projectId: project.id,
					targetStatus,
					variants,
				});
				dispatch({ type: "spawnVariants", sourceTaskId: task.id, variants: resultTasks });
				trackEvent("task_spawned", { variant_count: resultTasks.length });
				posthog.capture("task_spawned", { variant_count: resultTasks.length, target_status: targetStatus });
				for (const variant of variants) {
					trackAgentLaunched(agents, variant.agentId, variant.configId);
				}
			}
			onClose();
		} catch (err) {
			launchingRef.current = false;
			setError(startErrorMessage(err, t));
			// The host refused: the picker's view was stale, so refresh it.
			if (isAgentNotInstalledError(String(err))) recheckAgents();
		}
		setLaunching(false);
	}

	// "Start in…" — persist a deferred launch instead of spawning now. The task
	// stays in To Do with a countdown badge; the bun scheduler fires the exact
	// variants captured here when the moment arrives. The in/at picker + its pure
	// time resolution live in the shared SchedulePicker (also used by "Send later").
	async function handleSchedule() {
		if (!scheduleTarget || missingAgent || dev3Blocked || launchingRef.current) return;
		launchingRef.current = true;
		const delayMs = scheduleTarget.getTime() - Date.now();
		setLaunching(true);
		setError(null);
		try {
			await applyWatchPreference();
			const updated = await api.request.scheduleTaskLaunch({
				taskId: task.id,
				projectId: project.id,
				at: scheduleTarget.toISOString(),
				targetStatus,
				variants,
			});
			dispatch({ type: "updateTask", task: updated });
			trackEvent("task_launch_scheduled", {
				variant_count: variants.length,
				delay_ms: delayMs,
				schedule_mode: scheduleMode,
			});
			posthog.capture("task_launch_scheduled", {
				variant_count: variants.length,
				delay_ms: delayMs,
				schedule_mode: scheduleMode,
				target_status: targetStatus,
			});
			onClose();
		} catch (err) {
			launchingRef.current = false;
			setError(startErrorMessage(err, t));
			// The host refused: the picker's view was stale, so refresh it.
			if (isAgentNotInstalledError(String(err))) recheckAgents();
		}
		setLaunching(false);
	}

	// "After task" — persist a start-after condition. The task stays in To Do with a
	// "Starts after #N" chip; the scheduler starts it with this one variant once the
	// prerequisite completes or its PR merges.
	async function handleScheduleAfter() {
		if (!afterChoice.prerequisiteId || variants.length !== 1 || missingAgent || dev3Blocked || launchingRef.current) return;
		launchingRef.current = true;
		setLaunching(true);
		setError(null);
		try {
			await applyWatchPreference();
			const updated = await api.request.setTaskLaunchAfter({
				taskId: task.id,
				projectId: project.id,
				prerequisiteTaskId: afterChoice.prerequisiteId,
				until: afterChoice.until,
				variant: variants[0]!,
			});
			dispatch({ type: "updateTask", task: updated });
			onClose();
		} catch (err) {
			launchingRef.current = false;
			setError(startErrorMessage(err, t));
			if (isAgentNotInstalledError(String(err))) recheckAgents();
		}
		setLaunching(false);
	}

	// A failed launch must not be silent for screen readers: role="alert" announces
	// it, and focus moves to the message so keyboard users land on the reason.
	useEffect(() => {
		if (error) errorRef.current?.focus();
	}, [error]);

	const isAddVariant = mode === "addAttempts";
	const title = isAddVariant ? t("launch.retryTitle") : t("launch.title");
	const launchLabel = isAddVariant
		? (launching ? t("launch.launching") : t("launch.launchVariant"))
		: (launching ? t("launch.launching") : t("launch.launch"));

	// Press feedback on the most consequential click in the app.
	const pressClass = reducedMotion ? "transition-colors" : "transition active:scale-[0.96]";
	// The two disabled meanings must not look the same: "nothing to launch yet"
	// greys the button out, while an in-flight launch keeps full colour + spinner.
	const notReady = !!missingAgent || dev3Blocked || (scheduleAfter
		? !afterChoice.prerequisiteId || variants.length !== 1
		: scheduleOpen ? !scheduleTarget || variants.length === 0 : variants.length === 0);
	// Missing harness keeps the button focusable (aria-disabled) so the reason is announced.
	const blockedProps = missingAgent
		? { "aria-disabled": true as const, "aria-describedby": AGENT_NOTICE_ID }
		: {};
	const primaryClass = `text-sm font-medium px-5 py-2 rounded-xl flex items-center gap-2 border ${pressClass} ${
		notReady
			? "bg-elevated text-fg-muted border-edge cursor-not-allowed"
			: "bg-accent-fill hover:bg-accent-fill-hover text-white border-transparent"
	}`;
	const spinner = launching && (
		<span
			className={`h-3 w-3 rounded-full border-2 border-white/30 border-t-white${reducedMotion ? "" : " animate-spin"}`}
			aria-hidden="true"
		/>
	);

	return (
		<div
			className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 glass-scrim"
			onClick={onClose}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="launch-variants-title"
				tabIndex={-1}
				data-tour-anchor="launch.modal"
				className="glass-dialog rounded-2xl shadow-2xl shadow-black/50 border border-edge-active w-full max-w-3xl mx-4 overflow-hidden outline-none"
				onClick={(e) => e.stopPropagation()}
			>
				{/* Header */}
				<div className="px-6 py-4 border-b border-edge">
					<div className="flex items-center justify-between gap-3">
						<div className="min-w-0">
							<div className="flex items-center gap-1.5">
								<h2 id="launch-variants-title" className="text-fg text-lg font-semibold">{title}</h2>
								<HelpSpot topicId="modal.launch-variants" className="w-5 h-5 text-base" />
							</div>
							<p className="text-fg-3 text-sm mt-1 truncate">{getTaskTitle(task)}</p>
						</div>
						<Tooltip
							content={watched ? t("task.unwatchTooltip") : t("task.watchTooltip")}
							detail={t("ttip.task.watch")}
						>
							<button
								onClick={() => setWatched(!watched)}
								className={`task-anim flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg transition-colors flex-shrink-0 ${
									watched
										? "text-accent bg-accent/10 border border-accent/25"
										: "text-fg-3 hover:text-fg hover:bg-overlay-hover border border-edge"
								}`}
								aria-label={watched ? t("task.unwatchTooltip") : t("task.watchTooltip")}
							>
								{watched ? <WatchingIcon className="w-4 h-4 flex-shrink-0" /> : <WatchIcon className="w-4 h-4 flex-shrink-0" />}
								<span className="text-xs font-medium">
									{watched ? t("task.watching") : t("task.watch")}
								</span>
							</button>
						</Tooltip>
					</div>
				</div>

				{/* Memory notice, outside the scrolling variant list so it cannot be
				    scrolled out of sight. The forecast scales with the variant count. */}
				<div className="px-6 pt-3 empty:hidden">
					<MemoryPressureBanner launchCount={variants.length} />
				</div>
				{!scheduleOpen && openDependencies.length > 0 && (
					<div className="px-6 pt-3">
						<OpenDependenciesNote seqs={openDependencies} projectId={project.id} />
					</div>
				)}

				{/* Variant rows. Every row shares one set of rails —
				    #N | picker | remove — so the index and the × line up with the
				    fields structurally, and the labels header below tracks the same
				    columns instead of being nudged with margins. */}
				<fieldset className="px-6 py-4 max-h-[50vh] overflow-y-auto">
					<legend className="sr-only">{t("launch.fieldsetLegend")}</legend>

					{/* Labels once for the whole list, not once per variant. The
					    transparent border + px-3 match a row card's own box, so the
					    columns align; the middle cell is the picker's width, so the
					    header appears exactly when the fields sit in a row. A dev3
					    launch has its own rows, so then each picker names its fields. */}
					{labelsOnce && <div className="grid grid-cols-[1.75rem_minmax(0,1fr)_1.5rem] gap-3 px-3 border border-transparent">
						<span />
						<div className={PICKER_HEADER_CONTAINER_CLASS}>
							<div className={`${pickerLabelsHeaderClass(true)} text-xs text-fg-3 mb-1`}>
								<span>{t("launch.favorites")}</span>
								<span>{t("launch.agent")}</span>
								<span>{t("launch.model")}</span>
								<span>{t("launch.mode")}</span>
							</div>
						</div>
						<span />
					</div>}

					<div className="space-y-3">
						{variants.map((variant, index) => (
							<div
								key={rowKeys[index]}
								role="group"
								aria-label={t("launch.variantGroup", { n: String(index + 1) })}
								className="grid grid-cols-[1.75rem_minmax(0,1fr)_1.5rem] items-start gap-3 p-3 bg-raised rounded-[1.25rem] border border-edge"
							>
								{/* Variant number. A control-height box, so the index reads as
								    centred against the fields beside it instead of riding
								    their top edge. */}
								<span className={`flex h-[34px] items-center text-accent font-bold text-sm ${labelsOnce ? "" : "mt-5"}`}>
									#{index + 1}
								</span>

								{/* Provider → Model → Mode (stacks in a narrow dialog) */}
								<AgentConfigPicker
									idPrefix={`variant-${index}`}
									launching={launching}
									projectId={project.id}
									agents={agents}
									agentId={variant.agentId}
									configId={variant.configId}
									dev3Start={dev3Start}
									agentAvailability={agentAvailability}
									onChange={(next) => updateVariant(index, withCoordinatorPreset(variant, next))}
									accountId={variant.accountId}
									onAccountChange={(accountId) => updateVariant(index, { accountId })}
									bedrockProfile={variant.bedrockProfile}
									onBedrockProfileChange={(bedrockProfile) => updateVariant(index, { bedrockProfile })}
									thinkingLevel={variant.harnessThinkingLevel}
									onThinkingLevelChange={(harnessThinkingLevel) => updateVariant(index, { harnessThinkingLevel })}
									taskThinkingLevel={isHarnessThinkingLevel(task.harnessThinkingLevel) ? task.harnessThinkingLevel : null}
								onAddAccount={() => leaveLaunchForAccountSettings(onClose, t("launch.accountAddLeaving"))}
									showLabels={!labelsOnce}
									pxpipeProxyEnabled={globalSettings.pxpipeProxyEnabled ?? false}
									showFavorites
									favorites={globalSettings.favorites ?? []}
									onToggleFavorite={handleToggleFavorite}
								/>

								{/* Remove button — the rail stays reserved with one variant
								    so the rows and the header never shift. */}
								{variants.length > 1 && (
									<button
										data-row-remove
										onClick={(e) => removeVariant(index, e.currentTarget)}
										className={`flex h-[34px] w-6 items-center justify-center text-fg-muted hover:text-danger ${pressClass}`}
										title={t("launch.removeVariant")}
									>
										<svg
											className="w-4 h-4"
											fill="none"
											stroke="currentColor"
											viewBox="0 0 24 24"
										>
											<path
												strokeLinecap="round"
												strokeLinejoin="round"
												strokeWidth={2}
												d="M6 18L18 6M6 6l12 12"
											/>
										</svg>
									</button>
								)}
							</div>
						))}
					</div>
					{/* A wrapper that is always in the box tree: when the fieldset gains or loses
					    a child here (`empty:hidden`, or a bare insert), Chromium leaves the variant
					    pickers above laid out at 0×0 and the row renders blank. */}
					<div>
						{coordinatorBlock && variants.some((variant) => variant.agentId !== DEV3_AGENT_ID) && (
							<p className="mt-3 text-xs text-fg-3" role="status" data-testid="coordinator-dev3-blocked">
								{t(COORDINATOR_BLOCK_KEYS[coordinatorBlock], { agent: coordinatorFallbackName(agents, globalSettings) })}
							</p>
						)}
						<AgentInstallNotice
							id={AGENT_NOTICE_ID}
							className="mt-3"
							state={agentCheckState}
							missing={missingAgent}
							installedNow={installedNow}
							onRecheck={recheckAgents}
						/>
					</div>
				</fieldset>

				{/* Error */}
				{error && (
					<div
						ref={errorRef}
						role="alert"
						tabIndex={-1}
						className="px-6 py-2 text-danger text-sm outline-none"
					>
						{t("launch.failedLaunch", { error })}
						<span className="text-fg-3 block">{t(launchFailureHintKey(error))}</span>
					</div>
				)}

				{/* Schedule picker — roomy panel instead of a cramped footer row */}
				{!isAddVariant && scheduleOpen && (
					<div className="px-6 py-3 border-t border-edge bg-raised/40">
						<SchedulePicker
							disabled={launching}
							onSubmit={() => { if (scheduleTarget && !launching) handleSchedule(); }}
							onTargetChange={(target, m) => { setScheduleTarget(target); setScheduleMode(m); }}
							extraModes={offersAfter ? [{
								id: "after",
								label: t("launch.modeAfter"),
								content: (
									<>
										<StartAfterPicker task={task} project={project} value={afterChoice} disabled={launching} onChange={setAfterChoice} />
										{variants.length > 1 && <p className="text-sm mt-1 text-danger">{t("launch.afterOneVariant")}</p>}
									</>
								),
							}] : undefined}
							onExtraModeChange={(id) => setAfterMode(id === "after")}
							initialExtraMode={initialStartAfter ? "after" : undefined}
						/>
					</div>
				)}

				{/* Footer — wraps on a phone-width viewport instead of squeezing the
				    labels into one-word-per-line columns. */}
				<div className="px-6 py-4 border-t border-edge flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
					{/* Virtual boards keep variants: `git.virtualWorkDir` keys each folder on
					    the task id. A gitless project would run them all in its one folder. */}
					{project.kind === "virtual" || hasGitWorkflow(project) ? (
						<button
							data-row-add
							onClick={addVariant}
							className={`text-accent hover:text-accent-emphasis text-sm font-medium whitespace-nowrap ${pressClass}`}
						>
							{t("launch.addVariant")}
						</button>
					) : <span />}

					<div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
						<button
							onClick={onClose}
							className={`text-fg-3 hover:text-fg text-sm px-3 py-1.5 whitespace-nowrap ${pressClass}`}
							disabled={launching}
						>
							{t("kanban.cancel")}
						</button>
						{!isAddVariant && (
							<button
								onClick={() => setScheduleOpen((v) => !v)}
								disabled={launching}
								className={`task-anim text-sm px-3 py-1.5 rounded-lg flex items-center gap-1.5 border whitespace-nowrap ${pressClass} ${
									scheduleOpen
										? "text-accent border-accent/40 bg-accent/10"
										: "text-fg-3 hover:text-fg border-transparent"
								}`}
								title={t("launch.startInHint")}
							>
								<SendLaterIcon className="w-3.5 h-3.5" />
								{t("launch.startIn")}
							</button>
						)}
						{scheduleOpen ? (
							<button
								onClick={scheduleAfter ? handleScheduleAfter : handleSchedule}
								disabled={launching || (notReady && !missingAgent)}
								{...blockedProps}
								className={primaryClass}
							>
								{spinner}
								{t("launch.schedule")}
							</button>
						) : (
							<button
								onClick={handleLaunch}
								disabled={launching || (notReady && !missingAgent)}
								{...blockedProps}
								className={primaryClass}
							>
								{spinner}
								{launchLabel}
							</button>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

export default LaunchVariantsModal;
