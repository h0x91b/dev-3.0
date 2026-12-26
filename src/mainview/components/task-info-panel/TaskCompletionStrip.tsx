import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { isAttachedRepoInTaskFolder, taskUsesWorktree, type Project, type Task } from "../../../shared/types";
import { useT, type TFunction } from "../../i18n";
import { api } from "../../rpc";
import { OPEN_SETTINGS_SECTION_EVENT } from "../../state";
import { completionHandOffFocused, completionHandOffWantsFocus, completionOfferTitle, keepTaskOpen, registerCompletionOverlayHost, registerCompletionStrip, useCompletionOverlayHosted, useTaskStripOffer, type CompletionOffer, type CompletionOfferAnswer } from "../../completion-offers";
import { WorktreeSettingsIcon } from "../TaskIcons";
import { MergeIcon } from "./GitIcons";
import ApprovalReasonNote from "../ApprovalReasonNote";
import { renderTaskLinks } from "../TaskSeqLink";
import { requesterLink } from "../../utils/approvalRequester";
import { completionCheck, unsavedWorkWarning } from "../../utils/confirmTaskCompletion";
import { useTaskPaneState } from "../../hooks/useTaskPaneState";
import { runPaneAction } from "../../pane-state-bus";
import { toast } from "../../toast";
import type { TaskPaneState } from "../../../shared/task-panes";

/** Pointer clicks count only after this long, so a click aimed at what was there before cannot answer. */
export const COMPLETION_STRIP_ARM_MS = 600;

/** The bar's panel opens only after the pointer rests this long, so a pointer passing the corner never covers the input row. */
export const COMPLETION_BAR_HOVER_OPEN_MS = 150;

type GitCheck = { state: "skipped" } | { state: "checking" } | { state: "done"; warning: string | null } | { state: "unknown" };

/** Something (the inline diff) covers the task's own view: its hosts stand down and the `fallback` over it asks. */
export const CompletionViewCoveredContext = createContext(false);

/** Always the same wrapper, so splitting, zooming or switching windows never remounts the buttons. */
const HOST = "pointer-events-none absolute flex items-end justify-end [&>*]:pointer-events-auto";

/** The chat floats them over the row above its composer; without the room, over the end of the transcript, which `CHAT_STRIP_CLEARANCE` keeps free. */
const CHAT_HOST = `${HOST} inset-x-4 bottom-full sm:inset-x-6 md:[@container(min-width:40rem)]:inset-x-0 md:[@container(min-width:40rem)]:bottom-0`;
export const CHAT_STRIP_SLOT = "min-w-0 flex-1 self-stretch md:[@container(min-width:40rem)]:relative";
export const CHAT_STRIP_CLEARANCE = "harness-clearance h-10 shrink-0 md:[@container(min-width:40rem)]:hidden";

/**
 * The task's waiting merge or agent completion offer: buttons floating at the bottom of
 * the task, never a row that takes layout height. `overlay` sits in the agent's pane of a
 * terminal, `chat` just above a dev3 chat's composer, and `fallback` at the bottom of the
 * task's view while neither is on screen. It takes focus only when the user handed the
 * ask over from the dialog, so an offer that lands while they type cannot steal a keystroke.
 */
export default function TaskCompletionStrip({ task, project, variant }: {
	task: Task; project: Project; variant: "overlay" | "chat" | "fallback";
}) {
	const offer = useTaskStripOffer(task.id);
	const hosted = useCompletionOverlayHosted(task.id);
	const paneState = useTaskPaneState(task.id);
	const covered = useContext(CompletionViewCoveredContext);
	const hosts = variant !== "fallback" && !covered;
	useEffect(() => registerCompletionStrip(task.id), [task.id]);
	// Before paint, so the fallback never flashes under a host.
	useLayoutEffect(() => (hosts ? registerCompletionOverlayHost(task.id) : undefined), [task.id, hosts]);
	if (!offer || (variant === "fallback" ? hosted : covered)) return null;
	if (variant !== "overlay") {
		return (
			<div className={variant === "chat" ? CHAT_HOST : `${HOST} inset-x-3 bottom-1 z-20`} data-testid="task-completion-strip-pane" data-variant={variant}>
				<Strip key={offer.id} offer={offer} task={task} project={project} />
			</div>
		);
	}
	const placement = agentPanePlacement(paneState);
	const revealPaneId = placement === "hidden" && offer.kind === "agent" ? paneState?.agentPaneId ?? undefined : undefined;
	const insets = typeof placement === "string" ? { inset: 0 } : placement;
	return (
		<div className="pointer-events-none absolute z-20" style={insets} data-testid="task-completion-strip-pane" data-variant={variant}>
			{/* On a wide pane the corner is far from the prompt, so the buttons stop within 72rem of its left edge. */}
			<div className={`${HOST} inset-0 pb-1 pl-3 pr-[max(0.75rem,calc(100%-72rem))]`}>
				<Strip key={offer.id} offer={offer} task={task} project={project} revealPaneId={revealPaneId} />
			</div>
		</div>
	);
}

