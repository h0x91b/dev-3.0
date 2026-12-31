import { useEffect, useRef, useState } from "react";
import { renderTaskLinks, taskLinkSlot, taskTitleSlot } from "./TaskSeqLink";
import { findAgentConfig, withoutHiddenLogin } from "../../shared/agent-live-models";
import { configNameWithGeo } from "../utils/bedrock-geo";
import { dev3SwitchStart } from "../../shared/coordinator-launch";
import { DEV3_AGENT_ID, launchDefault, parseDev3ConfigId, withoutDev3Agent } from "../../shared/dev3-agent";
import { useDev3LaunchBlocked } from "../harness/use-dev3-launch";
import type { AgentCheckResult, AgentLaunchChoice, AgentLaunchRequest, CodingAgent, GlobalSettings, LaunchVariant, TaskPriority } from "../../shared/types";
import { api } from "../rpc";
import { RPC_STATUS_EVENT } from "../diagnostics";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { moveFocusOffRemoved, useRowKeys } from "../hooks/useRowKeys";
import { useToggleFavorite } from "../hooks/useToggleFavorite";
import { useT } from "../i18n";
import { useProjectPrivacy } from "../sensitive-projects";
import { UNSOLICITED_DIALOG_QUIET_MS, useDialogKeyboardGuard } from "../utils/dialog-keyboard-guard";
import { useFocusTrap } from "../utils/useFocusTrap";
import { hibernateTerminalNote } from "../utils/hibernateConfirm";
import { useReducedMotion } from "../utils/useReducedMotion";
import AgentConfigPicker from "./AgentConfigPicker";
import ResumeAccountPicker, { isClaudePane, savedResumeAccount } from "./ResumeAccountPicker";
import AgentPickerSkeleton from "./AgentPickerSkeleton";
import MemoryPressureBanner from "./MemoryPressureBanner";
import TaskDialogSubjectCard from "./TaskDialogSubjectCard";
import { TaskRefText } from "./TaskRefText";
import { useTaskPriorityEditor } from "../hooks/useTaskPriorityEditor";
import ApprovalReasonNote from "./ApprovalReasonNote";
import OpenDependenciesNote from "./OpenDependenciesNote";

const NOT_INSTALLED_ID = "agent-launch-not-installed";

/**
 * The agent/config a fresh variant row starts on: the global default, falling
 * back to the first installed harness. The config is only honoured when it
 * belongs to the resolved agent — settings can pair `defaultAgentId` with a
 * `defaultConfigId` from a different harness, which renders an empty Mode.
 */
function defaultVariant(agents: CodingAgent[], settings: GlobalSettings): LaunchVariant {
	// A dev3 default applies only where dev3 is offered (a task launch with Own harness on); a spawn gets the terminal one.
	const fallback = agents.some((a) => a.id === DEV3_AGENT_ID)
		? launchDefault(settings, true)
		: { agentId: settings.defaultAgentId, configId: settings.defaultConfigId, accountId: undefined };
	let agentId: string | null = fallback.agentId ?? null;
	let agent = agentId ? agents.find((a) => a.id === agentId) : null;
	if (!agent && agents.length > 0) {
		agent = agents[0];
		agentId = agent.id;
	}
	const configMatches = agent?.id === DEV3_AGENT_ID
		? parseDev3ConfigId(fallback.configId) != null
		: !!agent?.configurations.some((c) => c.id === fallback.configId);
	const globalConfig = fallback.configId && configMatches ? fallback.configId : null;
	return {
		agentId,
		configId: globalConfig ?? agent?.defaultConfigId ?? agent?.configurations[0]?.id ?? null,
		...(agentId === DEV3_AGENT_ID && fallback.accountId ? { accountId: fallback.accountId } : {}),
	};
}

