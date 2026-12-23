import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Label, TaskPriority } from "../shared/types";
import TaskDialogSubjectCard from "./components/TaskDialogSubjectCard";
import { useTaskPriorityEditor } from "./hooks/useTaskPriorityEditor";
import { useT } from "./i18n";
import { useProjectPrivacy } from "./sensitive-projects";
import { UNSOLICITED_DIALOG_QUIET_MS, isTextField, useDialogKeyboardGuard } from "./utils/dialog-keyboard-guard";
import AgentRequestDialogScope from "./components/AgentRequestDialogScope";
import { noteWorkInput } from "./user-input-activity";
import { useFocusTrap } from "./utils/useFocusTrap";
import { matchesShortcut, shortcutById, shortcutKeysFor } from "./keymap";
import { useUnsolicitedDialogTurn, useViewerHoldsUnsolicitedDialogs } from "./unsolicited-dialog-turn";
import type { ApprovalReason } from "../shared/approval-reason";
import ApprovalReasonNote from "./components/ApprovalReasonNote";
import { renderTaskLinks, type TaskLinkSlots, type TaskSeqLinkSpec } from "./components/TaskSeqLink";

export interface ConfirmAlternativeAction {
	label: string;
	value: string;
}

export interface ConfirmOutcomeCards {
	kicker: string;
	statusLabel: string;
	statusValue: string;
	confirmDescription: string;
	cancelDescription: string;
	alternativeDescription: string;
}

export interface ConfirmOptions {
	title: string;
	message: string;
	confirmLabel: string;
	cancelLabel?: string;
	/** The title and message name something personal: streamer mode blurs both. */
	personal?: boolean;
	/** Style the confirm button as destructive (red). */
	danger?: boolean;
	/** Focus Cancel on open, so Enter or Space picks the safe answer. */
	focusCancel?: boolean;
	/**
	 * Mark the dialog as initiated by an AI agent, not by the user's own click:
	 * shows a robot badge, an accent border, and autofocuses Cancel so muscle
	 * memory cannot accidentally approve a session-destroying request. It also
	 * waits until the user stops typing and clicking (`unsolicited-dialog-turn.ts`).
	 */
	agentInitiated?: boolean;
	/**
	 * Nobody asked for it, yet it opens at once like an asked dialog, outside the agent
	 * stack: it waits only while a full-screen viewer is open (the lone "Branch merged" offer).
	 */
	waitsForViewer?: boolean;
	/**
	 * Colour the dialog's own chrome — border, agent badge, subject card — rather
	 * than only the confirm button. `danger` exists for the one dialog that must
	 * not be answered on muscle memory: an agent asking to throw a task and its
	 * worktree away. A red button inside otherwise-accent chrome reads as the
	 * ordinary agent prompt, which is exactly the misread to prevent.
	 */
	tone?: "accent" | "danger";
	/**
	 * Optional highlighted subject card rendered between the title and the
	 * message — an accent-tinted panel with a prominent title (e.g. the task
	 * name) and an optional secondary line (e.g. the task overview). Use it
	 * when the dialog is *about* a specific object the user must recognize.
	 *
	 * The optional metadata (`seqLabel`, `projectName`, `priority`, `labels`)
	 * renders a compact identity row above the title so a session-destroying
	 * prompt makes clear which project/task it targets — critical when the
	 * dialog fires while the user is looking at a different project's board.
	 */
	info?: {
		title: string;
		body?: string;
		/** Per-project task id, variant suffix included (e.g. `"1159"`, `"1159-1"`). */
		seqLabel?: string;
		/** Owning project's display name. */
		projectName?: string;
		/** Owning project's id: a sensitive board blurs the card in streamer mode. */
		projectId?: string;
		/** The subject task: its `#seq` opens exactly it, and with `projectId` the priority badge becomes a picker. */
		taskId?: string;
		/** Task importance band, shown as a `P{n}` badge. */
		priority?: TaskPriority;
		/** Resolved task labels; shown as read-only chips below the body. */
		labels?: Label[];
		/**
		 * Makes the card's title open the subject task. It runs before the dialog closes
		 * as "Not now", so a caller that must not answer aborts `signal` here first.
		 */
		onClick?: () => void;
		/** Tooltip on that title: what opening the task does to the question. */
		openHint?: string;
	};
	/** Why the agent asks (`--reason`), shown under the subject card as plain text. */
	reason?: ApprovalReason;
	/** Task links for the `taskLinkSlot` placeholders in `title` and `message`. */
	taskLinks?: TaskLinkSlots;
	/** Where the reason's "from task #N" points, when another task gave it. */
	reasonFrom?: TaskSeqLinkSpec;
	/**
	 * Close the dialog externally, without a user choice — e.g. the underlying
	 * task was resolved on another window or on the remote browser. When the
	 * signal aborts, the dialog closes and the promise resolves `false`; callers
	 * that must tell this apart from a real decline should check `signal.aborted`
	 * after awaiting and skip their own resolution side effects.
	 */
	signal?: AbortSignal;
	/**
	 * A second message block that arrives *after* the dialog is on screen, so a
	 * slow check never delays the dialog itself. Until the promise settles the
	 * muted `pending` line is shown; resolving with a string replaces it, with
	 * `null` removes it. `gateConfirm` keeps the confirm button unavailable in
	 * the meantime — for checks whose whole point is to stop the action (git
	 * data-loss warnings), capped by `gateTimeoutMs` so a hung check cannot
	 * lock the dialog.
	 */
	deferred?: {
		pending: string;
		promise: Promise<string | null>;
		gateConfirm?: boolean;
		gateTimeoutMs?: number;
		/** Shown instead of `pending` when the gate timed out or the check failed. */
		unknown?: string;
	};
	/** Optional neutral action that resolves with a string value. */
	alternativeAction?: ConfirmAlternativeAction;
	/** Render the three actions as consequence-explaining cards. */
	outcomeCards?: ConfirmOutcomeCards;
	/**
	 * Defaults to true, except for `agentInitiated` dialogs where it defaults to
	 * false: an agent's CLI is blocked on the answer, so a stray click on empty
	 * space would decline a request the user never read. Disable it explicitly
	 * whenever closing without a choice would be ambiguous.
	 */
	dismissOnBackdrop?: boolean;
	/**
	 * Enter confirms even with no button focused, and the buttons show the keys.
	 * Opt-in — Enter confirming a destructive dialog is only right where the dialog
	 * is the user's own quick ask. Letters never answer: typing must not confirm.
	 */
	keyboardChoice?: boolean;
	/**
	 * The control the user just clicked. The dialog becomes a compact popover
	 * beside it with no dimmed backdrop, so the rest of the app stays visible.
	 * Ignored when the element is no longer on screen.
	 */
	anchor?: HTMLElement | null;
	/**
	 * Runs when the dialog reaches the screen, not when it joins the queue; the
	 * function it returns runs when the dialog leaves the screen.
	 */
	onShown?: () => (() => void) | void;
	/** Runs when the user presses the cancel button with a pointer; never on Enter or Space, Esc, a backdrop click or an abort. */
	onCancelClick?: () => void;
}