/**
 * Where the bar goes, so it sits beside the prompt the agent waits at: the agent
 * pane's insets of the terminal area, or the whole terminal when the agent fills it
 * or its pane is unknown or gone. "hidden" means the agent's pane is out of view, under
 * another zoomed pane or in another tmux window: the bar spans the terminal and
 * offers to show the agent.
 */
export function agentPanePlacement(state: TaskPaneState | null): CSSProperties | "terminal" | "hidden" {
	if (!state) return "terminal";
	// A backend that does not report agentPaneId yet: the agent runs in the first pane.
	const agentPaneId = state.agentPaneId === undefined ? [...state.panes].sort((a, b) => a.index - b.index)[0]?.paneId : state.agentPaneId;
	if (!agentPaneId) return "terminal";
	const agent = state.panes.find((pane) => pane.paneId === agentPaneId);
	if (!agent) return "hidden";
	if (state.zoomedPaneId) return state.zoomedPaneId === agent.paneId ? "terminal" : "hidden";
	if (state.panes.length < 2) return "terminal";
	const pct = (value: number) => `${Math.max(0, Math.min(1, value)) * 100}%`;
	return {
		left: pct(agent.rect.x),
		right: pct(1 - agent.rect.x - agent.rect.width),
		top: pct(agent.rect.y),
		bottom: pct(1 - agent.rect.y - agent.rect.height),
	};
}

/**
 * Focuses `target` once no modal is open, then for `ms` takes focus back from the page body or a
 * terminal (a closing dialog's restore, ghostty's own focus on open). Any user click or key ends it.
 */
export function focusAfterDialogCloses(target: () => HTMLElement | null, onDone: () => void, ms = 1_500): () => void {
	let raf = 0;
	let focused = false;
	const until = Date.now() + ms;
	const cancel = () => {
		cancelAnimationFrame(raf);
		window.removeEventListener("pointerdown", finish, true);
		window.removeEventListener("keydown", finish, true);
	};
	function finish() {
		cancel();
		onDone();
	}
	const step = () => {
		const el = target();
		// Gone: a remount of the bar (fallback to host) picks the claim up.
		if (!el?.isConnected) return cancel();
		if (Date.now() > until) return finish();
		const active = document.activeElement;
		const stolen = !active || active === document.body || !!active.closest("[data-terminal]");
		if (active !== el && (!focused || stolen) && !document.querySelector("[aria-modal='true']")) {
			el.focus({ preventScroll: true });
			focused = document.activeElement === el;
		}
		raf = requestAnimationFrame(step);
	};
	window.addEventListener("pointerdown", finish, true);
	window.addEventListener("keydown", finish, true);
	raf = requestAnimationFrame(step);
	return cancel;
}

/** What completing removes: the worktree and the session, the session, or the session but not the folder. */
export function completionOfferNote(task: Task, project: Project, t: TFunction): string {
	const note = t(!taskUsesWorktree(project, task) ? "completionStrip.folderNote" : task.worktreePath ? "completionStrip.worktreeNote" : "completionStrip.sessionNote");
	return isAttachedRepoInTaskFolder(task) ? `${note} ${t("task.attachedWorktreeNote")}` : note;
}

