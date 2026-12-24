import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Tooltip from "./components/Tooltip";
import { useNarrowViewport } from "./hooks/useNarrowViewport";
import { useT } from "./i18n";
import type { TranslationKey } from "./i18n";
import { isPopupOpen, watchPopups } from "./popup-presence";
import { clearanceListeners, clearanceNodes } from "./toast-clearance";
import { useToastPlacement } from "./toast-placement";
import { Z_LAYER } from "./z-layers";

/**
 * `agent` is not a severity — it marks traffic between two agents with no human
 * in the loop (`dev3 message` from another task). It owns the only hue no state
 * token uses, so the user can tell "a colleague agent wrote to my task" from a
 * status, a warning, or a failure at a glance. `profile` says an agent changed what
 * dev3 knows about the user: also an identity with a hue of its own, never a severity.
 */
export type ToastVariant = "error" | "success" | "info" | "warning" | "agent" | "profile";

/**
 * Where a toast that belongs to no task came from. Resolved to a localized label
 * (`toast.source.<id>`) by the host, so a call site names its origin with one token
 * instead of composing a string.
 */
export type ToastSource = "settings" | "update" | "dashboard" | "terminal" | "menu";

/** Origin of a toast — the host turns whichever field is set into the source line. */
export interface ToastOrigin {
	/** Task identity. Also the durable fallback when capacity eviction drops the toast. */
	taskId?: string;
	/** Project identity, for a toast that belongs to a project but to no single task. */
	projectId?: string;
	/** App area, for a toast that belongs to neither. */
	source?: ToastSource;
	/** Appended after the resolved origin, e.g. an automation's name. */
	contextDetail?: string;
}

/**
 * A task named inside the source line that is its own way there. `lead` (the `#seq`)
 * never truncates; `label` takes the ellipsis; `suffix` (a project name) stays whole.
 */
export interface ToastLink {
	lead: string;
	label?: string;
	suffix?: string;
	/** Says where the link goes, not just what it shows. */
	ariaLabel: string;
	onClick: () => void;
}

/** A labelled destination under the message, alongside the card's own click. */
export interface ToastAction {
	label: string;
	/** Leads the label; lets a compact label (`#21`) still read as what it is. */
	icon?: ReactNode;
	/** Full name for screen readers and the tooltip — must contain `label`. */
	ariaLabel?: string;
	/** The one action whose label may truncate so the row never wraps. */
	shrink?: boolean;
	onClick: () => void;
	/** The one action that carries the variant's tint; the rest stay neutral. */
	emphasis?: boolean;
}

/** Source line built from links and plain separators, e.g. a link, " → ", a link. */
export type ToastContextPart = string | ToastLink;

/** One sender → recipient pair inside an agent-message burst, and how many of its messages were covered. */
export interface ToastBurstPair {
	label: string;
	count: number;
}

interface ToastDestinations {
	/** Replaces the plain source line with links; `context` stays the spoken summary. */
	contextParts?: ToastContextPart[];
	actions?: ToastAction[];
	/** Prefix for the card's accessible name, naming where the card click goes. */
	clickLabel?: string;
	/** Drawn instead of the source line and message, which stay the card's spoken name. Holds no controls. */
	content?: ReactNode;
	/** Agent toasts only: the pair this message belongs to in a burst's breakdown, e.g. `#5-1 → #23`. */
	burstKey?: string;
	/** A personal part of the message (an account label): streamer mode blurs it in place. */
	privateText?: string;
}

export interface ToastEntry extends ToastOrigin, ToastDestinations {
	id: number;
	message: string;
	variant: ToastVariant;
	durationMs: number;
	/** Optional click handler — makes the whole toast a button (e.g. navigate to a task). */
	onClick?: () => void;
	/** Pre-composed source line. Wins over anything the host would resolve. */
	context?: string;
	/** Agent messages this one covered while still queued (see {@link queuePending}). */
	earlier?: ToastBurstPair[];
	quietWhileTaskInView?: boolean;
	skipOverflowBell?: boolean;
	background?: boolean;
}

export interface ToastOpts extends ToastOrigin, ToastDestinations {
	/** `Infinity` keeps the toast until the user dismisses it or runs its action. */
	durationMs?: number;
	/** When set, the toast becomes clickable and runs this on click (then dismisses). */
	onClick?: () => void;
	/** Pre-composed source line. Wins over anything the host would resolve. */
	context?: string;
	/** Drop it when `taskId` is already on screen in the foreground — the user is watching what it reports. */
	quietWhileTaskInView?: boolean;
	/** No bell when evicted: the caller raises its own. */
	skipOverflowBell?: boolean;
	/**
	 * News the user did not just ask for (an agent, a push, a watcher), errors included. It waits
	 * while a popup or a viewer is open. Leave it unset for the result of the user's own action.
	 */
	background?: boolean;
}

/** Compact source line for a task-scoped toast, e.g. "#804 · dev-3.0 · Task title". */
export function taskToastContext(
	taskSeq: number | undefined,
	projectName: string | undefined,
	taskTitle: string | undefined,
): string | undefined {
	if (taskSeq === undefined) return undefined;
	return [`#${taskSeq}`, projectName, taskTitle].filter(Boolean).join(" · ");
}

/** `"dev-3.0"` + `"Nightly digest"` -> `"dev-3.0 · Nightly digest"`. */
function joinContext(base: string | undefined, detail: string | undefined): string | undefined {
	return [base, detail].filter(Boolean).join(" · ") || undefined;
}

/** What the host can learn about a toast's origin, resolved centrally. */
export interface ResolvedToastOrigin {
	/** Source line, already composed (see {@link taskToastContext}). */
	context?: string;
	/** Default click target — used only when the call site passed none. */
	onClick?: () => void;
}

export interface ToastHostProps {
	/** Receives only task-scoped entries evicted by the visible toast capacity limit. */
	onTaskOverflow?: (entry: ToastEntry) => void;
	/**
	 * Turns a bare `taskId`/`projectId` into the source line and the default click
	 * target, so a call site only has to name WHERE it came from. `App.tsx` owns the
	 * app state this needs; the toast service itself stays free of it. Returning
	 * `undefined` (unknown task/project) falls through to `source`, and a source line
	 * is never fabricated from nothing.
	 */
	resolveOrigin?: (origin: ToastOrigin) => ResolvedToastOrigin | undefined;
	/** Whether a task's workspace is what the user is looking at, read when a toast arrives. */
	isTaskInView?: (taskId: string) => boolean;
}

type Listener = (entry: ToastEntry) => void;

interface ToastRuntime {
	remainingMs: number;
	startedAtMs: number | null;
	timeoutId: ReturnType<typeof setTimeout> | null;
	hovered: boolean;
	focused: boolean;
}