interface PendingConfirm extends ConfirmOptions {
	id: number;
	resolve: (value: boolean | string) => void;
}

let listener: ((req: PendingConfirm) => void) | null = null;
let counter = 0;

function isUnsolicited(options: ConfirmOptions): boolean {
	return options.agentInitiated === true;
}

/**
 * Imperative, promise-based confirmation dialog — the in-app replacement for
 * the old native `showConfirm` RPC (`Utils.showMessageBox`) and `window.confirm`.
 *
 * Works identically in the Electrobun desktop shell and in headless remote
 * (browser) mode because it renders as plain React. Callable from anywhere —
 * components, hooks, and plain util modules — since it is module-level.
 *
 * Requires `<ConfirmHost />` to be mounted once (in `App.tsx`). If it is not
 * mounted, the promise resolves `false` (fail-closed) instead of blocking.
 *
 * Overlapping calls queue instead of replacing each other — see {@link ConfirmHost}.
 */
export function confirm(options: ConfirmOptions & { alternativeAction: ConfirmAlternativeAction }): Promise<boolean | string>;
export function confirm(options: ConfirmOptions): Promise<boolean>;
export function confirm(options: ConfirmOptions): Promise<boolean | string> {
	return new Promise((resolve) => {
		if (!listener) {
			resolve(false);
			return;
		}
		listener({ ...options, id: ++counter, resolve });
	});
}

/**
 * Resolves once `<ConfirmHost />` can actually draw a dialog, or `false` if it
 * has not mounted within `timeoutMs`.
 *
 * `confirm()` is fail-closed: with no host it resolves `false` immediately and
 * draws nothing. For a user-triggered confirm that is right — the host is long
 * mounted by then. For anything fired during startup it is not: a caller that
 * treats `false` as "the user said no" would answer on the user's behalf for a
 * dialog nobody ever saw. Such callers wait for this first.
 */
export function whenConfirmHostMounted(timeoutMs = 10_000): Promise<boolean> {
	if (listener) return Promise.resolve(true);
	return new Promise((resolve) => {
		const started = Date.now();
		const poll = setInterval(() => {
			if (listener) {
				clearInterval(poll);
				resolve(true);
			} else if (Date.now() - started >= timeoutMs) {
				clearInterval(poll);
				resolve(false);
			}
		}, 50);
	});
}