/**
 * One line: what happened and the two answers. The note, the agent's reason, any unsaved-work
 * warning and a merge's secondary controls open upward on hover, from the chevron, or after a
 * Complete click that would lose work; the answers stay put.
 */
function Strip({ offer, task, project, revealPaneId }: {
	offer: CompletionOffer; task: Task; project: Project; revealPaneId?: string;
}) {
	const t = useT();
	const reveal = () => {
		if (!revealPaneId) return;
		runPaneAction(task.id, { kind: "reveal", paneId: revealPaneId }).catch((err) => {
			toast.error(t("completionStrip.showAgentFailed", { error: err instanceof Error ? err.message : String(err) }), { taskId: task.id });
		});
	};
	const armedRef = useRef(false);
	const keepOpenRef = useRef<HTMLButtonElement>(null);
	// Only the user's own hand-off from the dialog moves focus here, and flashes the bar once.
	const [highlight, setHighlight] = useState(() => completionHandOffWantsFocus(offer.taskId));
	useEffect(() => {
		if (!completionHandOffWantsFocus(offer.taskId)) return;
		return focusAfterDialogCloses(() => keepOpenRef.current, () => completionHandOffFocused(offer.taskId));
		// Once per offer: the strip is keyed by offer id.
	}, []);
	const highlightClass = highlight ? "motion-safe:animate-[dev3-handoff-ring_1s_ease-out]" : "";
	const endHighlight = (event: { target: EventTarget; currentTarget: EventTarget }) => {
		if (event.target === event.currentTarget) setHighlight(false);
	};
	const check = completionCheck(task, project);
	const skipGit = check === "none";
	const [git, setGit] = useState<GitCheck>(skipGit ? { state: "skipped" } : { state: "checking" });
	const [lossAcknowledged, setLossAcknowledged] = useState(false);
	const [hoverOpen, setHoverOpen] = useState(false);
	const [pinnedOpen, setPinnedOpen] = useState(false);
	const panelId = useId();
	const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const cancelHoverOpen = () => {
		if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
		hoverTimerRef.current = null;
	};
	useEffect(() => cancelHoverOpen, []);

	// Filled after mount: a live region announces a change, not the text it was born with.
	const [announcement, setAnnouncement] = useState("");
	useEffect(() => {
		const timer = setTimeout(() => { armedRef.current = true; }, COMPLETION_STRIP_ARM_MS);
		const announce = setTimeout(() => setAnnouncement(completionOfferTitle(offer, t)), 100);
		return () => { clearTimeout(timer); clearTimeout(announce); };
		// One announcement per offer: the strip is keyed by offer id.
	}, []);
	const liveRegion = <span role="status" className="sr-only" data-testid="task-completion-strip-announcement">{announcement}</span>;

	const liveRef = useRef(true);
	// An agent's ask checks the repo its request saw; only a successful check approves removing it.
	const expectedAttachedRepo = offer.attachedWorktree ? offer.attachedWorktree.repo : task.attachedRepo ?? null;
	const checkGit = (): Promise<GitCheck> => api.request.getUnsavedWork({ taskId: task.id, projectId: project.id, expectedAttachedRepo, ...(check === "terminal" ? { terminalOnly: true } : {}) })
		.then((status): GitCheck => {
			offer.attachedWorktree?.onChecked(expectedAttachedRepo);
			return { state: "done", warning: unsavedWorkWarning(status, t) };
		})
		.catch((): GitCheck => ({ state: "unknown" }));

	useEffect(() => {
		liveRef.current = true;
		if (!skipGit) void checkGit().then((next) => { if (liveRef.current) setGit(next); });
		return () => { liveRef.current = false; };
		// One check per offer: the strip is keyed by offer id.
	}, []);

	const answer = (value: CompletionOfferAnswer) => {
		if (!armedRef.current) return;
		if (value === false) keepTaskOpen(offer.taskId);
		else offer.answer(value);
	};

	// An offer can wait for hours while the user keeps working, so the shown
	// check may be stale. Re-check on click; new losses show and need a second click.
	const complete = async () => {
		if (!armedRef.current || git.state === "checking") return;
		if (skipGit) return offer.answer(true);
		const shown = git.state === "done" ? git.warning : null;
		setGit({ state: "checking" });
		const next = await checkGit();
		if (!liveRef.current) return;
		setGit(next);
		const fresh = next.state === "done" ? next.warning : null;
		// The bar sits where a stray click lands, so losing work there always takes a second click,
		// and so does a check that failed: its note waits in the panel.
		if ((fresh && (fresh !== shown || !lossAcknowledged)) || (next.state === "unknown" && !lossAcknowledged)) {
			setLossAcknowledged(true);
			setPinnedOpen(true);
			return;
		}
		offer.answer(true);
	};
	const isAgent = offer.kind === "agent";
	const checking = git.state === "checking";
	const title = completionOfferTitle(offer, t);
	// The strip sits on the asked-about task, so its asker opens plainly and the ask stays here.
	const fromLink = offer.requester ? requesterLink(offer.requester, offer.projectId) : null;
	const linkedTitle = renderTaskLinks(completionOfferTitle(offer, t, true), { from: fromLink });
	const note = completionOfferNote(task, project, t);
	const warning = git.state === "done" ? git.warning : null;
	const border = isAgent ? "border-accent/40" : "border-success/30";

	const mark = isAgent ? (
		// The bar keeps the badge's glyph and colour; its label moves to the tooltip.
		<span className="inline-flex shrink-0 items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-accent/15 text-accent" title={t("confirmDialog.agentBadge")}>
			<span aria-hidden className="text-sm leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\u{F06A9}"}</span>
			<span className="sr-only">{t("confirmDialog.agentBadge")}</span>
		</span>
	) : (
		// Never a ✓, which is the quick-complete action.
		<span aria-hidden className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-success/15 text-success"><MergeIcon className="h-3.5 w-3.5" /></span>
	);
	const unknownLine = git.state === "unknown" && <div className="text-xs text-warning-strong">{t("task.branchStateUnknown")}</div>;
	const warningLine = warning && <div className="text-xs text-danger whitespace-pre-line" data-testid="task-completion-strip-warning">{warning}</div>;
	const noteLine = <div className="text-xs text-fg-3" data-testid="task-completion-strip-note">{note}</div>;
	const reasonLine = offer.reason ? <ApprovalReasonNote reason={offer.reason} tone="danger" fromLink={offer.reason.from ? fromLink ?? undefined : undefined} /> : null;

	const mergeControls = offer.kind === "merge" && (
		<>
			<button
				type="button"
				onClick={() => window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, {
					detail: { section: "tasks", anchor: "suggest-completing-after-merge" },
				}))}
				aria-label={t("completionStrip.settings")}
				title={t("completionStrip.settings")}
				className="grid h-6 w-6 max-md:h-11 max-md:w-11 place-items-center rounded-lg text-fg-3 hover:text-fg hover:bg-raised-hover transition-colors"
			>
				<WorktreeSettingsIcon className="w-4 h-4" />
			</button>
			<button
				type="button"
				title={t("completionStrip.manualHint")}
				onClick={() => answer("manual")}
				className="px-3 py-1 max-md:min-h-11 text-xs whitespace-nowrap rounded-lg text-fg-2 hover:text-fg hover:bg-raised-hover transition-colors"
			>
				{t("app.branchMergedManualCompletion")}
			</button>
		</>
	);
	const answerButtons = (
		<>
			<button
				ref={keepOpenRef}
				type="button"
				title={t(isAgent ? "completionStrip.keepOpenAgentHint" : "completionStrip.keepOpenMergeHint")}
				onClick={() => answer(false)}
				className="px-3 py-1 max-md:min-h-11 text-xs whitespace-nowrap rounded-lg border border-edge text-fg-2 hover:text-fg hover:bg-raised-hover transition-colors"
			>
				{t("completionStrip.keepOpen")}
			</button>
			<button
				type="button"
				data-testid="task-completion-strip-complete"
				// Not `disabled`: that drops keyboard focus mid-check; complete() ignores clicks while checking.
				aria-disabled={checking}
				aria-describedby={panelId}
				onClick={() => void complete()}
				className={`px-3 py-1 max-md:min-h-11 text-xs whitespace-nowrap rounded-lg text-white transition-colors ${
					checking ? "bg-fg-muted/40 cursor-not-allowed" : "bg-danger-fill hover:bg-danger-fill-hover"
				}`}
			>
				{t(lossAcknowledged && (warning || git.state === "unknown") ? "completionStrip.completeAnyway" : "app.branchMergedComplete")}
			</button>
		</>
	);

	const barTitle = isAgent ? linkedTitle : t("completionStrip.mergedBarTitle");
	const alert = warning ? "text-danger" : git.state === "unknown" ? "text-warning-strong" : null;
	const panelOpen = pinnedOpen || hoverOpen;
	return (
		<div
			role="region"
			aria-label={title}
			data-testid="task-completion-strip"
			data-help-id="task.completion-strip"
			// A tap also "enters": only a mouse opens by hovering, a finger uses the chevron.
			onPointerEnter={(event) => {
				if (event.pointerType !== "mouse") return;
				cancelHoverOpen();
				hoverTimerRef.current = setTimeout(() => setHoverOpen(true), COMPLETION_BAR_HOVER_OPEN_MS);
			}}
			onPointerLeave={() => { cancelHoverOpen(); setHoverOpen(false); }}
			onAnimationEnd={endHighlight}
			className={`flex min-w-0 max-w-[min(40rem,100%)] flex-col items-end text-sm px-2 py-1 rounded-xl border glass-float shadow-lg ${border} ${highlightClass}`}
		>
			{liveRegion}
			<div id={panelId} className={`max-h-[40vh] w-full items-end gap-3 overflow-y-auto pb-1.5 max-sm:flex-col max-sm:items-stretch ${panelOpen ? "flex" : "hidden"}`} data-testid="task-completion-strip-details">
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					{/* A phone has no room for the title beside the answers. */}
					<div className="font-medium text-fg sm:hidden">{barTitle}</div>
					{noteLine}
					{reasonLine}
					{unknownLine}
					{warningLine}
				</div>
				{mergeControls && <div className="flex shrink-0 items-center gap-2">{mergeControls}</div>}
			</div>
			<div className="flex w-full items-center gap-x-3 max-sm:gap-x-1.5">
				<div className="flex min-w-0 flex-1 items-center gap-2 max-sm:gap-1">
					{mark}
					<div className="truncate font-medium text-fg max-sm:hidden" title={title}>{barTitle}</div>
					<button
						type="button"
						aria-expanded={panelOpen}
						aria-controls={panelId}
						aria-label={t("completionStrip.details")}
						title={t("completionStrip.details")}
						onClick={() => { setPinnedOpen(!pinnedOpen); if (pinnedOpen) setHoverOpen(false); }}
						data-testid="task-completion-strip-more"
						className="grid h-6 w-6 max-md:h-11 max-md:w-11 shrink-0 place-items-center rounded-lg text-fg-3 hover:text-fg hover:bg-raised-hover transition-colors"
					>
						<svg aria-hidden viewBox="0 0 12 12" className={`h-3 w-3 ${panelOpen ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"><path d="M3 7.5 6 4.5 9 7.5" /></svg>
					</button>
					{alert && (
						<span className={`shrink-0 font-semibold ${alert}`} title={warning ?? t("task.branchStateUnknown")} data-testid="task-completion-strip-alert">
							<span aria-hidden>!</span>
							{!panelOpen && <span className="sr-only">{warning ?? t("task.branchStateUnknown")}</span>}
						</span>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-2 max-sm:gap-1.5">
					{revealPaneId && (
						<button
							type="button"
							onClick={reveal}
							aria-label={t("completionStrip.showAgent")}
							title={t("completionStrip.showAgentHint")}
							data-testid="task-completion-strip-show-agent"
							className="grid h-6 w-6 max-md:h-11 max-md:w-11 place-items-center rounded-lg text-fg-3 hover:text-fg hover:bg-raised-hover transition-colors"
						>
							<svg aria-hidden viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"><path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" /><circle cx="8" cy="8" r="2" /></svg>
						</button>
					)}
					{answerButtons}
				</div>
			</div>
		</div>
	);
}