interface RenderedToast {
	entry: ToastEntry;
	paused: boolean;
	/** Source line and click target, frozen when the toast was raised. */
	context?: string;
	onClick?: () => void;
	/** Stays with the slot across replacements, so the deck behind an agent burst persists. */
	slotId: number;
	/** Agent messages this toast replaced since its slot was last empty; gone with the slot. */
	earlier?: ToastBurstPair[];
	/** How many times the same sender raised the same message; unset for once. */
	repeats?: number;
	/** What a "5 new notifications" summary stands for. */
	held?: HeldToast[];
}

/** A background toast waiting for the popup over it to close. */
interface HeldToast {
	view: RenderedToast;
	remainingMs: number;
	/** It was already on screen when the popup opened. */
	seen: boolean;
}

const listeners = new Set<Listener>();
let counter = 0;
let suppressed = false;
const pendingEntries: ToastEntry[] = [];

/** The message, its `privateText` (first occurrence) wrapped so streamer mode blurs it. */
function ToastMessage({ message, privateText }: { message: string; privateText?: string }) {
	const at = privateText ? message.indexOf(privateText) : -1;
	if (!privateText || at < 0) return <>{message}</>;
	return (
		<>
			{message.slice(0, at)}
			<span className="streamer-private">{privateText}</span>
			{message.slice(at + privateText.length)}
		</>
	);
}

/** Default auto-dismiss delay. Long on purpose so error messages aren't missed. */
const DEFAULT_DURATION_MS = 30_000;
const MAX_VISIBLE_TOASTS = 5;
/** Agent-to-agent chatter keeps one slot; a newer message replaces the older one. */
const MAX_VISIBLE_AGENT_TOASTS = 1;
/** Queue bound for entries raised while suppressed or before a host subscribed. */
const MAX_PENDING_ENTRIES = 5;
const NARROW_MAX_VISIBLE_TOASTS = 1;
const NARROW_VIEWPORT_PX = 768;
/** A popup that hands over to the next one leaves a gap; held toasts sit it out. */
const POPUP_CLOSE_SETTLE_MS = 300;
/** A menu opened and closed this fast puts the toasts it hid back as they were. */
const BRIEF_POPUP_MS = 5_000;
/** How many held toasts one click on their summary brings back; older ones stay in the logs. */
const MAX_REOPENED_TOASTS = 10;

/** Agent messages stay in the agent-traffic log and a `skipOverflowBell` toast has its own, so neither earns one here. */
function bellsOnOverflow(entry: ToastEntry): boolean {
	return !!entry.taskId && entry.variant !== "agent" && !entry.skipOverflowBell;
}

/** Same sender, same message. Agent messages have their own slot and count. */
function repeatKey({ entry, context }: RenderedToast): string | null {
	if (entry.variant === "agent") return null;
	return [entry.variant, entry.taskId, entry.projectId, context, entry.message].join("\0");
}

function findRepeated<T>(items: readonly T[], view: RenderedToast, read: (item: T) => RenderedToast): T | undefined {
	const key = repeatKey(view);
	return key === null ? undefined : items.find((item) => !read(item).held && repeatKey(read(item)) === key);
}

/** How many events one card stands for. */
function eventCount(view: RenderedToast): number {
	return burstSize(view.earlier) + (view.repeats ?? 1);
}

/** Oldest agent toasts that must go so the incoming one fits its per-variant cap. */
function supersededAgentToasts(previous: RenderedToast[], incoming: ToastEntry): RenderedToast[] {
	if (incoming.variant !== "agent") return [];
	const agents = previous.filter((view) => view.entry.variant === "agent");
	return agents.slice(0, Math.max(0, agents.length - MAX_VISIBLE_AGENT_TOASTS + 1));
}

/**
 * The pairs `newer` already covered, plus `covered` itself and everything IT had
 * covered, summed per pair — newest first. A burst count is "messages the agent
 * slot hid", never an unread count: every one of them stays in agent traffic.
 */
function coverBurst(
	newer: ToastBurstPair[] | undefined,
	covered: ToastEntry,
	coveredEarlier: ToastBurstPair[] | undefined,
): ToastBurstPair[] {
	const merged = new Map<string, number>();
	const own = { label: covered.burstKey ?? covered.context ?? "", count: 1 };
	for (const pair of [...(newer ?? []), own, ...(coveredEarlier ?? [])]) {
		merged.set(pair.label, (merged.get(pair.label) ?? 0) + pair.count);
	}
	return [...merged].map(([label, count]) => ({ label, count }));
}

export function burstSize(earlier: ToastBurstPair[] | undefined): number {
	return earlier?.reduce((sum, pair) => sum + pair.count, 0) ?? 0;
}

/**
 * Agent messages coalesce while queued: the host would only replace each with the
 * next anyway, and the queue is bounded, so keeping them separate would drop the
 * oldest and undercount the burst after a long immersive-fullscreen session.
 */
function queuePending(entry: ToastEntry): void {
	if (entry.variant === "agent") {
		const index = pendingEntries.findIndex((queued) => queued.variant === "agent");
		if (index !== -1) {
			const [covered] = pendingEntries.splice(index, 1);
			entry.earlier = coverBurst(entry.earlier, covered!, covered!.earlier);
		}
	}
	pendingEntries.push(entry);
	if (pendingEntries.length > MAX_PENDING_ENTRIES) pendingEntries.shift();
}

function deliver(entry: ToastEntry): void {
	listeners.forEach((l) => l(entry));
}

function emit(message: string, variant: ToastVariant, opts?: ToastOpts): void {
	const entry: ToastEntry = {
		id: ++counter,
		message,
		variant,
		durationMs: opts?.durationMs ?? DEFAULT_DURATION_MS,
		taskId: opts?.taskId,
		projectId: opts?.projectId,
		source: opts?.source,
		contextDetail: opts?.contextDetail,
		onClick: opts?.onClick,
		context: opts?.context,
		contextParts: opts?.contextParts,
		actions: opts?.actions,
		clickLabel: opts?.clickLabel,
		content: opts?.content,
		burstKey: opts?.burstKey,
		privateText: opts?.privateText,
		quietWhileTaskInView: opts?.quietWhileTaskInView,
		skipOverflowBell: opts?.skipOverflowBell,
		background: opts?.background,
	};
	// Queue while immersive fullscreen suppresses toasts, and also while no host is
	// subscribed yet: `ToastHost` subscribes from a passive effect, so a toast raised
	// from a push message that lands before React flushes it would otherwise vanish
	// with no trace at all.
	if (suppressed || !listeners.size) {
		queuePending(entry);
		return;
	}
	deliver(entry);
}

/** Hands queued entries to a host that just subscribed (see {@link emit}). */
function flushPendingEntries(): void {
	if (suppressed || !listeners.size) return;
	const pending = pendingEntries.splice(0, pendingEntries.length);
	pending.forEach(deliver);
}