/**
 * Draws one dialog at a time and makes the rest wait their turn. A single slot
 * would let a second `confirm()` overwrite the first, whose promise then never
 * resolves — see `decisions/2026/09/08/queue-overlapping-confirm-dialogs.md`.
 *
 * A dialog nobody asked for waits for its turn among every unsolicited dialog of
 * the page and for the user to go quiet; meanwhile one the user asked for goes
 * ahead of it. Busy means a dialog is on screen, not that one is waiting.
 *
 * Every agent request waiting at once shares one dialog with a pager: answering
 * one shows the next in place, without waiting out another quiet window. Opening
 * a request's task hides the rest until the user is quiet again. See
 * `decisions/2026/12/16/stack-agent-requests-in-one-dialog.md`.
 */
export function ConfirmHost({ onBusyChange }: { onBusyChange?: (busy: boolean) => void } = {}) {
	const [queue, setQueue] = useState<PendingConfirm[]>([]);
	const unsolicited = queue.filter(isUnsolicited);
	const viewerHolds = useViewerHoldsUnsolicitedDialogs();
	// The asked dialog last on screen: a viewer opening later never takes it away.
	const askedOnScreen = useRef<number | null>(null);
	const firstAsked = queue.find((entry) => !isUnsolicited(entry) && (!entry.waitsForViewer || !viewerHolds || entry.id === askedOnScreen.current));
	// One held for the viewer still keeps the agent stack behind it, as it would on screen.
	const askedWaiting = queue.some((entry) => !isUnsolicited(entry));
	// Each stack takes a turn key of its own, so a later stack never inherits an earlier
	// one's grant. `round` moves when the user leaves for a task: the turn is re-earned.
	const [stack, setStack] = useState<{ start: number; round: number; width: number } | null>(null);
	if (unsolicited.length === 0 && stack !== null) setStack(null);
	if (unsolicited.length > 0 && stack === null) setStack({ start: unsolicited[0]!.id, round: 0, width: 0 });
	const turnKey = stack && unsolicited.length > 0 ? `confirm:stack:${stack.start}:${stack.round}` : null;
	const unsolicitedTurn = useUnsolicitedDialogTurn(turnKey, !askedWaiting, true);
	// The request on screen, pinned by id so one resolved elsewhere never swaps it. `index`
	// is where it last stood: once it is gone, the request that took its place is pinned.
	const [view, setView] = useState<{ id: number; index: number } | null>(null);
	let index = view ? unsolicited.findIndex((entry) => entry.id === view.id) : 0;
	if (index < 0) index = Math.min(view!.index, unsolicited.length - 1);
	const viewed = index >= 0 ? unsolicited[index] : undefined;
	if (!viewed && view !== null) setView(null);
	if (viewed && (view?.id !== viewed.id || view.index !== index)) setView({ id: viewed.id, index });
	// The panel widens only for the request it shows, so only when that request changes (the
	// double-press guard is running then), and never narrows: a shrink would slide buttons under the pointer.
	if (stack !== null && viewed && panelWidthRank(viewed) > stack.width) setStack({ ...stack, width: panelWidthRank(viewed) });
	const pending = viewed && unsolicitedTurn ? viewed : firstAsked;
	const inStack = pending !== undefined && pending === viewed;
	useEffect(() => { onBusyChange?.(pending !== undefined); }, [pending, onBusyChange]);
	useEffect(() => { askedOnScreen.current = pending && !inStack ? pending.id : null; }, [pending, inStack]);

	useEffect(() => {
		listener = (req) => setQueue((current) => [...current, req]);
		return () => {
			listener = null;
		};
	}, []);

	// A waiting entry whose caller aborted (the task was resolved on another
	// window) has nothing left to ask. Resolve it where it stands rather than
	// promoting a dialog nobody can act on. The one on screen needs none of
	// this — the mounted dialog watches its own signal.
	useEffect(() => {
		const waiting = queue.filter((entry) => entry !== pending && entry.signal);
		const detach = waiting.map((entry) => {
			const signal = entry.signal!;
			const drop = () => {
				entry.resolve(false);
				setQueue((current) => current.filter((other) => other !== entry));
			};
			if (signal.aborted) {
				drop();
				return () => {};
			}
			signal.addEventListener("abort", drop);
			return () => signal.removeEventListener("abort", drop);
		});
		return () => {
			for (const off of detach) off();
		};
	}, [queue, pending]);

	if (!pending) return null;

	const close = (result: boolean | string) => {
		pending.resolve(result);
		setQueue((current) => current.filter((entry) => entry !== pending));
	};

	const pager: ConfirmPager | undefined = inStack && unsolicited.length > 1
		? {
			index,
			total: unsolicited.length,
			show: (next) => {
				const target = unsolicited[next];
				if (target) setView({ id: target.id, index: next });
			},
		}
		: undefined;
	// One width for the whole stack, so the buttons never move under the pointer between requests.
	const stackWidth = inStack && stack ? PANEL_WIDTHS[stack.width] : undefined;

	// The dialog is keyed so it genuinely mounts/unmounts per confirm — that's what
	// lets useFocusTrap capture the right trigger element and restore focus when the
	// dialog closes. A stack of agent requests is one dialog for as long as it lasts.
	return (
		<AgentRequestDialogScope active={isUnsolicited(pending)}>
			<ConfirmDialog
				key={inStack && stack ? `stack:${stack.start}:${stack.round}` : pending.id}
				pending={pending}
				close={close}
				pager={pager}
				width={stackWidth}
				onSubjectOpened={inStack ? () => {
					noteWorkInput();
					setStack((current) => current && { ...current, round: current.round + 1 });
				} : undefined}
			/>
		</AgentRequestDialogScope>
	);
}