/** Whole seconds left until `at`, floored at 0. */
function secondsUntil(at: number): number {
	return Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

function formatCountdown(totalSeconds: number): string {
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

interface AgentLaunchRequestModalProps {
	request: AgentLaunchRequest;
	/** Answers the blocked CLI. `launch` is only set when approved. */
	onRespond: (approved: boolean, launch?: AgentLaunchChoice) => void;
}

/** Says why the dialog is missing data and offers a retry that does not wait for a reconnect. */
function LoadFailedNote({ message, onRetry }: { message: string; onRetry: () => void }) {
	const t = useT();
	return (
		<p data-testid="agent-launch-load-failed" className="text-fg-3 text-xs">
			{message}{" "}
			<button type="button" data-testid="agent-launch-load-retry" onClick={onRetry} className="text-accent hover:text-accent-emphasis font-medium">
				{t("agentLaunch.loadRetry")}
			</button>
		</p>
	);
}

/**
 * An agent asked to set another task running. Identity treatment matches every
 * other agent-initiated dialog (accent border, AI badge, Decline autofocused),
 * but the accepting button stays `primary`: a launch creates state and is
 * reversible, unlike the completion request that destroys a worktree
 * (UX_DECISIONS 2026-07-31, bible §6 `agent_request`).
 *
 * Unlike the completion dialog this cannot be a `confirm()` call — the answer
 * carries the agent/config/account the user picked, not just yes/no.
 */
function AgentLaunchRequestModal({ request, onRespond }: AgentLaunchRequestModalProps) {
	const t = useT();
	const trapRef = useFocusTrap<HTMLDivElement>();
	const reducedMotion = useReducedMotion();
	const { maskClass } = useProjectPrivacy();
	const mask = maskClass(request.projectId);
	// The asker's text blurs when either board is sensitive.
	const requesterMask = mask || maskClass(request.requesterProjectId);
	const [agents, setAgents] = useState<CodingAgent[]>([]);
	const [globalSettings, setGlobalSettings] = useState<GlobalSettings | null>(null);
	// One row per variant the launch will start. Exactly one until the user adds
	// more — approving without touching anything must never mint a group.
	const [variants, setVariants] = useState<LaunchVariant[]>([{ agentId: null, configId: null }]);
	// Mirrors `variants` synchronously so back-to-back picker callbacks in one tick
	// (e.g. clearing `accountId` before updating `agentId`) compose instead of overwriting.
	const variantsRef = useRef<LaunchVariant[]>(variants);
	variantsRef.current = variants;
	const { keys: rowKeys, dropKey } = useRowKeys(variants.length);
	// Seeded from the request: the target's own priority, or the requesting task's
	// when it never had one (issue #1496). Editable — this launch is the moment to
	// decide how urgent the new task is.
	const [priority, setPriority] = useState<TaskPriority>(request.draft?.priority ?? request.defaultPriority);
	const [launching, setLaunching] = useState(false);
	const { job } = request;
	const [jobsAtOnce, setJobsAtOnce] = useState(false);
	const acceptRef = useRef<HTMLButtonElement>(null);
	const [agentAvailability, setAgentAvailability] = useState<AgentCheckResult[]>([]);

	// Over a flapping remote socket either read can reject; a one-shot load would
	// leave the dialog waiting forever. It retries on every reconnect and on Retry.
	const [loadFailed, setLoadFailed] = useState(false);
	const retryLoadRef = useRef<() => void>(() => {});
	useEffect(() => {
		let cancelled = false;
		let loaded = false;
		let availabilityLoaded = false;
		function load() {
			if (!availabilityLoaded) {
				api.request.checkAgentAvailability().then((result) => {
					if (cancelled) return;
					availabilityLoaded = true;
					setAgentAvailability(result);
				}).catch(() => {});
			}
			if (loaded) return;
			setLoadFailed(false);
			Promise.all([
				api.request.getAgents(),
				api.request.getGlobalSettings(),
			]).then(([a, gs]) => {
				if (cancelled || loaded) return;
				loaded = true;
				setLoadFailed(false);
				// A spawned agent is a terminal pane beside the task's own: dev3 is never one.
				if (request.spawn) a = withoutDev3Agent(a);
				setAgents(a);
				setGlobalSettings(gs);
				// Nothing is interactive until settings land (the picker is a skeleton and
				// there is no add affordance), so this can seed the list outright.
				// A requester's suggestion only preselects; one naming an agent that has
				// since disappeared falls back to the default rather than an empty picker.
				const suggested = request.suggested && a.some((agent) => agent.id === request.suggested?.agentId) ? request.suggested : null;
				const draft = request.draft?.variants.filter((variant) => a.some((agent) => agent.id === variant.agentId)) ?? [];
				const initial = (draft.length ? draft : [request.spawn?.choice ?? suggested ?? defaultVariant(a, gs)]).map((variant) => withoutHiddenLogin(variant, a));
				variantsRef.current = initial;
				setVariants(initial);
			}).catch(() => {
				if (!cancelled && !loaded) setLoadFailed(true);
			});
		}
		retryLoadRef.current = load;
		load();
		const onRpcStatus = (e: Event) => {
			if ((e as CustomEvent<{ state?: string }>).detail?.state === "connected") load();
		};
		window.addEventListener(RPC_STATUS_EVENT, onRpcStatus);
		return () => {
			cancelled = true;
			retryLoadRef.current = () => {};
			window.removeEventListener(RPC_STATUS_EVENT, onRpcStatus);
		};
	}, []);

	// Escape declines: the CLI is blocked waiting, so dismissing without an
	// answer would leave the requesting agent hanging for the full timeout.
	// One answer per dialog: a second click or Escape can land before the queue drops it.
	const answeredRef = useRef(false);
	function respond(...answer: Parameters<typeof onRespond>) {
		if (answeredRef.current) return;
		answeredRef.current = true;
		onRespond(...answer);
	}
	useEscapeKey(() => respond(false));

	// Countdown only — the timer that actually approves lives in the bun process
	// and closes this dialog through `agentRequestResolved`. Rendering it from
	// the deadline (not a local tick budget) keeps a backgrounded tab honest.
	//
	// The deadline is re-read on mount rather than taken from the push: dialogs
	// queue instead of stacking, so this one may have waited minutes behind
	// another, and the bun side restarts its timer the moment we say we are on
	// screen. Drawing the original deadline would show a countdown the timer no
	// longer agrees with.
	const [autoApproveAt, setAutoApproveAt] = useState(request.autoApproveAt);
	// One-way: once a user has taken this dialog over, nothing re-arms the
	// countdown — not the deadline arriving late from `markAgentRequestShown`,
	// not a re-render, not another client.
	const heldRef = useRef(false);
	const [held, setHeld] = useState(false);
	useEffect(() => {
		let cancelled = false;
		api.request.markAgentRequestShown({ requestId: request.requestId })
			.then(({ autoApproveAt: deadline }) => {
				if (cancelled || heldRef.current) return;
				// Null: the bun side has no countdown — answered, never armed, or stopped while this dialog was away.
				if (deadline === null && request.autoApproveAt !== null) setHeld(true);
				setAutoApproveAt(deadline);
			})
			.catch(() => {});
		return () => { cancelled = true; };
	}, [request.requestId]);

	/**
	 * The countdown belongs to an absent user. The first real interaction means
	 * somebody is reading this dialog, and starting a task behind their back while
	 * they pick a model is the bug this exists to prevent. The bun process owns
	 * the timer that actually launches, so this has to travel there — hiding the
	 * countdown alone would leave the launch armed. It travels with no countdown
	 * running too: a retrying CLI must not restart one on a dialog a user touched.
	 */
	function takeOver() {
		if (heldRef.current) return;
		heldRef.current = true;
		if (autoApproveAt) setHeld(true);
		setAutoApproveAt(null);
		api.request.holdAgentLaunchAutoApprove({ requestId: request.requestId }).catch(() => {});
	}

	// Arrives while the user may be typing elsewhere: no key answers it until the
	// keyboard has gone quiet. Those swallowed keys still prove someone is here.
	useDialogKeyboardGuard(trapRef, { quietMs: UNSOLICITED_DIALOG_QUIET_MS, onKeyActivity: takeOver });

	// The dialog is broadcast to every client; a copy on another window must stop
	// counting down to a launch that can no longer fire on its own.
	useEffect(() => {
		const onHeld = (e: Event) => {
			if ((e as CustomEvent<{ requestId: string }>).detail?.requestId !== request.requestId) return;
			heldRef.current = true;
			setHeld(true);
			setAutoApproveAt(null);
		};
		// The CLIs waiting on it left, or one came back: nobody touched it, so the countdown may start again.
		const onCountdownChanged = (e: Event) => {
			const change = (e as CustomEvent<{ requestId: string; autoApproveAt: number | null }>).detail;
			if (heldRef.current || change?.requestId !== request.requestId) return;
			setHeld(change.autoApproveAt === null);
			setAutoApproveAt(change.autoApproveAt);
		};
		window.addEventListener("rpc:agentLaunchAutoApproveHeld", onHeld);
		window.addEventListener("rpc:agentLaunchCountdownChanged", onCountdownChanged);
		return () => {
			window.removeEventListener("rpc:agentLaunchAutoApproveHeld", onHeld);
			window.removeEventListener("rpc:agentLaunchCountdownChanged", onCountdownChanged);
		};
	}, [request.requestId]);

	const [secondsLeft, setSecondsLeft] = useState(() => (autoApproveAt ? secondsUntil(autoApproveAt) : 0));
	useEffect(() => {
		if (!autoApproveAt) return;
		setSecondsLeft(secondsUntil(autoApproveAt));
		const id = setInterval(() => setSecondsLeft(secondsUntil(autoApproveAt)), 1000);
		return () => clearInterval(id);
	}, [autoApproveAt]);

	// Mirror every pick back to the pending request: an auto-approval that fires while the user
	// is away launches it, and a dialog drawn again after a reload starts from it.
	function reportChoice(next: AgentLaunchChoice) {
		api.request.updateAgentLaunchChoice({ requestId: request.requestId, launch: next }).catch(() => {});
	}

	// A resume offers one choice: the Claude account. undefined keeps each pane's saved one.
	const [resumeAccount, setResumeAccount] = useState<string | null | undefined>(request.resume?.accountId);
	function updateResumeAccount(accountId: string | null) {
		setResumeAccount(accountId);
		reportChoice({ variants: [], resumeAccountId: accountId });
	}

	function updateVariants(nextOrUpdater: LaunchVariant[] | ((prev: LaunchVariant[]) => LaunchVariant[])) {
		const next = typeof nextOrUpdater === "function" ? nextOrUpdater(variantsRef.current) : nextOrUpdater;
		variantsRef.current = next;
		setVariants(next);
		reportChoice({ variants: next, ...(request.spawn ? {} : { priority }) });
	}

	function removeVariant(index: number, button: HTMLElement) {
		moveFocusOffRemoved(button);
		dropKey(index);
		updateVariants((prev) => prev.filter((_, i) => i !== index));
	}

	/** Another variant of a coordinator starts where the first one was proposed: on the Coordinator agent setting. */
	function addedVariant(settings: GlobalSettings): LaunchVariant {
		const { coordinator, suggested } = request;
		return coordinator && suggested && agents.some((agent) => agent.id === suggested.agentId) ? withoutHiddenLogin({ agentId: suggested.agentId, configId: suggested.configId, ...(suggested.accountId ? { accountId: suggested.accountId } : {}) }, agents) : defaultVariant(agents, settings);
	}

	const handleToggleFavorite = useToggleFavorite(setGlobalSettings);

	// Variants may run different harnesses, so "not installed" is a property of the
	// list: the first offending row names itself in the warning, and any of them
	// blocks the launch — a group that starts three worktrees and two agents is
	// worse than a launch that refuses.
	// A resume restores the saved harnesses and a session action starts none, so
	// neither offers a choice and there is nothing to vet here.
	const sessionAction = request.sessionAction;
	const asksDev3Hibernate = sessionAction?.kind === "hibernate" && sessionAction.dev3 === true;
	const [terminalNote, setTerminalNote] = useState<string | null>(null);
	useEffect(() => {
		if (!asksDev3Hibernate) return;
		let live = true;
		void hibernateTerminalNote({ taskId: request.taskId, projectId: request.projectId }, t).then((note) => { if (live) setTerminalNote(note); });
		return () => { live = false; };
	}, [asksDev3Hibernate, request.taskId, request.projectId, t]);
	const noAgentChoice = request.resume != null || sessionAction != null;
	// Only a launch decides the priority a task starts on. An extra agent, a resume or a
	// session action acts on a task that already runs, so its badge edits that task now.
	const editsLiveTask = request.spawn != null || noAgentChoice;
	const [livePriority, changeLivePriority] = useTaskPriorityEditor(
		editsLiveTask ? { taskId: request.taskId, projectId: request.projectId } : undefined,
		request.subject.priority,
	);
	const missing = noAgentChoice ? undefined : variants
		.map((variant, index) => ({ index, agent: agents.find((a) => a.id === variant.agentId) }))
		.find(({ agent }) => agent && agentAvailability.some((a) => a.agentId === agent.id && !a.installed));
	const selectedAgent = missing?.agent;
	const selectedAvailability = agentAvailability.find((a) => a.agentId === selectedAgent?.id);
	const agentNotInstalled = selectedAgent != null;
	// "Not ready" (missing agent / still loading) must not look like "in flight",
	// which keeps full colour and gets a spinner instead.
	// A resume or session action answers without agents or settings, so it never waits on them.
	const waitsForSettings = !noAgentChoice && !globalSettings;
	// A dev3 row with no signed-in account cannot run: block it, and hold the countdown so it cannot launch on its own.
	const dev3Blocked = useDev3LaunchBlocked(noAgentChoice ? [] : variants, request.projectId);
	useEffect(() => {
		if (dev3Blocked) takeOver();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [dev3Blocked]);
	const notReady = agentNotInstalled || waitsForSettings || dev3Blocked;
	// The user asked for this job: Enter starts it. Any other launch keeps the focus on Decline.
	useEffect(() => {
		if (job && !waitsForSettings) acceptRef.current?.focus();
	}, [job, waitsForSettings]);
	const canAddVariants = !request.spawn && request.canAddVariants && globalSettings != null;
	const pressFeedback = reducedMotion
		? "transition-colors"
		: "transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.96]";

	function handleLaunch() {
		if (agentNotInstalled || dev3Blocked) return;
		setLaunching(true);
		const resumeChoice = request.resume && resumeAccount !== undefined ? { variants: [], resumeAccountId: resumeAccount } : undefined;
		respond(true, noAgentChoice ? resumeChoice : { variants, ...(request.spawn ? {} : { priority }), ...(job && jobsAtOnce ? { startJobsAtOnce: true } : {}) });
	}

	// The backdrop deliberately does not dismiss: a CLI is blocked on this answer,
	// so a stray click on empty space must not decline someone's launch. Declining
	// stays deliberate — the Decline button or Escape. Its only job is to swallow
	// the press, which keeps focus on the autofocused Decline instead of dropping
	// it on `body`.
	return (
		<div
			className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 glass-scrim"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) e.preventDefault();
			}}
			// Capture, so nothing inside can swallow the signal. Only events a human
			// produces are listened for: mount, autofocus and programmatic updates
			// raise none of them, and a passing cursor raises no pointerdown either.
			onPointerDownCapture={takeOver}
			onKeyDownCapture={takeOver}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="agent-launch-title"
				tabIndex={-1}
				data-confirm-panel
				className="glass-dialog rounded-2xl shadow-2xl shadow-black/50 border border-accent/40 w-full max-w-2xl mx-4 max-h-[calc(100vh-2rem)] flex flex-col overflow-hidden outline-none"
			>
				{/* Only the content scrolls — a blocked CLI waits on the footer answer,
				    so Decline/Launch must stay visible on a short viewport. */}
				<div className="px-6 py-4 space-y-3 flex-1 min-h-0 overflow-y-auto">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
						<div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-accent/15 text-accent text-xs font-medium">
							<span className="text-sm leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>
								{"\u{F06A9}"}
							</span>
							{t("confirmDialog.agentBadge")}
						</div>
						{request.queuePosition && (
							<span className="text-fg-3 text-xs tabular-nums" data-testid="agent-launch-queue-position">
								{t("agentLaunch.queuePosition", { index: String(request.queuePosition.index + 1), total: String(request.queuePosition.size) })}
							</span>
						)}
					</div>

					<h2 id="agent-launch-title" className="text-fg text-lg font-semibold">
						{job ? t("agentLaunch.titleJob")
							: sessionAction?.kind === "hibernate" ? t("agentLaunch.titleHibernate")
							: sessionAction?.kind === "wake-shell" ? t("agentLaunch.titleWakeShell")
							: sessionAction?.kind === "wake-dev3" ? t("agentLaunch.titleWakeDev3")
							: sessionAction?.kind === "close-agent" ? t("agentLaunch.titleCloseAgent")
							: sessionAction?.kind === "make-main" ? t("agentLaunch.titleMakeMain")
							: request.resume ? t("agentLaunch.titleResume") : request.spawn ? t("agentLaunch.titleSpawn") : request.scratch ? t("agentLaunch.titleScratch") : t("agentLaunch.title")}
					</h2>

					{job?.first && <p className="text-fg-2 text-sm text-pretty" data-testid="agent-launch-job-hint">{t("agentLaunch.jobHint")}</p>}
					{job?.behind && <p className="text-fg-2 text-sm text-pretty">{t("jobCard.behindAny")}</p>}
					{!job && <p className={`text-fg-2 text-sm leading-relaxed ${requesterMask}`}>
						{request.requesterSender
							? t("agentLaunch.requestedBySender", {
								label: request.requesterSender.label,
								id: request.requesterSender.senderId,
							})
							: renderTaskLinks(t("agentLaunch.requestedBy", {
								seq: taskLinkSlot("from", String(request.requesterSeq)),
								title: taskTitleSlot("from", request.requesterTitle),
							}), {
								// The dialog stays: a launch has no bar to wait on, so the asker opens behind it.
								// An asker whose board is unknown stays plain text: its seq means nothing on the target's board.
								from: request.requesterProjectId
									? { seq: request.requesterSeq, projectId: request.requesterProjectId, taskId: request.requesterTaskId, hint: t("taskRef.openBehindDialog") }
									: null,
							})}
					</p>}

					{request.reason && <ApprovalReasonNote reason={request.reason} projectId={request.projectId} requesterProjectId={request.requesterProjectId} />}
					{request.openDependencies && <OpenDependenciesNote seqs={request.openDependencies} projectId={request.projectId} />}

					<TaskDialogSubjectCard
						title={request.taskTitle}
						body={request.scratch ? t("agentLaunch.scratchHasNoPrompt") : (request.subject.overview ?? undefined)}
						seqLabel={request.subject.seqLabel}
						projectName={request.subject.projectName}
						projectId={request.projectId}
						taskId={request.taskId}
						priority={editsLiveTask ? livePriority : priority}
						onPriorityChange={editsLiveTask ? changeLivePriority : (next) => {
							setPriority(next);
							reportChoice({ variants, priority: next });
						}}
						labels={request.subject.labels}
					/>

					{request.spawn?.prompt && (
						<div className="space-y-1">
							<p className="text-fg-3 text-xs">{t("agentLaunch.initialPrompt")}</p>
							<pre className={`text-fg-2 text-sm whitespace-pre-wrap break-words max-h-40 overflow-y-auto ${mask}`}><TaskRefText text={request.spawn.prompt} contextProjectId={request.requesterProjectId ?? request.projectId} pathLinks={false} /></pre>
						</div>
					)}
					{request.spawn?.handoff && (
						<p className="text-fg-3 text-xs">
							{request.spawn.handoffFrom
								? t("agentLaunch.spawnHandoffFrom", { agent: request.spawn.handoffFrom.agent, pane: request.spawn.handoffFrom.paneId })
								: t("agentLaunch.spawnHandoff")}
						</p>
					)}
					{request.spawn?.asMain && <p className="text-fg-3 text-xs">{t("agentLaunch.spawnAsMain")}</p>}
					{request.spawn?.closeSource && <p className="text-fg-3 text-xs">{t("agentLaunch.spawnCloseSource")}</p>}
					{request.spawn?.window && <p className={`text-fg-3 text-xs ${mask}`}>{t("agentLaunch.spawnWindow", { name: request.spawn.window })}</p>}
					{request.spawn?.joinsDev3 && <p className="text-fg-3 text-xs">{t("agentLaunch.spawnJoinsDev3")}</p>}

					{/* Only speaks up under real pressure, and the forecast scales with
					    the variant count — same banner the Launch modal shows. A session
					    action starts no agent, so it has nothing to forecast. */}
					{!sessionAction && (
						<div className="empty:hidden">
							<MemoryPressureBanner launchCount={request.resume ? request.resume.panes.length : variants.length} />
						</div>
					)}

					{sessionAction ? (
						<p data-testid="agent-launch-session-action" className="text-fg-2 text-sm leading-relaxed whitespace-pre-line">
							{sessionAction.kind === "wake-shell"
								? t("agentLaunch.wakeShellNote")
								: sessionAction.kind === "wake-dev3"
								? t("agentLaunch.wakeDev3Note")
								: sessionAction.kind === "close-agent"
								? t("agentLaunch.closeAgentNote", { agent: sessionAction.agentLabel, pane: sessionAction.paneId })
								: sessionAction.kind === "make-main"
								? t("agentLaunch.makeMainNote", { agent: sessionAction.agentLabel, pane: sessionAction.paneId })
								: sessionAction.dev3
								? [t("task.hibernateConfirmBodyDev3"), ...(terminalNote ? [terminalNote] : [])].join("\n\n")
								: sessionAction.paneCount > 1
									? `${t("task.hibernateConfirmBody")}\n\n${t("task.hibernateConfirmMulti", { count: String(sessionAction.paneCount) })}`
									: t("task.hibernateConfirmBody")}
						</p>
					) : request.resume ? (
						<div className="space-y-2" data-testid="agent-launch-resume-panes">
							{/* No picker appears below once the account list failed, so do not promise one. */}
							<p className="text-fg-3 text-xs">{t(request.resume.panes.some(isClaudePane) && !loadFailed ? "agentLaunch.resumeNoteAccount" : "agentLaunch.resumeNote")}</p>
							<ul className="space-y-1.5">
								{request.resume.panes.map((pane, index) => {
									const agent = agents.find((a) => a.id === pane.agentId);
									const config = (agent ? findAgentConfig(agent, pane.configId) : undefined);
									return (
										<li key={index} className="flex items-baseline gap-3 px-3 py-2 rounded-lg bg-raised text-sm">
											<span className="text-fg font-medium shrink-0">
												{agent?.name ?? pane.agentId ?? "—"}
												{config ? <span className="text-fg-3 font-normal"> · {configNameWithGeo(config)}</span> : null}
											</span>
											<span className="text-fg-3 text-xs font-mono truncate">
												{pane.neverStarted ? t("agentLaunch.resumeStartAgain") : pane.sessionId ? t("agentLaunch.resumeConversation", { id: pane.sessionId.slice(0, 8) }) : t(index > 0 ? "agentLaunch.resumeNotStarted" : "agentLaunch.resumeLatest")}
											</span>
										</li>
									);
								})}
							</ul>
							<ResumeAccountPicker
								panes={request.resume.panes}
								agents={agents}
								value={resumeAccount !== undefined ? resumeAccount : savedResumeAccount(request.resume.panes, undefined)}
								onChange={updateResumeAccount}
								projectId={request.projectId}
								taskId={request.taskId}
							/>
							{loadFailed && request.resume.panes.some(isClaudePane) ? (
								<LoadFailedNote
									message={t(resumeAccount !== undefined ? "agentLaunch.resumeAccountsUnavailableRequested" : "agentLaunch.resumeAccountsUnavailable")}
									onRetry={() => retryLoadRef.current()}
								/>
							) : null}
						</div>
					) : globalSettings ? (
						<div className="space-y-2">
							{variants.map((variant, index) => (
								<div
									key={rowKeys[index]}
									// A single launch is not a group and gets no rails: the row
									// chrome (#N, remove) appears only once there is a second
									// variant to tell apart.
									{...(variants.length > 1
										? { role: "group", "aria-label": t("launch.variantGroup", { n: String(index + 1) }) }
										: {})}
									className={variants.length > 1
										? "grid grid-cols-[1.75rem_minmax(0,1fr)_1.5rem] items-start gap-3"
										: undefined}
								>
									{variants.length > 1 && (
										<span className="flex h-[34px] items-center text-accent font-bold text-sm">
											#{index + 1}
										</span>
									)}
									<AgentConfigPicker
										idPrefix={`agent-launch-${index}`}
										launching={launching}
										agents={agents}
										agentId={variant.agentId}
										configId={variant.configId}
										dev3Start={dev3SwitchStart(globalSettings, { coordinator: !!request.coordinator, foreignCode: request.foreignCode })}
										agentAvailability={agentAvailability}
										onChange={(next) => updateVariants((prev) =>
											prev.map((v, i) => (i === index ? { ...v, ...next } : v)),
										)}
										accountId={variant.accountId}
										projectId={request.projectId}
										onAccountChange={(accountId) => updateVariants((prev) =>
											prev.map((v, i) => {
												if (i !== index) return v;
												if (accountId === undefined) {
													const { accountId: _dropped, ...rest } = v;
													return rest;
												}
												return { ...v, accountId };
											}),
										)}
										bedrockProfile={variant.bedrockProfile}
										onBedrockProfileChange={(bedrockProfile) => updateVariants((prev) =>
											prev.map((v, i) => (i === index ? { ...v, bedrockProfile } : v)),
										)}
										thinkingLevel={variant.harnessThinkingLevel}
										taskThinkingLevel={request.taskThinkingLevel ?? null}
										onThinkingLevelChange={(harnessThinkingLevel) => updateVariants((prev) =>
											prev.map((v, i) => (i === index ? { ...v, harnessThinkingLevel } : v)),
										)}
										// Labels once, above the first row only — repeating them per
										// variant is the vertical bloat the Launch modal already rejected.
										showLabels={index === 0}
										pxpipeProxyEnabled={globalSettings.pxpipeProxyEnabled ?? false}
										showFavorites
										favorites={globalSettings.favorites ?? []}
										onToggleFavorite={handleToggleFavorite}
									/>
									{variants.length > 1 && (
										<button
											type="button"
											data-row-remove
											onClick={(e) => removeVariant(index, e.currentTarget)}
											disabled={launching}
											className={`flex h-[34px] w-6 items-center justify-center text-fg-muted hover:text-danger disabled:opacity-50 ${pressFeedback}`}
											title={t("launch.removeVariant")}
											aria-label={t("launch.removeVariant")}
										>
											<svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
												<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
											</svg>
										</button>
									)}
								</div>
							))}

							{/* Beside the list it grows, never in the footer: the footer's left
							    slot is the countdown, and it must stay visible on a short
							    viewport with only Decline and Launch beside it. */}
							{canAddVariants && (
								<button
									type="button"
									data-testid="agent-launch-add-variant"
									data-row-add
									onClick={() => updateVariants([...variants, addedVariant(globalSettings)])}
									disabled={launching}
									className={`text-accent hover:text-accent-emphasis text-sm font-medium disabled:opacity-50 ${pressFeedback}`}
								>
									{t("launch.addVariant")}
								</button>
							)}
						</div>
					) : (
						<>
							<AgentPickerSkeleton />
							{loadFailed ? <LoadFailedNote message={t("agentLaunch.agentsUnavailable")} onRetry={() => retryLoadRef.current()} /> : null}
						</>
					)}

					{job && (
						<label className="flex w-fit items-center gap-2 text-fg-2 text-sm cursor-pointer max-sm:min-h-[44px]">
							<input type="checkbox" checked={jobsAtOnce} disabled={launching} onChange={(e) => setJobsAtOnce(e.target.checked)} className="h-4 w-4 rounded accent-accent" data-testid="agent-launch-jobs-at-once" />
							{t("agentLaunch.jobsAtOnce")}
						</label>
					)}

					{agentNotInstalled && selectedAgent && (
						<div id={NOT_INSTALLED_ID} className="p-3 rounded-lg bg-warning/10 border border-warning/20">
							<p className="text-warning-strong text-xs font-medium mb-1">
								{t("spawnAgent.notInstalled", { name: selectedAgent.name })}
							</p>
							{selectedAvailability?.installCommand && (
								<code className="text-warning-strong bg-warning/10 px-2 py-0.5 rounded text-xs font-mono">
									{selectedAvailability.installCommand}
								</code>
							)}
						</div>
					)}
				</div>

				<div className="px-6 py-4 border-t border-edge flex items-center justify-end gap-3 flex-shrink-0">
					{autoApproveAt && !launching && (
						<p
							data-testid="agent-launch-countdown"
							className="text-fg-3 text-xs mr-auto"
							// Polite, not assertive: a per-second tick read out loud would
							// drown everything else in the dialog.
							aria-live="off"
						>
							{t(sessionAction?.kind === "hibernate" ? "agentLaunch.autoHibernateIn"
								: sessionAction?.kind === "wake-shell" || sessionAction?.kind === "wake-dev3" ? "agentLaunch.autoWakeIn"
								: sessionAction?.kind === "close-agent" ? "agentLaunch.autoCloseAgentIn"
								: sessionAction?.kind === "make-main" ? "agentLaunch.autoMakeMainIn"
								: request.resume ? "agentLaunch.autoResumeIn" : "agentLaunch.autoApproveIn", { time: formatCountdown(secondsLeft) })}
						</p>
					)}
					{/* A countdown that simply vanishes reads as a glitch; say why it is
					    gone instead, in the slot it occupied. */}
					{held && !launching && (
						<p data-testid="agent-launch-held" className="text-fg-3 text-xs mr-auto">
							{t("agentLaunch.autoApproveHeld")}
						</p>
					)}
					<button
						type="button"
						autoFocus={!job}
						onClick={() => respond(false)}
						disabled={launching}
						className={`px-4 py-2 text-sm whitespace-nowrap rounded-lg text-fg-2 hover:text-fg hover:bg-overlay-hover disabled:opacity-50 ${pressFeedback}`}
					>
						{t(job ? "agentLaunch.notNow" : "agentLaunch.decline")}
					</button>
					{/* Not-installed keeps the button focusable (aria-disabled) so its
					    reason is announced; only the in-flight case is natively disabled. */}
					<button
						ref={acceptRef}
						type="button"
						data-testid="agent-launch-accept"
						onClick={handleLaunch}
						disabled={launching || waitsForSettings || dev3Blocked}
						aria-disabled={agentNotInstalled || undefined}
						aria-describedby={agentNotInstalled && selectedAgent ? NOT_INSTALLED_ID : undefined}
						className={`px-4 py-2 text-sm whitespace-nowrap rounded-lg inline-flex items-center gap-2 ${pressFeedback} ${
							notReady
								? "bg-elevated text-fg-muted border border-edge cursor-not-allowed"
								: "bg-accent-fill hover:bg-accent-fill-hover text-white"
						}`}
					>
						{launching && (
							<span
								className={`h-3 w-3 rounded-full border-2 border-white/30 border-t-white${reducedMotion ? "" : " animate-spin"}`}
								aria-hidden="true"
							/>
						)}
						{/* The button must say how many tasks the click starts — approving a
						    three-variant group under a bare "Launch" is a surprise the user
						    pays for in worktrees. */}
						{launching
							? sessionAction?.kind === "hibernate" ? t("agentLaunch.hibernating")
								: sessionAction?.kind === "wake-shell" || sessionAction?.kind === "wake-dev3" ? t("agentLaunch.waking")
								: sessionAction?.kind === "close-agent" ? t("agentLaunch.closingAgent")
								: sessionAction?.kind === "make-main" ? t("agentLaunch.makingMain")
								: request.resume ? t("agentLaunch.resuming") : t("agentLaunch.launching")
							: sessionAction?.kind === "hibernate" ? t("task.hibernateConfirmCta")
							: sessionAction?.kind === "wake-shell" ? t("terminal.wakeShell")
							: sessionAction?.kind === "wake-dev3" ? t("agentLaunch.wakeDev3")
							: sessionAction?.kind === "close-agent" ? t("agentLaunch.closeAgent")
							: sessionAction?.kind === "make-main" ? t("agentLaunch.makeMain")
							: request.resume ? t("agentLaunch.resume")
							: variants.length > 1
								? t.plural("agentLaunch.launchVariants", variants.length)
								: request.spawn ? t("spawnAgent.spawn") : t("agentLaunch.launch")}
					</button>
				</div>
			</div>
		</div>
	);
}

export default AgentLaunchRequestModal;
