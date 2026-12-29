import { HarnessIcon } from "./HarnessIcon";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { HARNESS_COLUMN } from "./column";
import type { TaskApproval } from "../../shared/task-approvals";
import type { TaskPriority } from "../../shared/types";
import Tooltip from "../components/Tooltip";
import PriorityBadge from "../components/PriorityBadge";
import { TOUCH_TARGET } from "./touch-target";
import { leaveBottom } from "./transcript-scroll";
import { useSteadyOrder } from "./useSteadyOrder";

/** One decision the agent waits on: a parked batch (`approval`), who does its subagents' work (`subagents`), who pays (`payment`) or a question (`question:<id>`). */
export interface DockedDecision {
	key: string;
	label: string;
	card: ReactNode;
	/** Its card needs room to be read before it can be answered: a decision sheet, pictures. */
	tall?: boolean;
	/** A question's own: its tab shows the badge instead of the icon. */
	priority?: TaskPriority;
	/** The number of the task it is about: never cut short on the tab. */
	task?: number;
}

/** The cards that wait elsewhere in the chat, on the dock's one line for them. `urgent`: before the decisions, not after. */
export interface DockedAway {
	count: number;
	urgent: boolean;
	line: ReactNode;
}

/** What does not wait for the user: always last, a closed chip when nothing else is there, opened only by their press. */
export interface DockedAside {
	key: typeof AWAY_TAB | typeof HELD_TAB;
	label: string;
	/** Beside questions with no room for the label: the icon and this. */
	count?: number;
	/** Beside the closed chip, when no decision is there. */
	beside?: string;
	/** The user's press brought its card forward, or put it away. */
	onOpen?: (open: boolean) => void;
	card: ReactNode;
	/** Decisions its card shows: asked for by one of these keys, it opens. */
	holds?: readonly string[];
}

export const APPROVAL_DECISION = "approval";
/** Before the task and the batch of a permission question another task asks: this coordinator's own job. */
export const TASK_APPROVAL_DECISION = "task-approval:";
export const taskApprovalDecision = ({ task, approval }: TaskApproval): string => `${TASK_APPROVAL_DECISION}${task.taskId}:${approval.parkedAt}`;
export const SUBAGENT_SETUP_DECISION = "subagents";
/** Before the id of an own subagent the agent proposed. */
export const KIND_PROPOSAL_DECISION = "subagent-kind:";
export const PAYMENT_DECISION = "payment";
/** "While you were away": news, never a decision that waits. */
export const AWAY_TAB = "away";
/** Questions the task's coordinator answers first: the user may, and need not. */
export const HELD_TAB = "held";
export const questionDecision = (id: string): string => `question:${id}`;

/** With more questions than this the aside keeps to its icon and number at any width. */
const SHORT_ASIDE_FROM = 2;

/** Lets a card focused from the keyboard keep its ring, which `tabindex="-1"` otherwise drops. */
export const REVEAL_FOCUS_ATTR = "data-reveal-focus";

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";

/** A card in the dock, framed in the "needs you" amber with the mockup's 3px amber top edge (the frame alone is faint in light). */
export const DOCKED_CARD = "!border-warning/60 !shadow-[0_10px_28px_rgb(var(--dev3-shadow)/0.14),inset_0_3px_0_rgb(var(--warning)/0.7)]";
/** The card's actions stay in view while its text scrolls under them (the dock is a third of the pane at most, two thirds for a `tall` one). */
export const DOCKED_ACTIONS =
	"sticky bottom-0 z-[1] -mx-4 !-mb-4 px-4 pb-4 pt-2.5 [background:inherit] transition-shadow duration-150 group-data-[covered]/dock:shadow-[0_-10px_14px_-12px_rgb(var(--dev3-shadow)/0.5)]";
/** The small amber line that says what kind of decision a docked card is. */
export const DOCKED_EYEBROW = "text-micro font-semibold uppercase tracking-[0.07em] text-warning-strong";

export function DecisionIcon({ decisionKey, className = "size-3.5" }: { decisionKey: string; className?: string }) {
	return <HarnessIcon name={decisionKey === AWAY_TAB ? "history" : decisionKey === APPROVAL_DECISION || decisionKey.startsWith(TASK_APPROVAL_DECISION) ? "lock-keyhole" : decisionKey === SUBAGENT_SETUP_DECISION || decisionKey.startsWith(KIND_PROPOSAL_DECISION) ? "bot" : decisionKey === PAYMENT_DECISION ? "key" : "askBubble"} className={className} />;
}

const shows = new Map<string, (key: string | null) => boolean>();