/** Panel widths by the actions a request shows: plain, an alternative action, outcome cards. */
const PANEL_WIDTHS = ["w-[26.25rem]", "w-[30rem]", "w-[34rem]"] as const;

function panelWidthRank(entry: ConfirmOptions): number {
	return entry.outcomeCards ? 2 : entry.alternativeAction ? 1 : 0;
}

/** Position in a stack of agent requests, and the way to show another one. */
interface ConfirmPager {
	index: number;
	total: number;
	show: (index: number) => void;
}

/**
 * How long a request that replaced an answered one ignores clicks: the second
 * click of a double-click must not answer a request the user has not read.
 */
export const STACK_ADVANCE_CLICK_GUARD_MS = 400;

type DeferredState = { text: string | null; muted: boolean; settled: boolean };

/**
 * Resolves a {@link ConfirmOptions.deferred} block while the dialog is already
 * visible. Falls back to `unknown` text (and ungates the confirm button) when
 * the check rejects or outruns `gateTimeoutMs`.
 */
function useDeferredBlock(deferred: ConfirmOptions["deferred"]): DeferredState {
	const [state, setState] = useState<DeferredState>(() =>
		deferred ? { text: deferred.pending, muted: true, settled: false } : { text: null, muted: false, settled: true },
	);

	useEffect(() => {
		if (!deferred) return;
		let done = false;
		const settle = (next: DeferredState) => {
			if (done) return;
			done = true;
			setState(next);
		};
		const timer = deferred.gateConfirm
			? setTimeout(
				() => settle({ text: deferred.unknown ?? null, muted: true, settled: true }),
				deferred.gateTimeoutMs ?? 4000,
			)
			: null;
		deferred.promise.then(
			(text) => settle({ text, muted: false, settled: true }),
			() => settle({ text: deferred.unknown ?? null, muted: true, settled: true }),
		);
		return () => {
			done = true;
			if (timer) clearTimeout(timer);
		};
	}, [deferred]);

	return state;
}

interface ConfirmDialogProps {
	pending: PendingConfirm;
	close: (result: boolean | string) => void;
	pager?: ConfirmPager;
	/** Panel width class held for a whole stack. */
	width?: string;
	/** The user opened the request's task from the subject card. */
	onSubjectOpened?: () => void;
}

/**
 * The dialog's frame: backdrop, panel, focus trap, keyboard guard, placement and
 * the agent badge with its pager. It outlives the requests it shows, so a stack
 * of agent requests never closes between two of them; {@link ConfirmBody} is the
 * part that belongs to one request.
 */