/**
 * Imperative toast notifications — the in-app replacement for `window.alert`.
 *
 * Callable from anywhere (components, hooks, plain modules) because it is
 * module-level. Renders via a single `<ToastHost />` mounted in `App.tsx`, so
 * it works identically in the Electrobun desktop shell and headless remote
 * (browser) mode.
 */
export const toast = {
	error: (message: string, opts?: ToastOpts) => emit(message, "error", opts),
	success: (message: string, opts?: ToastOpts) => emit(message, "success", opts),
	info: (message: string, opts?: ToastOpts) => emit(message, "info", opts),
	warning: (message: string, opts?: ToastOpts) => emit(message, "warning", opts),
	agent: (message: string, opts?: ToastOpts) => emit(message, "agent", opts),
	profile: (message: string, opts?: ToastOpts) => emit(message, "profile", opts),
};

/** Suppress transient toasts while terminal immersive fullscreen is active. */
export function setToastSuppressed(value: boolean): void {
	if (suppressed === value) return;
	suppressed = value;
	if (suppressed) return;
	flushPendingEntries();
}

/**
 * Drops queued entries so a test file that raises toasts without a mounted host
 * cannot leak them into the next test's host.
 */
export function _resetPendingToastsForTests(): void {
	pendingEntries.length = 0;
}

const VARIANT: Record<ToastVariant, { icon: string; border: string; text: string; bar: string }> = {
	error: { icon: "\uf06a", border: "border-danger/40", text: "text-danger", bar: "bg-danger" },
	success: { icon: "\uf058", border: "border-success/40", text: "text-success", bar: "bg-success" },
	info: { icon: "\uf05a", border: "border-accent/40", text: "text-accent", bar: "bg-accent" },
	warning: { icon: "\uf071", border: "border-warning/40", text: "text-warning-strong", bar: "bg-warning" },
	// Envelope, not a severity glyph: this toast reports mail between agents.
	agent: { icon: "\uf0e0", border: "border-agent/40", text: "text-agent", bar: "bg-agent" },
	// Graduation cap: what the user knows, not an account.
	profile: { icon: "\uf19d", border: "border-profile/45", text: "text-profile", bar: "bg-profile" },
};

// THE TOP-RIGHT CORNER HAS EXACTLY ONE OWNER, and it is the host below. A second
// fixed top-right stack cannot know how tall the first one is, so the two
// simply land on top of each other — the update prompt used to disappear under an
// arriving toast. Anything persistent that belongs in this corner portals into the
// slot instead and gets stacked, the same way StatusDock owns the bottom-left one.
let pinnedSlot: HTMLElement | null = null;
const pinnedSlotListeners = new Set<() => void>();

function setPinnedSlot(node: HTMLElement | null): void {
	if (pinnedSlot === node) return;
	pinnedSlot = node;
	for (const listener of pinnedSlotListeners) listener();
}

/**
 * The node above the transient toast stack, for a surface that must stay put until
 * the user acts on it (the update prompt). `null` until {@link ToastHost} mounts —
 * render nothing then rather than falling back to your own fixed position.
 */
export function usePinnedToastSlot(): HTMLElement | null {
	return useSyncExternalStore(
		(onChange) => {
			pinnedSlotListeners.add(onChange);
			return () => pinnedSlotListeners.delete(onChange);
		},
		() => pinnedSlot,
		() => null,
	);
}

/** Card width plus the stack's side padding: the band of the window toasts occupy. */
const TOAST_COLUMN_REM = 28;
/** Room the stack always keeps for one card, even when toolbars fill a short window. */
const MIN_STACK_ROOM_REM = 8;

/** Bottom edge, in px, of the lowest registered chrome that reaches into the toast column. */
function toastStackTop(): number {
	if (typeof window === "undefined") return 0;
	const rootPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
	const columnLeft = window.innerWidth - TOAST_COLUMN_REM * rootPx;
	let bottom = 0;
	for (const node of clearanceNodes) {
		const rect = node.getBoundingClientRect();
		if (rect.height <= 0 || rect.right <= columnLeft) continue;
		bottom = Math.max(bottom, rect.bottom);
	}
	return Math.max(0, Math.min(bottom, window.innerHeight - MIN_STACK_ROOM_REM * rootPx));
}

/** Re-measured on every stack change too: chrome can move without resizing. */
function useToastStackTop(stackVersion: unknown): number {
	const [top, setTop] = useState(0);
	useLayoutEffect(() => {
		setTop(Math.round(toastStackTop()));
	}, [stackVersion]);
	useLayoutEffect(() => {
		let observer: ResizeObserver | null = null;
		const measure = () => setTop(Math.round(toastStackTop()));
		const observe = () => {
			observer?.disconnect();
			if (typeof ResizeObserver !== "undefined") {
				observer = new ResizeObserver(measure);
				for (const node of clearanceNodes) observer.observe(node);
			}
			measure();
		};
		clearanceListeners.add(observe);
		window.addEventListener("resize", measure);
		observe();
		return () => {
			clearanceListeners.delete(observe);
			window.removeEventListener("resize", measure);
			observer?.disconnect();
		};
	}, []);
	return top;
}

function rendererIsActive(): boolean {
	if (typeof document === "undefined") return true;
	const focused = typeof document.hasFocus === "function" ? document.hasFocus() : true;
	return document.visibilityState === "visible" && focused;
}