/**
 * Brings a waiting decision to the front of its task's dock and focuses its card; with no key, the one already
 * in front. False when that task's dock does not hold it (none on screen, or the decision is inline: expired,
 * or the session is newer), so the caller can look for the card elsewhere.
 */
export function showDecision(taskId: string, key: string | null = null): boolean {
	return shows.get(taskId)?.(key) ?? false;
}

/** Focuses the card itself, never one of its actions: a stray Space or Enter must not run a gated call or pick an answer. */
export function focusDecisionCard(card: HTMLElement): void {
	const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	// The focus first: after the jump it would speak for the jump's own scroll and end it.
	focusCard(card);
	leaveBottom(card);
	card.scrollIntoView?.({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
}

/** The same, where the card already is. */
export function focusCard(card: HTMLElement): void {
	if (!card.hasAttribute("tabindex")) card.tabIndex = -1;
	card.setAttribute(REVEAL_FOCUS_ATTR, "");
	card.focus({ preventScroll: true });
}

/**
 * The stream's one line while something waits on the user (direction C): how many decisions, and where they are.
 * It sits at the end of the turn; a click focuses the dock's card in front, never switching the tab the user chose.
 * `onInView` hears whether any of it is on screen, so nothing floats over it.
 */
export function DecisionMarker({ taskId, count, onInView }: { taskId: string; count: number; onInView?: (inView: boolean) => void }) {
	const t = useT();
	const line = useRef<HTMLParagraphElement>(null);
	useEffect(() => {
		if (!onInView || !line.current || typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver((entries) => onInView(entries[entries.length - 1].isIntersecting));
		observer.observe(line.current);
		return () => {
			observer.disconnect();
			onInView(false);
		};
	}, [onInView]);
	return (
		<p ref={line} data-testid="harness-decision-marker">
			<button
				type="button"
				className={`${FOCUS_RING} flex min-h-9 w-full items-center gap-2.5 rounded-[0.625rem] bg-warning/10 px-3 py-2 text-left text-sm-plus font-semibold text-warning-strong transition-colors hover:bg-warning/15 max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]`}
				onClick={() => showDecision(taskId)}
			>
				<HarnessIcon name="bell" className="size-3.5 shrink-0" />
				<span className="min-w-0 text-pretty">{t.plural("harness.decisionMarker", count)}</span>
				<HarnessIcon name="arrow-down-to-line" className="size-3.5 shrink-0" />
			</button>
		</p>
	);
}

/**
 * The decisions a dev3 conversation waits on, above its composer so none scrolls away: one at a time, a tab
 * each when several wait. Cards that wait out of sight in the chat share it, on one line. Never dismissed and never focused on its own; answering one moves focus to the next,
 * or to the composer when none is left. `aside`, what a coordinator settled or still has, is always last and opens only
 * by the user's press; with no decision left it is one small closed chip. `lead` says what waits in another tab.
 */
export function DecisionDock({ taskId, decisions: ordered, away, aside, lead, onEmpty }: { taskId: string; decisions: readonly DockedDecision[]; away?: DockedAway | null; aside?: DockedAside | null; lead?: ReactNode; onEmpty: () => void }) {
	const t = useT();
	const id = useId();
	const { shown: decisions, hold } = useSteadyOrder(ordered, (decision) => decision.key);
	const [picked, setPicked] = useState<string | null>(null);
	const [focusKey, setFocusKey] = useState<{ key: string } | null>(null);
	// Text scrolled under the pinned buttons: they cast a shadow up, so it reads as more, not as cut off.
	const [covered, setCovered] = useState(false);
	const scroller = useRef<HTMLDivElement>(null);
	const measure = () => {
		const box = scroller.current;
		setCovered(!!box && box.scrollTop + box.clientHeight < box.scrollHeight - 1);
	};
	const focusInside = useRef(false);
	const root = useRef<HTMLElement>(null);
	const keys = decisions.map((decision) => decision.key);
	if (aside) keys.push(aside.key);
	const asideKey = aside?.key;
	const held = useRef(aside?.holds);
	held.current = aside?.holds;
	const active = picked !== null && keys.includes(picked) ? picked : (decisions[0]?.key ?? null);
	const keyList = keys.join("\n");
	useEffect(() => {
		const box = scroller.current;
		if (!box || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(box);
		for (const child of box.children) observer.observe(child);
		return () => observer.disconnect();
	}, [active, keyList]);
	const previous = useRef<{ keys: string[]; active: string | null }>({ keys, active });
	const docked = useRef(keys);
	docked.current = keys;
	const asideNow = useRef(asideKey);
	asideNow.current = asideKey;
	const front = useRef(active);
	front.current = active;

	// The one in front stays there: a decision that arrives later never swaps the panel under the pointer.
	useLayoutEffect(() => {
		if (active !== picked) setPicked(active);
	}, [active, picked]);

	// Back at the window, the most important one is in front: only then does it take the place of what stood there.
	useEffect(() => {
		const back = () => {
			const box = root.current;
			if (document.visibilityState === "hidden" || !box || box.matches(":hover") || box.contains(document.activeElement)) return;
			// An opened aside stays: closing what they were reading would lose it.
			setPicked((before) => (before !== null && before === asideNow.current ? before : null));
		};
		window.addEventListener("focus", back);
		return () => window.removeEventListener("focus", back);
	}, []);

	useEffect(() => {
		shows.set(taskId, (asked) => {
			const wanted = asked ?? front.current;
			const key = wanted !== null && asideNow.current && held.current?.includes(wanted) ? asideNow.current : wanted;
			if (key === null || !docked.current.includes(key)) return false;
			setPicked(key);
			setFocusKey({ key });
			return true;
		});
		return () => {
			shows.delete(taskId);
		};
	}, [taskId]);

	// With many open, the tabs scroll sideways: the one in front is never the one out of sight.
	useLayoutEffect(() => {
		if (active) root.current?.querySelector<HTMLElement>(`[data-decision-tab="${CSS.escape(active)}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
	}, [active]);

	useLayoutEffect(() => {
		if (!focusKey) return;
		const card = root.current?.querySelector<HTMLElement>(`[data-decision-panel="${CSS.escape(focusKey.key)}"] > *`);
		if (card) focusDecisionCard(card);
		setFocusKey(null);
	}, [focusKey]);

	// The decision the user was on is gone (answered, run or declined): carry focus on instead of dropping it.
	useLayoutEffect(() => {
		const before = previous.current;
		previous.current = { keys, active };
		// With no decision left, closing the aside can take its chip away: that is the last thing here.
		if (!focusInside.current || !(before.active ? !keys.includes(before.active) : before.keys.some((key) => !keys.includes(key)))) return;
		const lost = !document.activeElement || document.activeElement === document.body || !root.current?.contains(document.activeElement);
		if (!lost) return;
		focusInside.current = false;
		if (active) setFocusKey({ key: active });
		else onEmpty();
	});

	const asideOpen = !!aside && active === aside.key;
	const heard = useRef(aside?.onOpen);
	heard.current = aside?.onOpen ?? heard.current;
	useEffect(() => {
		if (!asideOpen) return;
		heard.current?.(true);
		return () => heard.current?.(false);
	}, [asideOpen]);

	if (decisions.length === 0 && !away && !aside && !lead) return null;
	const tabs = [...decisions, ...(aside ? [{ ...aside, priority: undefined, task: undefined }] : [])];
	const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
		const last = tabs.length - 1;
		const to = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + last) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? last : -1;
		if (to < 0) return;
		event.preventDefault();
		const next = tabs[to];
		setPicked(next.key);
		root.current?.querySelector<HTMLElement>(`[data-decision-tab="${CSS.escape(next.key)}"]`)?.focus();
	};
	const tabbed = decisions.length > 0 && tabs.length > 1;
	const tab = (index: number) => {
		const decision = tabs[index];
		const selected = decision.key === active;
		const short = decision.key === asideKey && aside?.count !== undefined;
		const button = (
			<button
				key={decision.key}
				type="button"
				role="tab"
				id={`${id}-tab-${index}`}
				aria-selected={selected}
				aria-controls={`${id}-panel-${index}`}
				tabIndex={selected ? 0 : -1}
				data-decision-tab={decision.key}
				className={`${FOCUS_RING} ${decision.key === asideKey || decision.key === APPROVAL_DECISION ? "shrink-0" : `${aside ? "min-w-20" : "min-w-28"} max-w-72`} flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors ${decision.key === asideKey ? `bg-raised ${selected ? "border-edge-active font-medium text-fg" : "border-edge text-fg-2 hover:border-edge-active hover:text-fg"}` : selected ? "border-warning/60 bg-warning/10 font-medium text-warning-strong" : "border-edge text-fg-2 hover:border-edge-active hover:text-fg"}`}
				onClick={() => setPicked(decision.key)}
				onKeyDown={(event) => onTabKey(event, index)}
			>
				{decision.priority ? <PriorityBadge priority={decision.priority} /> : <DecisionIcon decisionKey={decision.key} className="size-3.5 shrink-0" />}
				{decision.task !== undefined && <span className="shrink-0">#{decision.task}</span>}
				{short && <span className={`tabular-nums ${decisions.length > SHORT_ASIDE_FROM ? "" : "[@container(min-width:46rem)]:hidden"}`} aria-hidden>{aside?.count || null}</span>}
				<span className={short ? (decisions.length > SHORT_ASIDE_FROM ? "sr-only" : "min-w-0 truncate [@container(max-width:45.99rem)]:sr-only") : "min-w-0 truncate"}>{decision.label}</span>
			</button>
		);
		return short ? <Tooltip key={decision.key} content={decision.label} placement="top">{button}</Tooltip> : button;
	};
	const waiting = decisions.length + (away?.count ?? 0);
	const height = (active !== null && active === asideKey) || decisions.find((decision) => decision.key === active)?.tall ? "max-h-[65%]" : away ? "max-h-[calc(33%+3.5rem)]" : "max-h-[33%]";
	return (
		<section
			ref={root}
			aria-label={t("harness.dockTitle")}
			data-testid="harness-decision-dock"
			data-chat-edge="line"
			{...hold}
			className={`${HARNESS_COLUMN} flex ${height} min-h-0 shrink-0 flex-col gap-2 pb-2 pt-3`}
			onFocus={() => {
				focusInside.current = true;
			}}
			onBlur={(event) => {
				const to = event.relatedTarget as Node | null;
				if (to) {
					if (!root.current?.contains(to)) focusInside.current = false;
					return;
				}
				// Nowhere: a click on plain text, or the focused card going away. Only a removed card is gone by now.
				const from = event.target;
				queueMicrotask(() => {
					if (from.isConnected) focusInside.current = false;
				});
			}}
		>
			{away?.urgent && away.line}
			{(tabs.length > 0 || lead) && <>
			{decisions.length === 0 ? (
				<div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5">
				{lead}
				{aside && <button type="button" aria-expanded={active === aside.key} className={`${FOCUS_RING} ${TOUCH_TARGET} flex w-fit shrink-0 items-center gap-1.5 rounded-full border border-edge px-2.5 py-0.5 text-xs text-fg-2 transition-colors hover:border-edge-active hover:text-fg`} onClick={() => setPicked(active === aside.key ? null : aside.key)} data-testid={`${aside.key}-chip`}>
					<DecisionIcon decisionKey={aside.key} className="size-3.5 shrink-0" />
					{aside.label}
					<HarnessIcon name="chevron-right" className={`size-3 transition-transform duration-150 ${active === aside.key ? "rotate-90" : ""}`} />
				</button>}
				{aside?.beside && active !== aside.key && <span className="min-w-0 flex-1 truncate text-sm text-fg-2 max-sm:line-clamp-2 max-sm:basis-full max-sm:whitespace-normal" data-testid={`${aside.key}-newest`}>{aside.beside}</span>}
				</div>
			) : (
			<div className="flex min-w-0 shrink-0 items-center gap-3 [container-type:inline-size]">
				<h3 className="flex shrink-0 items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.07em] text-warning-strong">
					<HarnessIcon name="list-checks" className="size-3.5 shrink-0" />
					{waiting > 1 ? t("harness.dockTitleCount", { count: String(waiting) }) : t("harness.dockTitle")}
				</h3>
				{tabbed && (
					<div role="tablist" aria-label={t("harness.dockTitle")} className="-m-0.5 flex min-w-0 gap-1.5 p-0.5">
						<div role="presentation" className="-m-0.5 flex min-w-0 gap-1.5 overflow-x-auto p-0.5 [scrollbar-width:none]">{decisions.map((_, index) => tab(index))}</div>
						{/* Outside what scrolls: always in sight, and never over a question. */}
						{aside && tab(tabs.length - 1)}
					</div>
				)}
				{lead}
				<span className={`hidden min-w-0 shrink text-xs text-fg-2 ${aside ? "[@container(min-width:60rem)]:inline" : "[@container(min-width:38rem)]:inline"}`} data-testid="harness-dock-hint">
					{t("harness.dockHint")}
				</span>
			</div>
			)}
			<div ref={scroller} onScroll={measure} data-covered={covered || undefined} className={`group/dock min-h-0 scroll-pb-[4.5rem] overflow-y-auto rounded-[16px] ${asideOpen && covered ? "[mask-image:linear-gradient(to_bottom,black_calc(100%-2rem),transparent)]" : ""}`} data-testid="harness-dock-scroll">
			{tabs.map((decision, index) => (
				<div
					key={decision.key}
					data-decision-panel={decision.key}
					hidden={decision.key !== active}
					{...(tabbed ? { role: "tabpanel", id: `${id}-panel-${index}`, "aria-labelledby": `${id}-tab-${index}` } : {})}
				>
					{decision.card}
				</div>
			))}
			</div>
			</>}
			{away && !away.urgent && away.line}
		</section>
	);
}