function ConfirmDialog({ pending, close, pager, width, onSubjectOpened }: ConfirmDialogProps) {
	const t = useT();
	const trapRef = useFocusTrap<HTMLDivElement>();
	// When the request on screen took another's place in this frame; null for the first one.
	const [swap, setSwap] = useState<{ id: number; at: number | null }>({ id: pending.id, at: null });
	if (swap.id !== pending.id) setSwap({ id: pending.id, at: Date.now() });
	const swappedAt = swap.id === pending.id ? swap.at : Date.now();
	// Every answer — click, Enter, Escape — waits out the tail of a double press on a swapped-in request.
	const canAnswer = () => swappedAt === null || Date.now() - swappedAt >= STACK_ADVANCE_CLICK_GUARD_MS;
	const answer = (result: boolean | string) => {
		if (canAnswer()) close(result);
	};
	const dangerTone = pending.tone === "danger";
	// An agent request holds a blocked CLI, so an outside click is far more likely
	// to be a misclick than an answer — opt those out of backdrop dismissal.
	const dismissOnBackdrop = pending.dismissOnBackdrop ?? !pending.agentInitiated;
	const [anchorRect] = useState(() => (pending.anchor?.isConnected ? pending.anchor.getBoundingClientRect() : null));
	const anchored = anchorRect !== null;
	const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null);

	// Re-placed whenever the panel resizes: the deferred check lands after the
	// first layout and can grow it onto the anchor or past the viewport edge.
	useLayoutEffect(() => {
		const panel = trapRef.current;
		if (!anchorRect || !panel) return;
		const place = () => setPopoverPos(placeBesideAnchor(anchorRect, panel.getBoundingClientRect()));
		place();
		const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
		observer?.observe(panel);
		window.addEventListener("resize", place);
		return () => {
			observer?.disconnect();
			window.removeEventListener("resize", place);
		};
	}, [anchorRect, trapRef]);

	// The popover mounts hidden until it is placed, and a hidden button cannot take
	// `autoFocus`; focus Cancel once it is visible.
	const placed = popoverPos !== null;
	useEffect(() => {
		const panel = trapRef.current;
		const active = document.activeElement;
		if (!placed || !panel || (active !== panel && panel.contains(active))) return;
		panel.querySelector<HTMLElement>("[data-confirm-cancel]")?.focus();
	}, [placed, trapRef]);

	// The clicked control is disabled while its ask is open, so the focus trap
	// saw no trigger to restore to. Hand focus back once the control is usable again.
	useEffect(() => {
		const anchor = anchored ? pending.anchor : null;
		return () => {
			if (anchor) returnFocusWhenEnabled(anchor);
		};
	}, [anchored, pending.anchor]);

	// Repeats, keys held from before the dialog opened, IME and the quiet window
	// for agent requests are all handled here, ahead of every handler below.
	useDialogKeyboardGuard(trapRef, {
		quietMs: isUnsolicited(pending) ? UNSOLICITED_DIALOG_QUIET_MS : 0,
		onEscape: () => answer(false),
		// ← / → page a stack from the guard's own capture listener, so a viewer behind
		// the dialog (media, artifact) never gets them, and an unarmed dialog never moves.
		onKey: pager ? (e) => {
			if (isTextField(e.target)) return false;
			// The dialog itself reads as "typing" to the matcher; text fields returned above.
			const ctx = { typing: false };
			const step = matchesShortcut(e, "agent-request-previous", ctx) ? -1 : matchesShortcut(e, "agent-request-next", ctx) ? 1 : 0;
			if (step === 0) return false;
			const next = pager.index + step;
			if (!e.repeat && next >= 0 && next < pager.total) pager.show(next);
			return true;
		} : undefined,
	});

	return (
		// Above the artifact popup (z-70) and the help overlay (z-80): a confirmation
		// raised from either must not open hidden behind the surface that asked for it.
		<div
			className={`fixed inset-0 z-[90] ${anchored ? "" : "flex items-center justify-center bg-black/50 glass-scrim"}`}
			onMouseDown={(e) => {
				if (e.target !== e.currentTarget) return;
				if (dismissOnBackdrop) close(false);
				// Swallow the press instead, so a dialog that stays open keeps focus on
				// its buttons rather than dropping it on `body`.
				else e.preventDefault();
			}}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="confirm-dialog-title"
				tabIndex={-1}
				data-tour-anchor="confirm.dialog"
				data-confirm-panel
				data-anchored={anchored || undefined}
				style={anchored ? { top: popoverPos?.top ?? 0, left: popoverPos?.left ?? 0, visibility: popoverPos ? undefined : "hidden" } : undefined}
				className={`border shadow-2xl max-w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)] overflow-y-auto outline-none ${
					anchored
						? "glass-float fixed w-[24rem] rounded-xl p-4 space-y-3"
						: `glass-dialog rounded-2xl p-6 space-y-4 ${width ?? PANEL_WIDTHS[panelWidthRank(pending)]}`
				} ${
					dangerTone
						? "border-danger ring-2 ring-danger/30"
						: pending.agentInitiated ? "border-accent/40" : "border-edge"
				}`}
			>
				{pending.agentInitiated && (
					<div className="flex items-center justify-between gap-3">
						<div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium ${
							dangerTone ? "bg-danger/15 text-danger" : "bg-accent/15 text-accent"
						}`}>
							<span
								className="text-sm leading-none"
								style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
							>
								{"\u{F06A9}"}
							</span>
							{t("confirmDialog.agentBadge")}
						</div>
						{pager && <StackPager pager={pager} />}
					</div>
				)}
				<ConfirmBody
					key={pending.id}
					pending={pending}
					close={close}
					answer={answer}
					canAnswer={canAnswer}
					anchored={anchored}
					onSubjectOpened={onSubjectOpened}
				/>
			</div>
		</div>
	);
}

/** "2 of 5" between the previous / next buttons of a stack of agent requests. */
function StackPager({ pager }: { pager: ConfirmPager }) {
	const t = useT();
	const { index, total, show } = pager;
	const arrow = "grid h-7 w-7 place-items-center rounded-md text-fg-3 transition-[color,background-color,transform] hover:bg-overlay-hover hover:text-fg active:scale-[0.96] disabled:pointer-events-none disabled:opacity-40";
	return (
		<div role="group" aria-label={t("confirmDialog.stackLabel")} className="flex items-center gap-1 text-xs text-fg-3" data-testid="confirm-stack-pager">
			<button type="button" className={arrow} disabled={index === 0} onClick={() => show(index - 1)} aria-label={t("confirmDialog.stackPrevious")} title={keyedTitle(t("confirmDialog.stackPrevious"), "agent-request-previous")}>
				<span aria-hidden className="text-lg leading-none">‹</span>
			</button>
			<span aria-live="polite" className="min-w-[3.5rem] text-center tabular-nums">
				{t("confirmDialog.stackPosition", { index: String(index + 1), total: String(total) })}
			</span>
			<button type="button" className={arrow} disabled={index === total - 1} onClick={() => show(index + 1)} aria-label={t("confirmDialog.stackNext")} title={keyedTitle(t("confirmDialog.stackNext"), "agent-request-next")}>
				<span aria-hidden className="text-lg leading-none">›</span>
			</button>
		</div>
	);
}

/** A pager button's tooltip, with the key the user's keymap resolves for it. */
function keyedTitle(label: string, shortcutId: string): string {
	const spec = shortcutById(shortcutId);
	const keys = spec ? shortcutKeysFor(spec) : "";
	return keys ? `${label} (${keys})` : label;
}

/** One request's content and answers; remounted per request so its check and focus start fresh. */
function ConfirmBody({ pending, close, answer, canAnswer, anchored, onSubjectOpened }: {
	pending: PendingConfirm;
	/** Closes without the double-press guard: for the caller's abort, which is no press. */
	close: (result: boolean | string) => void;
	/** The user's answer, dropped while the frame's double-press guard holds. */
	answer: (result: boolean | string) => void;
	canAnswer: () => boolean;
	anchored: boolean;
	onSubjectOpened?: () => void;
}) {
	const t = useT();
	const mask = useProjectPrivacy().maskClass(pending.info?.projectId);
	const textMask = pending.personal ? "streamer-private " : "";
	const subjectTask = pending.info?.taskId && pending.info.projectId ? { taskId: pending.info.taskId, projectId: pending.info.projectId } : undefined;
	// Re-prioritising the subject is a side edit, never an answer: the dialog stays open.
	const [subjectPriority, changeSubjectPriority] = useTaskPriorityEditor(subjectTask, pending.info?.priority);

	const { onShown } = pending;
	useEffect(() => onShown?.(), [onShown]);
	// Only a press that started on Cancel picks it; Enter or Space on the autofocused button just answers.
	const cancelPressed = useRef(false);
	const clearPress = () => { cancelPressed.current = false; };
	const cancelPress = { onPointerDown: () => { cancelPressed.current = true; }, onPointerLeave: clearPress, onPointerCancel: clearPress, onBlur: clearPress, onKeyDown: clearPress };
	const cancelByButton = () => {
		const pressed = cancelPressed.current;
		cancelPressed.current = false;
		if (!canAnswer()) return;
		if (pressed) pending.onCancelClick?.();
		answer(false);
	};

	const confirmLabel = pending.confirmLabel;
	const cancelLabel = pending.cancelLabel ?? t("confirmDialog.cancel");
	const deferredState = useDeferredBlock(pending.deferred);
	const gateActive = Boolean(pending.deferred?.gateConfirm) && !deferredState.settled;
	const dangerTone = pending.tone === "danger";
	// A link that parks the ask counts as an answer to the stack: same double-press guard as the subject title.
	const guardLink = (spec: TaskSeqLinkSpec | null | undefined) => {
		const open = spec?.onOpen;
		if (!spec || !open) return spec;
		return { ...spec, onOpen: () => {
			if (!canAnswer()) return;
			try {
				open();
			} finally {
				onSubjectOpened?.();
			}
		} };
	};
	const taskLinks = pending.taskLinks && Object.fromEntries(Object.entries(pending.taskLinks).map(([name, spec]) => [name, guardLink(spec)]));
	const reasonFrom = guardLink(pending.reasonFrom) ?? undefined;

	useEffect(() => {
		if (!pending.keyboardChoice) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || gateActive) return;
			// Enter on a focused button is that button's. Someone who tabbed to Cancel
			// and pressed it must get Cancel, not the destructive default.
			if (document.activeElement?.closest('button, [role="button"]')) return;
			e.preventDefault();
			e.stopPropagation();
			answer(true);
		};
		window.addEventListener("keydown", onKey, { capture: true });
		return () => window.removeEventListener("keydown", onKey, { capture: true });
	}, [pending.keyboardChoice, gateActive, answer]);

	// Auto-close when the caller's signal aborts (task resolved elsewhere).
	useEffect(() => {
		const signal = pending.signal;
		if (!signal) return;
		if (signal.aborted) {
			close(false);
			return;
		}
		const onAbort = () => close(false);
		signal.addEventListener("abort", onAbort);
		return () => signal.removeEventListener("abort", onAbort);
	}, [pending.signal, close]);

	return (
		<>
			{pending.outcomeCards && (
				<div className="inline-flex items-center gap-2 text-success text-xs font-semibold uppercase tracking-[0.08em]">
					<span className="grid h-5 w-5 place-items-center rounded-full bg-success/15 text-sm leading-none" aria-hidden>
						✓
					</span>
					{pending.outcomeCards.kicker}
				</div>
			)}
			<h2 id="confirm-dialog-title" className={`${textMask}font-semibold ${dangerTone ? "text-danger" : "text-fg"} ${pending.outcomeCards ? "text-xl tracking-[-0.015em]" : anchored ? "text-sm" : "text-lg"}`}>
				{renderTaskLinks(pending.title, taskLinks)}
			</h2>
			{pending.outcomeCards && (
				<p className={`${textMask}text-fg-2 text-sm leading-relaxed whitespace-pre-line`}>{renderTaskLinks(pending.message, taskLinks)}</p>
			)}
			{pending.info && (
				<TaskDialogSubjectCard
					title={pending.info.title}
					body={pending.info.body}
					seqLabel={pending.info.seqLabel}
					projectName={pending.info.projectName}
					projectId={pending.info.projectId}
					taskId={pending.info.taskId}
					priority={subjectPriority}
					onPriorityChange={changeSubjectPriority}
					labels={pending.info.labels}
					tone={dangerTone ? "danger" : pending.outcomeCards ? "neutral" : "accent"}
					{...(pending.info.onClick ? {
						onTitleClick: () => {
							if (!canAnswer()) return;
							try {
								pending.info?.onClick?.();
							} finally {
								close(false);
								onSubjectOpened?.();
							}
						},
						titleHint: pending.info.openHint,
					} : {})}
				/>
			)}
			{pending.reason && <ApprovalReasonNote reason={pending.reason} tone={dangerTone ? "danger" : "accent"} projectId={pending.info?.projectId} fromLink={reasonFrom} />}
			{pending.outcomeCards && (
				<div className="flex min-w-0 items-center gap-2 rounded-lg border border-success/25 bg-success/10 px-3 py-2 text-xs">
					<span className="text-success" aria-hidden>✓</span>
					<span className="font-medium text-fg-2">{pending.outcomeCards.statusLabel}</span>
					<span className={`min-w-0 truncate font-mono text-fg-3 ${mask}`}>{pending.outcomeCards.statusValue}</span>
				</div>
			)}
			{!pending.outcomeCards && <p className={`${textMask}text-fg-2 leading-relaxed whitespace-pre-line ${anchored ? "text-xs" : "text-sm"}`}>{renderTaskLinks(pending.message, taskLinks)}</p>}
			{deferredState.text !== null && (
				<p
					data-testid="confirm-deferred"
					className={`flex items-start gap-2 leading-relaxed whitespace-pre-line ${anchored ? "text-xs" : "text-sm"} ${
						deferredState.muted ? "text-fg-3" : "text-warning-strong"
					}`}
				>
					{!deferredState.settled && (
						<span className="mt-0.5 h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-fg-3/30 border-t-fg-3" aria-hidden />
					)}
					{deferredState.text}
				</p>
			)}
			{pending.outcomeCards && pending.alternativeAction ? (
				<div className="grid gap-2 pt-1">
					<OutcomeAction
						id={`confirm-${pending.id}-complete`}
						icon="✓"
						label={confirmLabel}
						description={pending.outcomeCards.confirmDescription}
						primary
						onClick={() => answer(true)}
					/>
					<OutcomeAction
						id={`confirm-${pending.id}-later`}
						icon="↻"
						label={cancelLabel}
						description={pending.outcomeCards.cancelDescription}
						{...cancelPress}
						onClick={cancelByButton}
					/>
					<OutcomeAction
						id={`confirm-${pending.id}-manual`}
						icon="◎"
						label={pending.alternativeAction.label}
						description={pending.outcomeCards.alternativeDescription}
						onClick={() => answer(pending.alternativeAction!.value)}
					/>
				</div>
			) : (
				<div className="flex flex-wrap justify-end gap-2 pt-1">
					<button
						type="button"
						autoFocus={pending.agentInitiated || pending.focusCancel || anchored}
						data-confirm-cancel
						{...cancelPress}
						onClick={cancelByButton}
						className={`${anchored ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm"} whitespace-nowrap rounded-lg text-fg-2 hover:text-fg hover:bg-overlay-hover transition-colors`}
					>
						{cancelLabel}
						{pending.keyboardChoice && <KeyHint keys="Esc" />}
					</button>
					{pending.alternativeAction && (
						<button
							type="button"
							onClick={() => answer(pending.alternativeAction!.value)}
							className={`${anchored ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm"} whitespace-nowrap rounded-lg border border-edge text-fg-2 hover:text-fg hover:bg-overlay-hover transition-colors`}
						>
							{pending.alternativeAction.label}
						</button>
					)}
					<button
						type="button"
						data-testid="confirm-accept"
						disabled={gateActive}
						onClick={() => answer(true)}
						className={`${anchored ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm"} whitespace-nowrap rounded-lg text-white transition-colors ${
							gateActive
								? "bg-fg-muted/40 cursor-not-allowed"
								: pending.danger
									? "bg-danger-fill hover:bg-danger-fill-hover"
									: "bg-accent-fill hover:bg-accent-fill-hover"
						}`}
					>
						{confirmLabel}
						{pending.keyboardChoice && <KeyHint keys="↵" />}
					</button>
				</div>
			)}
		</>
	);
}