export function ToastHost({ onTaskOverflow, resolveOrigin, isTaskInView }: ToastHostProps = {}) {
	const t = useT();
	const narrow = useNarrowViewport(NARROW_VIEWPORT_PX);
	const maxVisibleToasts = narrow ? NARROW_MAX_VISIBLE_TOASTS : MAX_VISIBLE_TOASTS;
	const [toasts, setToasts] = useState<RenderedToast[]>([]);
	const stackTop = useToastStackTop(toasts);
	const toastsRef = useRef<RenderedToast[]>([]);
	const runtimesRef = useRef(new Map<number, ToastRuntime>());
	const activeRef = useRef(rendererIsActive());
	const tRef = useRef(t);
	const overflowHandlerRef = useRef(onTaskOverflow);
	const resolveOriginRef = useRef(resolveOrigin);
	const isTaskInViewRef = useRef(isTaskInView);
	const maxVisibleToastsRef = useRef(maxVisibleToasts);
	const heldRef = useRef<HeldToast[]>([]);
	const popupOpenRef = useRef(false);
	const popupSinceRef = useRef(0);
	const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pinnedRef = useRef<HTMLDivElement | null>(null);
	const setPinnedNode = useCallback((node: HTMLDivElement | null) => {
		pinnedRef.current = node;
		setPinnedSlot(node);
	}, []);
	const transientRef = useRef<HTMLDivElement>(null);
	const [popupOpen, setPopupOpen] = useState(false);
	const [holding, setHolding] = useState(false);
	const [pinnedFilled, setPinnedFilled] = useState(false);
	const placement = useToastPlacement(transientRef, popupOpen && toasts.length > 0, toasts);
	tRef.current = t;
	overflowHandlerRef.current = onTaskOverflow;
	resolveOriginRef.current = resolveOrigin;
	isTaskInViewRef.current = isTaskInView;
	maxVisibleToastsRef.current = maxVisibleToasts;

	function publish(next: RenderedToast[]): void {
		toastsRef.current = next;
		setToasts(next);
	}

	function clearRuntime(id: number): void {
		const runtime = runtimesRef.current.get(id);
		if (!runtime) return;
		if (runtime.timeoutId !== null) {
			clearTimeout(runtime.timeoutId);
			runtime.timeoutId = null;
		}
		runtimesRef.current.delete(id);
	}

	function removeToast(id: number): void {
		clearRuntime(id);
		const next = toastsRef.current.filter(({ entry }) => entry.id !== id);
		if (next.length === toastsRef.current.length) return;
		publish(next);
	}

	function pauseRuntime(id: number): void {
		const runtime = runtimesRef.current.get(id);
		if (!runtime || runtime.startedAtMs === null) return;
		runtime.remainingMs = Math.max(0, runtime.remainingMs - (Date.now() - runtime.startedAtMs));
		runtime.startedAtMs = null;
		if (runtime.timeoutId !== null) {
			clearTimeout(runtime.timeoutId);
			runtime.timeoutId = null;
		}
	}

	function startRuntime(id: number): void {
		const runtime = runtimesRef.current.get(id);
		if (
			!runtime ||
			!activeRef.current ||
			runtime.hovered ||
			runtime.focused ||
			runtime.startedAtMs !== null
		) {
			return;
		}
		if (!Number.isFinite(runtime.remainingMs)) return;
		if (runtime.remainingMs <= 0) {
			removeToast(id);
			return;
		}
		runtime.startedAtMs = Date.now();
		runtime.timeoutId = setTimeout(() => removeToast(id), runtime.remainingMs);
	}

	function publishPauseState(): void {
		const next = toastsRef.current.map((view) => {
			const runtime = runtimesRef.current.get(view.entry.id);
			const paused = !activeRef.current || !!runtime?.hovered || !!runtime?.focused;
			return view.paused === paused ? view : { ...view, paused };
		});
		if (next.some((view, index) => view !== toastsRef.current[index])) publish(next);
	}

	/** Puts a card on screen, in the place of `replacing` when it continues that one. */
	function show(view: RenderedToast, remainingMs: number, replacing?: RenderedToast): void {
		const { entry } = view;
		runtimesRef.current.set(entry.id, {
			remainingMs: Math.max(0, remainingMs),
			startedAtMs: null,
			timeoutId: null,
			hovered: false,
			focused: false,
		});
		const incoming = { ...view, paused: !activeRef.current };
		const previous = toastsRef.current.map((shown) => (shown === replacing ? incoming : shown));
		const evictedCount = replacing ? 0 : Math.max(0, previous.length - maxVisibleToastsRef.current + 1);
		const evicted = previous.slice(0, evictedCount);
		evicted.forEach(({ entry: evictedEntry }) => clearRuntime(evictedEntry.id));
		publish(replacing ? previous : [...previous.slice(evictedCount), incoming]);
		for (const { entry: evictedEntry } of evicted) {
			if (bellsOnOverflow(evictedEntry)) overflowHandlerRef.current?.(evictedEntry);
		}
		startRuntime(entry.id);
	}

	/** Several cards at once, past the capacity: only for toasts the user has seen or asked back. */
	function putBack(items: HeldToast[]): void {
		for (const { view, remainingMs } of items) {
			runtimesRef.current.set(view.entry.id, {
				remainingMs, startedAtMs: null, timeoutId: null, hovered: false, focused: false,
			});
		}
		publish([...items.map(({ view }) => ({ ...view, paused: !activeRef.current })), ...toastsRef.current]);
		for (const { view } of items) startRuntime(view.entry.id);
	}

	function hold(view: RenderedToast): void {
		const repeated = findRepeated(heldRef.current, view, (item) => item.view);
		const next = repeated ? { ...view, repeats: eventCount(repeated.view) + 1 } : view;
		heldRef.current = [
			...heldRef.current.filter((item) => item !== repeated),
			{ view: next, remainingMs: view.entry.durationMs, seen: false },
		];
		setHolding(true);
	}

	/** Background cards already on screen leave it when a popup opens over them. */
	function holdShown(): void {
		const shown = toastsRef.current.filter(({ entry }) => entry.background);
		if (!shown.length) return;
		for (const view of shown) {
			pauseRuntime(view.entry.id);
			const remainingMs = runtimesRef.current.get(view.entry.id)?.remainingMs ?? view.entry.durationMs;
			clearRuntime(view.entry.id);
			heldRef.current.push({ view, remainingMs, seen: true });
		}
		publish(toastsRef.current.filter((view) => !shown.includes(view)));
		setHolding(true);
	}

	/** The popup is gone: one card for everything that waited, never the pile itself. */
	function releaseHeld(): void {
		const waited = heldRef.current;
		heldRef.current = [];
		setHolding(false);
		if (!waited.length) return;
		if (waited.every((item) => item.seen) && Date.now() - popupSinceRef.current < BRIEF_POPUP_MS) {
			putBack(waited);
			return;
		}
		const items = waited.flatMap((item) => item.view.held ?? [item]);
		if (items.length === 1) {
			show(items[0]!.view, items[0]!.remainingMs);
			return;
		}
		for (const { view } of items) {
			if (bellsOnOverflow(view.entry)) overflowHandlerRef.current?.(view.entry);
		}
		const t = tRef.current;
		const count = items.reduce((sum, { view }) => sum + eventCount(view), 0);
		const failed = items.some(({ view }) => view.entry.variant === "error");
		const sticky = (item: HeldToast) => !Number.isFinite(item.view.entry.durationMs);
		const id = ++counter;
		const reopen = () => {
			const waiting = items.filter(sticky);
			const recent = items.filter((item) => !sticky(item)).slice(-Math.max(1, MAX_REOPENED_TOASTS - waiting.length));
			putBack([...waiting, ...recent].map((item) => ({ ...item, remainingMs: item.view.entry.durationMs })));
		};
		show({
			entry: {
				id,
				message: t.plural(failed ? "toast.heldSummaryErrors" : "toast.heldSummary", count),
				variant: failed ? "error" : "info",
				// It stands in for a toast that waits for the user, so it waits too.
				durationMs: items.some(sticky) ? Number.POSITIVE_INFINITY : DEFAULT_DURATION_MS,
				actions: [{ label: t("toast.heldShow"), onClick: reopen }],
				clickLabel: t("toast.heldShow"),
				background: true,
			},
			paused: false,
			onClick: reopen,
			slotId: id,
			held: items,
		}, items.some(sticky) ? Number.POSITIVE_INFINITY : DEFAULT_DURATION_MS);
	}

	function clearSettleTimer(): void {
		if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
		settleTimerRef.current = null;
	}

	function syncPopup(): void {
		if (isPopupOpen()) {
			clearSettleTimer();
			if (!popupOpenRef.current) {
				popupOpenRef.current = true;
				popupSinceRef.current = Date.now();
				setPopupOpen(true);
			}
			holdShown();
			return;
		}
		if (!popupOpenRef.current || settleTimerRef.current) return;
		settleTimerRef.current = setTimeout(() => {
			settleTimerRef.current = null;
			if (isPopupOpen()) return;
			popupOpenRef.current = false;
			setPopupOpen(false);
			releaseHeld();
		}, POPUP_CLOSE_SETTLE_MS);
	}

	const watching = toasts.length > 0 || holding || pinnedFilled;
	useEffect(() => {
		if (!watching) return;
		syncPopup();
		const stop = watchPopups(syncPopup);
		return () => {
			stop();
			clearSettleTimer();
			popupOpenRef.current = false;
			setPopupOpen(false);
		};
	}, [watching]);

	useEffect(() => {
		const slot = pinnedRef.current;
		if (!slot) return;
		const read = () => setPinnedFilled(slot.childElementCount > 0);
		read();
		const observer = new MutationObserver(read);
		observer.observe(slot, { childList: true });
		return () => observer.disconnect();
	}, []);

	/**
	 * Explicit user dismissal of the whole stack. Deliberately does NOT run
	 * `onTaskOverflow`: that handler exists to preserve toasts capacity dropped
	 * behind the user's back, and raising five attention badges for toasts the
	 * user just swept away would defeat the button.
	 */
	function dismissAll(): void {
		if (!toastsRef.current.length) return;
		for (const { entry } of toastsRef.current) clearRuntime(entry.id);
		publish([]);
	}

	/** Hovering/focusing Clear all pauses every timer, so the button can't slip away. */
	function setStackInteraction(kind: "hovered" | "focused", value: boolean): void {
		for (const [id, runtime] of runtimesRef.current) {
			if (runtime[kind] === value) continue;
			runtime[kind] = value;
			if (!activeRef.current || runtime.hovered || runtime.focused) pauseRuntime(id);
			else startRuntime(id);
		}
		publishPauseState();
	}

	function setInteraction(id: number, kind: "hovered" | "focused", value: boolean): void {
		const runtime = runtimesRef.current.get(id);
		if (!runtime || runtime[kind] === value) return;
		runtime[kind] = value;
		const shouldPause = !activeRef.current || runtime.hovered || runtime.focused;
		if (shouldPause) pauseRuntime(id);
		else startRuntime(id);
		publishPauseState();
	}

	function updateActivity(): void {
		const active = rendererIsActive();
		if (active === activeRef.current) return;
		activeRef.current = active;
		if (active) {
			for (const id of runtimesRef.current.keys()) startRuntime(id);
		} else {
			for (const id of runtimesRef.current.keys()) pauseRuntime(id);
		}
		publishPauseState();
	}

	useEffect(() => {
		document.addEventListener("visibilitychange", updateActivity);
		window.addEventListener("focus", updateActivity);
		window.addEventListener("blur", updateActivity);
		updateActivity();
		return () => {
			document.removeEventListener("visibilitychange", updateActivity);
			window.removeEventListener("focus", updateActivity);
			window.removeEventListener("blur", updateActivity);
		};
	}, []);

	useEffect(() => {
		const previous = toastsRef.current;
		const evictedCount = Math.max(0, previous.length - maxVisibleToasts);
		if (!evictedCount) return;

		const evicted = previous.slice(0, evictedCount);
		evicted.forEach(({ entry }) => clearRuntime(entry.id));
		publish(previous.slice(evictedCount));
		for (const { entry } of evicted) {
			if (bellsOnOverflow(entry)) overflowHandlerRef.current?.(entry);
		}
	}, [maxVisibleToasts]);

	useEffect(() => {
		const listener: Listener = (entry) => {
			// Judged on arrival, not when the call site started its request: the user
			// may have navigated away while it was in flight.
			if (
				entry.quietWhileTaskInView && entry.taskId && rendererIsActive()
				&& isTaskInViewRef.current?.(entry.taskId)
			) return;
			// Resolve the origin ONCE, here — not per render. The resolver reads the
			// current project's tasks, so a toast still on screen after the user
			// navigated away would otherwise silently lose its source line and its
			// way back to the task, which is exactly when it is needed most.
			const resolved = resolveOriginRef.current?.(entry);
			// Task -> project -> app area: the first one that resolves wins, and an
			// area label is localized here so a call site names it with one token.
			const area = entry.source ? tRef.current(`toast.source.${entry.source}` as TranslationKey) : undefined;
			const resolvedContext = joinContext(resolved?.context ?? area, entry.contextDetail);

			const view: RenderedToast = {
				entry,
				paused: false,
				// Whatever the call site passed explicitly always wins — a toast about
				// a shared image opens the lightbox, not the task.
				context: entry.context ?? resolvedContext,
				onClick: entry.onClick ?? resolved?.onClick,
				slotId: entry.id,
				earlier: entry.earlier,
			};
			syncPopup();
			if (entry.background && popupOpenRef.current) {
				hold(view);
				return;
			}

			const superseded = supersededAgentToasts(toastsRef.current, entry);
			superseded.forEach(({ entry: supersededEntry }) => clearRuntime(supersededEntry.id));
			// A newer agent message takes its predecessor's slot instead of joining the
			// bottom: removing it there slid the toast below up under a pointer aimed at
			// the agent toast, and the click opened that one (an artifact, typically).
			const replacing = superseded[superseded.length - 1];
			if (replacing) {
				toastsRef.current = toastsRef.current.filter((shown) => shown === replacing || !superseded.includes(shown));
				const earlier = superseded.reduceRight<ToastBurstPair[] | undefined>(
					(sum, shown) => coverBurst(sum, shown.entry, shown.earlier), entry.earlier,
				);
				show({ ...view, slotId: replacing.slotId, earlier }, entry.durationMs, replacing);
				return;
			}
			const repeated = findRepeated(toastsRef.current, view, (shown) => shown);
			if (repeated) {
				clearRuntime(repeated.entry.id);
				show({ ...view, slotId: repeated.slotId, repeats: eventCount(repeated) + 1 }, entry.durationMs, repeated);
				return;
			}
			show(view, entry.durationMs);
		};
		listeners.add(listener);
		flushPendingEntries();
		return () => {
			listeners.delete(listener);
			for (const id of runtimesRef.current.keys()) clearRuntime(id);
			clearSettleTimer();
			toastsRef.current = [];
			heldRef.current = [];
		};
	}, []);

	// NO EARLY RETURN even with an empty stack: the pinned slot is a portal target, so
	// it has to exist in the DOM before the update prompt can ask for it — and the
	// prompt is at its most useful precisely when no toast is on screen.
	// The padding stands in for the old edge offsets and keeps shadows unclipped; the
	// height cap turns a pile taller than a short window into a scroll, not a cut-off.
	return (
		<div
			data-toast-stack=""
			className="fixed right-0 flex flex-col gap-5 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pt-2 pb-4 pointer-events-none"
			data-over-popup={placement ? "true" : undefined}
			// Over a popup the box hugs its cards, so its padding stands outside the chosen spot.
			style={placement
				? { left: placement.left - 16, right: "auto", top: placement.top - 8, zIndex: Z_LAYER.toast }
				: { top: stackTop, maxHeight: `calc(100dvh - ${stackTop}px)`, zIndex: Z_LAYER.toast }}
		>
			{/* Pinned above the transient pile, separated by twice the intra-group gap so
			    the two read as "a decision waiting for you" and "things that just
			    happened" rather than one undifferentiated column. */}
			<div
				ref={setPinnedNode}
				// The update prompt is news too: it steps aside, mounted, until the popup closes.
				className={`flex flex-col gap-2.5 empty:hidden ${popupOpen ? "hidden" : ""}`}
			/>
			{toasts.length > 0 && (
			<div ref={transientRef} className="flex flex-col gap-2.5">
			{toasts.map(({ entry, paused, context, onClick, slotId, earlier, repeats }) => {
				const covered = burstSize(earlier);
				return (
					// The slot outlives each replacing card, so the deck behind a burst
					// settles in place instead of sliding in with every message.
					<div key={slotId} className="relative isolate">
						{covered > 0 && <ToastDeck depth={Math.min(covered, narrow ? 1 : 2)} covered={covered} />}
						<ToastCard
							key={entry.id}
							entry={entry}
							context={context}
							onClick={onClick}
							earlier={earlier}
							repeats={repeats}
							dismissLabel={covered > 0 ? t.plural("toast.agent.dismissBurst", covered + 1) : t("toast.dismiss")}
							paused={paused}
							onDismiss={removeToast}
							onInteraction={setInteraction}
						/>
					</div>
				);
			})}
			{/* Centered under the stack, sized to its own content: the control belongs to
			    the pile without pretending to be another card in it. The border is
			    structural here — it floats over arbitrary app content, so it needs an
			    edge of its own to stay a readable object. */}
			{toasts.length > 1 && (
				<div className="flex justify-center">
					<button
						type="button"
						// A press must not pull focus out of the modal the toasts float over.
						onMouseDown={(event) => event.preventDefault()}
						onClick={dismissAll}
						onMouseEnter={() => setStackInteraction("hovered", true)}
						onMouseLeave={() => setStackInteraction("hovered", false)}
						onFocus={() => setStackInteraction("focused", true)}
						onBlur={() => setStackInteraction("focused", false)}
						className="animate-slide-in-right pointer-events-auto group flex items-center gap-2 rounded-lg border border-edge glass-float px-3 py-1.5 text-xs font-medium text-fg-3 shadow-xl outline-none transition-[color,background-color,border-color,transform] duration-150 ease-out hover:border-edge-active hover:bg-elevated hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/50 active:scale-[0.96]"
					>
						<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
							<path
								strokeLinecap="round"
								strokeLinejoin="round"
								strokeWidth={1.5}
								d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
							/>
						</svg>
						<span>{t("toast.clearAll")}</span>
						<span className="rounded-full bg-fg/10 px-1.5 py-0.5 text-micro tabular-nums text-fg-2 transition-colors group-hover:bg-fg/20 group-hover:text-fg">
							{toasts.length}
						</span>
					</button>
				</div>
			)}
			</div>
			)}
		</div>
	);
}

/** Movement before a press counts as a swipe, not a tap. */
const SWIPE_DECIDE_PX = 8;
/**
 * A toast ignores pointer clicks pressed this soon after it appeared or moved: the
 * press was aimed at whatever sat there before (an artifact, the toast above).
 * Keyboard activation is always deliberate and never waits.
 */
const TOAST_ARM_MS = 600;
let armDelayMs = TOAST_ARM_MS;

/** The renderer test setup clicks toasts the instant they mount; the guard has its own tests. */
export function _setToastArmDelayForTests(ms: number = TOAST_ARM_MS): void {
	armDelayMs = ms;
}

/** Minimum rightward distance that dismisses (adaptive floor for narrow toasts). */
const SWIPE_COMMIT_MIN_PX = 72;
/** …or this fraction of the toast's own width, whichever is larger. */
const SWIPE_COMMIT_FRACTION = 0.35;

interface ToastCardProps {
	entry: ToastEntry;
	/** Source line after central resolution — not `entry.context`. */
	context?: string;
	/** Click target after central resolution — not `entry.onClick`. */
	onClick?: () => void;
	/** Agent messages this card's slot replaced (see {@link RenderedToast.earlier}). */
	earlier?: ToastBurstPair[];
	/** See {@link RenderedToast.repeats}. */
	repeats?: number;
	dismissLabel: string;
	paused: boolean;
	onDismiss: (id: number) => void;
	onInteraction: (id: number, kind: "hovered" | "focused", value: boolean) => void;
}