/** Focuses `el` within a few frames once it is enabled, unless focus already went elsewhere. */
function returnFocusWhenEnabled(el: HTMLElement, framesLeft = 10) {
	const active = document.activeElement;
	const idle = !active || active === document.body || !active.isConnected;
	if (!el.isConnected || !idle || framesLeft === 0) return;
	if (!(el as HTMLButtonElement).disabled) {
		el.focus();
		return;
	}
	requestAnimationFrame(() => returnFocusWhenEnabled(el, framesLeft - 1));
}

/**
 * Below the anchor, else above it, else to its side; starting at its left edge
 * and kept on screen. Only a screen too narrow for any side lets it overlap the anchor.
 */
export function placeBesideAnchor(anchor: DOMRect, panel: DOMRect, pad = 8, gap = 6): { top: number; left: number } {
	const vw = window.innerWidth;
	const vh = window.innerHeight;
	const clamp = (v: number, max: number) => Math.max(pad, Math.min(v, max - pad));
	const left = clamp(anchor.left, vw - panel.width);
	if (anchor.bottom + gap + panel.height <= vh - pad) return { top: anchor.bottom + gap, left };
	if (anchor.top - gap - panel.height >= pad) return { top: anchor.top - gap - panel.height, left };
	const right = anchor.right + gap + panel.width <= vw - pad;
	return {
		top: clamp(anchor.top + anchor.height / 2 - panel.height / 2, vh - panel.height),
		left: right ? anchor.right + gap : clamp(anchor.left - gap - panel.width, vw - panel.width),
	};
}