/**
 * A single toast. Swipe it right (touch or mouse drag, via Pointer Events) to
 * dismiss — the toast slides in from the right, so flinging it back off the
 * right edge is the natural discard gesture. The visible X button and click
 * navigation still work; a completed drag suppresses the click that follows it.
 */
function ToastCard({ entry, context, onClick, earlier, repeats = 1, dismissLabel, paused, onDismiss, onInteraction }: ToastCardProps) {
	const t = useT();
	const v = VARIANT[entry.variant];
	const covered = burstSize(earlier);
	const burstPairs = earlier?.map(({ label, count }) => `${label} ×${count}`) ?? [];
	const [dragX, setDragX] = useState(0);
	const [dragging, setDragging] = useState(false);
	const pointerIdRef = useRef<number | null>(null);
	const startXRef = useRef(0);
	const dragXRef = useRef(0);
	const widthRef = useRef(0);
	const draggedRef = useRef(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const armedAtRef = useRef(0);
	const lastTopRef = useRef<number | null>(null);
	const pressedAtRef = useRef(0);

	// Every stack change re-renders every card, so this sees each move: a card that
	// arrives or slides into a new slot re-arms, because a pointer already on its
	// way was aimed at what used to be there.
	useLayoutEffect(() => {
		const top = rootRef.current?.getBoundingClientRect().top ?? 0;
		if (top !== lastTopRef.current) {
			lastTopRef.current = top;
			armedAtRef.current = Date.now();
		}
	});

	/** Navigation only: a pointer press that landed before the card settled is not a choice. */
	function pressIsPremature(event: React.MouseEvent): boolean {
		if (event.detail === 0) return false;
		return pressedAtRef.current - armedAtRef.current < armDelayMs;
	}

	function beginSwipe(e: React.PointerEvent) {
		if (pointerIdRef.current !== null) return; // ignore additional pointers (multi-touch)
		pointerIdRef.current = e.pointerId;
		startXRef.current = e.clientX;
		widthRef.current = e.currentTarget.getBoundingClientRect().width || 0;
		draggedRef.current = false;
		dragXRef.current = 0;
		setDragging(true);
	}

	function updateSwipe(e: React.PointerEvent) {
		if (pointerIdRef.current !== e.pointerId) return;
		const dx = e.clientX - startXRef.current;
		if (Math.abs(dx) > SWIPE_DECIDE_PX && !draggedRef.current) {
			draggedRef.current = true;
			// Capture only once a real drag starts: an active pointer capture retargets
			// the follow-up `click` to the capturing card, so capturing on pointerdown
			// killed every clickable toast's own button (decision 172).
			try {
				e.currentTarget.setPointerCapture(e.pointerId);
			} catch {
				// Best-effort enhancement (absent in happy-dom).
			}
		}
		const next = dx > 0 ? dx : 0; // right-anchored toast: only follow rightward
		dragXRef.current = next;
		setDragX(next);
	}

	function endSwipe(e: React.PointerEvent) {
		if (pointerIdRef.current !== e.pointerId) return;
		const commit = Math.max(SWIPE_COMMIT_MIN_PX, widthRef.current * SWIPE_COMMIT_FRACTION);
		const dismiss = dragXRef.current >= commit;
		try {
			e.currentTarget.releasePointerCapture(e.pointerId);
		} catch {
			// no-op
		}
		pointerIdRef.current = null;
		setDragging(false);
		if (dismiss) {
			onDismiss(entry.id);
		} else {
			dragXRef.current = 0;
			setDragX(0);
		}
	}

	function cancelSwipe(e: React.PointerEvent) {
		if (pointerIdRef.current !== e.pointerId) return;
		pointerIdRef.current = null;
		draggedRef.current = false;
		setDragging(false);
		dragXRef.current = 0;
		setDragX(0);
	}

	// A completed drag must not also fire the toast's click/dismiss actions.
	function suppressIfDragged(): boolean {
		if (draggedRef.current) {
			draggedRef.current = false;
			return true;
		}
		return false;
	}

	const width = widthRef.current > 0 ? widthRef.current : 400;
	const opacity = 1 - Math.min(0.85, dragX / width);

	return (
		<div
			ref={rootRef}
			// A burst continues in place: the full slide from off-screen on every message
			// of a twenty-message burst is noise, so only the first one makes the entrance.
			className={`pointer-events-auto relative ${covered > 0 || repeats > 1 ? "toast-burst-in" : "animate-slide-in-right"}`}
			// Stays "alert" for continuations too: a freshly mounted polite region is
			// often not announced at all, and every message mounts a new card.
			role="alert"
			data-toast-id={entry.id}
			onPointerDownCapture={() => {
				pressedAtRef.current = Date.now();
			}}
			onMouseEnter={() => onInteraction(entry.id, "hovered", true)}
			onMouseLeave={() => onInteraction(entry.id, "hovered", false)}
			onFocusCapture={() => onInteraction(entry.id, "focused", true)}
			onBlurCapture={(event) => {
				const nextFocus = event.relatedTarget;
				if (!(nextFocus instanceof Node) || !event.currentTarget.contains(nextFocus)) {
					onInteraction(entry.id, "focused", false);
				}
			}}
		>
			<div
				data-toast-card
				data-dragging={dragging ? "true" : "false"}
				className={`toast-swipe group relative overflow-hidden glass-float border ${v.border} rounded-xl shadow-2xl w-[26rem] max-w-[calc(100vw-2rem)] flex items-start gap-3 p-4`}
				style={{ transform: `translateX(${dragX}px)`, opacity }}
				onPointerDown={beginSwipe}
				onPointerMove={updateSwipe}
				onPointerUp={endSwipe}
				onPointerCancel={cancelSwipe}
			>
				<span
					className={`${v.text} ${entry.content ? "text-3xl" : "text-2xl"} leading-none mt-0.5 flex-shrink-0`}
					style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
				>
					{v.icon}
				</span>
				<div className={`flex-1 min-w-0 ${entry.content ? "" : "pr-1"}`}>
					{covered > 0 && (
						<span className="sr-only">
							{t.plural("toast.agent.burstSummary", covered + 1, { pairs: burstPairs.join(", ") })}
						</span>
					)}
					{repeats > 1 && <span className="sr-only">{t.plural("toast.repeated", repeats)}</span>}
					{entry.content ?? (<>
					{entry.contextParts ? (
						<ToastContextLinks
							parts={entry.contextParts}
							onNavigate={(link, event) => {
								if (suppressIfDragged() || pressIsPremature(event)) return;
								link.onClick();
								onDismiss(entry.id);
							}}
						/>
					) : context && (
						<div className="text-micro font-mono text-fg-muted truncate mb-0.5">
							{context}
						</div>
					)}
					<div
						className={`text-fg text-sm leading-relaxed break-words ${onClick && !entry.actions?.length ? "group-hover:underline" : ""}`}
					>
						<ToastMessage message={entry.message} privateText={entry.privateText} />
					</div>
					</>)}
					{entry.actions && entry.actions.length > 0 && (
						<ToastActions
							actions={entry.actions}
							tint={v}
							onRun={(action, event) => {
								if (suppressIfDragged() || pressIsPremature(event)) return;
								action.onClick();
								onDismiss(entry.id);
							}}
						/>
					)}
				</div>
				{/* Whole-card hit area for a clickable toast, laid over the content so
				    every pixel except the dismiss button activates it. Inset by 3px so
				    the keyboard focus ring (2px outline, 2px offset) stays inside the
				    card's `overflow-hidden` box instead of being clipped away. */}
				{onClick && (
					<button
						type="button"
						// Pointer press must not focus the toast: WebKit then paints the
						// keyboard focus ring around a toast nobody tabbed to.
						onMouseDown={(event) => event.preventDefault()}
						onClick={(event) => {
							if (suppressIfDragged() || pressIsPremature(event)) return;
							onClick();
							onDismiss(entry.id);
						}}
						// The source line is part of the name: a screen-reader user must
						// hear which task the click navigates to, not just the sentence.
						aria-label={[entry.clickLabel, context ? `${context} — ${entry.message}` : entry.message]
							.filter(Boolean)
							.join(": ")}
						className="absolute inset-[3px] cursor-pointer rounded-[0.625rem]"
					/>
				)}
				<button
					type="button"
					onPointerDown={(event) => event.stopPropagation()}
					onMouseDown={(event) => event.preventDefault()}
					onClick={() => {
						if (suppressIfDragged()) return;
						onDismiss(entry.id);
					}}
					aria-label={dismissLabel}
					className={`${entry.content ? "absolute right-4 top-4" : "relative"} z-10 text-fg-muted hover:text-fg transition-colors flex-shrink-0`}
				>
					<svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
						<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
					</svg>
				</button>
				{Number.isFinite(entry.durationMs) && (
					<div
						data-toast-progress
						className={`absolute bottom-0 left-0 h-0.5 ${v.bar} opacity-50`}
						style={{
							animation: `toast-shrink ${entry.durationMs}ms linear forwards`,
							animationPlayState: paused ? "paused" : "running",
						}}
					/>
				)}
			</div>
			{repeats > 1 && (
				<span
					data-toast-repeat-count
					aria-hidden="true"
					className="absolute -bottom-[9px] right-4 z-10 inline-flex h-[18px] items-center rounded-full bg-overlay px-1.5 text-micro font-semibold tabular-nums text-fg-2 shadow-md ring-1 ring-inset ring-edge-active"
				>
					×{repeats}
				</span>
			)}
			{/* Hangs on the deck's bottom edge, half into the stack gap, so the count
			    costs the card no width and the column no height. Inside the card's root
			    so hovering it keeps the timer paused. */}
			{covered > 0 && (
				<Tooltip
					// Below, so reading the breakdown never covers the message it belongs to.
					placement="bottom"
					content={t.plural("toast.agent.earlierHeadline", covered)}
					detail={
						<span className="flex flex-col">
							{burstPairs.map((pair) => <span key={pair} className="font-mono tabular-nums">{pair}</span>)}
							<span className="mt-1">{t("toast.agent.earlierKept")}</span>
						</span>
					}
				>
					<span
						data-toast-burst-count
						aria-hidden="true"
						className="absolute -bottom-[9px] right-4 z-10 inline-flex h-[18px] items-center rounded-full bg-overlay px-1.5 text-micro font-semibold tabular-nums text-agent shadow-md ring-1 ring-inset ring-agent/40"
					>
						{t.plural("toast.agent.earlier", covered)}
					</span>
				</Tooltip>
			)}
		</div>
	);
}

/**
 * The edges of the messages an agent burst covered, peeking below the newest card:
 * at most two, each inside the 10px stack gap so nothing below ever moves. Purely
 * decorative — the count tab and the screen-reader summary carry the number.
 */
function ToastDeck({ depth, covered }: { depth: number; covered: number }) {
	return (
		<>
			{depth > 1 && (
				<div
					aria-hidden="true"
					data-toast-deck-layer
					className="toast-deck-layer pointer-events-none absolute inset-0 -z-20 rounded-xl border border-agent/30 bg-elevated shadow-xl"
					style={{ transform: "translateY(10px) scale(0.91)" }}
				/>
			)}
			<div
				// Remounts per message, so the layer replays "the old card sinking in".
				key={covered}
				aria-hidden="true"
				data-toast-deck-layer
				className="toast-deck-layer toast-deck-settle pointer-events-none absolute inset-0 -z-10 rounded-xl border border-agent/45 bg-overlay shadow-xl"
				style={{ transform: "translateY(5px) scale(0.955)" }}
			/>
		</>
	);
}

/** Pointer presses on an inner control must neither start a swipe nor paint a focus ring. */
const innerControlPointerProps = {
	onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
	onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
};

/**
 * The source line as links. Raised above the card's whole-card button rather than
 * nested in it, so each link is its own target and its click never reaches the card.
 */
function ToastContextLinks({
	parts,
	onNavigate,
}: {
	parts: ToastContextPart[];
	onNavigate: (link: ToastLink, event: React.MouseEvent) => void;
}) {
	// A separator travels with the link after it, so a wrap never strands a lone "→".
	const groups: Array<{ separator?: string; link?: ToastLink; text?: string }> = [];
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i]!;
		const next = parts[i + 1];
		if (typeof part === "string" && next !== undefined && typeof next !== "string") {
			groups.push({ separator: part, link: next });
			i++;
		} else if (typeof part === "string") groups.push({ text: part });
		else groups.push({ link: part });
	}
	return (
		<div data-toast-context className="relative z-10 mb-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-micro font-mono text-fg-muted">
			{groups.map((group, index) => (
				<span key={index} className="flex min-w-0 max-w-full items-baseline gap-1">
					{group.separator && <span aria-hidden="true" className="flex-none">{group.separator}</span>}
					{group.text && <span className="min-w-0 truncate">{group.text}</span>}
					{group.link && (
						<button
							type="button"
							{...innerControlPointerProps}
							onClick={(event) => onNavigate(group.link!, event)}
							aria-label={group.link.ariaLabel}
							className="flex min-w-0 max-w-full items-baseline gap-1 rounded-sm text-left text-fg-3 underline decoration-fg-muted/60 underline-offset-2 transition-colors hover:text-fg hover:decoration-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent/60"
						>
							<span className="flex-none">{group.link.lead}</span>
							{group.link.label && <span className="min-w-0 truncate">{group.link.label}</span>}
							{group.link.suffix && <span className="flex-none text-fg-muted">{group.link.suffix}</span>}
						</button>
					)}
				</span>
			))}
		</div>
	);
}

function ToastActions({
	actions,
	tint,
	onRun,
}: {
	actions: ToastAction[];
	tint: { text: string };
	onRun: (action: ToastAction, event: React.MouseEvent) => void;
}) {
	// One row, always: wrapping made the toast a line taller. Only a `shrink`
	// action gives up width, by truncating its own label.
	return (
		<div data-toast-actions className="relative z-10 mt-2.5 flex flex-nowrap items-center gap-1.5">
			{actions.map((action) => (
				<button
					key={action.label}
					type="button"
					{...innerControlPointerProps}
					onClick={(event) => onRun(action, event)}
					aria-label={action.ariaLabel}
					title={action.ariaLabel}
					className={`header-anim inline-flex min-h-7 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium tabular-nums transition-[color,background-color,transform] duration-150 ease-out active:scale-[0.96] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent/60 ${
						action.shrink ? "min-w-0" : "flex-none"
					} ${
						action.emphasis
							? `bg-agent/15 hover:bg-agent/25 ${tint.text}`
							: "text-fg-2 shadow-[inset_0_0_0_1px_rgb(var(--border-default))] hover:bg-fg/5 hover:text-fg"
					}`}
				>
					{action.icon && (
						<span aria-hidden="true" className="flex h-3.5 w-3.5 flex-none items-center justify-center">
							{action.icon}
						</span>
					)}
					<span className="truncate">{action.label}</span>
				</button>
			))}
		</div>
	);
}