/** The key that answers a `keyboardChoice` dialog, inside its button. */
function KeyHint({ keys }: { keys: string }) {
	return (
		<kbd className="ml-2 px-1.5 py-0.5 rounded border border-[color-mix(in_srgb,currentColor_30%,transparent)] text-xs font-sans opacity-80" aria-hidden>
			{keys}
		</kbd>
	);
}

function OutcomeAction({
	id,
	icon,
	label,
	description,
	primary = false,
	onClick,
	onPointerDown,
	onPointerLeave,
	onPointerCancel,
	onBlur,
	onKeyDown,
}: {
	id: string;
	icon: string;
	label: string;
	description: string;
	primary?: boolean;
	onClick: () => void;
	onPointerDown?: () => void;
	onPointerLeave?: () => void;
	onPointerCancel?: () => void;
	onBlur?: () => void;
	onKeyDown?: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			onPointerDown={onPointerDown}
			onPointerLeave={onPointerLeave}
			onPointerCancel={onPointerCancel}
			onBlur={onBlur}
			onKeyDown={onKeyDown}
			aria-labelledby={`${id}-label`}
			aria-describedby={`${id}-description`}
			className={`group flex w-full items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors ${
				primary
					? "border-accent/60 bg-accent/10 hover:border-accent hover:bg-accent/15"
					: "border-edge bg-elevated/55 hover:border-edge-active hover:bg-elevated-hover"
			}`}
		>
			<span
				className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg text-sm font-semibold transition-colors ${
					primary ? "bg-accent-fill text-white" : "bg-raised text-fg-2 group-hover:text-fg"
				}`}
				aria-hidden
			>
				{icon}
			</span>
			<span className="min-w-0 flex-1">
				<span id={`${id}-label`} className="block text-sm font-semibold text-fg">{label}</span>
				<span id={`${id}-description`} className="mt-0.5 block text-xs leading-relaxed text-fg-3">{description}</span>
			</span>
			<span className="text-lg leading-none text-fg-muted transition-transform group-hover:translate-x-0.5 group-hover:text-fg-2" aria-hidden>›</span>
		</button>
	);
}
