import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { HARNESS_COLUMN } from "./column";

/** One decision the agent waits on: a parked batch (`approval`) or a question (`question:<call id>`). */
export interface DockedDecision {
	key: string;
	label: string;
	card: ReactNode;
}

export const APPROVAL_DECISION = "approval";
export const questionDecision = (toolCallId: string): string => `question:${toolCallId}`;

/** Lets a card focused from the keyboard keep its ring, which `tabindex="-1"` otherwise drops. */
export const REVEAL_FOCUS_ATTR = "data-reveal-focus";

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";

/** A card in the dock, framed in the "needs you" amber with the mockup's 3px amber top edge (the frame alone is faint in light). */
export const DOCKED_CARD = "!border-warning/60 !shadow-[0_10px_28px_rgb(var(--dev3-shadow)/0.14),inset_0_3px_0_rgb(var(--warning)/0.7)]";
/** The card's actions stay in view while its text scrolls under them (the dock is a third of the pane at most). */
export const DOCKED_ACTIONS =
	"sticky bottom-0 z-[1] -mx-4 !-mb-4 px-4 pb-4 pt-2.5 [background:inherit] transition-shadow duration-150 group-data-[covered]/dock:shadow-[0_-10px_14px_-12px_rgb(var(--dev3-shadow)/0.5)]";
/** The small amber line that says what kind of decision a docked card is. */
export const DOCKED_EYEBROW = "text-micro font-semibold uppercase tracking-[0.07em] text-warning-strong";

function ShieldIcon({ className = "size-3.5" }: { className?: string }) {
	return (
		<svg viewBox="0 0 16 16" aria-hidden="true" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
			<path d="M8 1.75 2.75 3.75v4c0 3.1 2.2 5.4 5.25 6.5 3.05-1.1 5.25-3.4 5.25-6.5v-4L8 1.75Z" />
		</svg>
	);
}

function AskIcon({ className = "size-3.5" }: { className?: string }) {
	return (
		<svg viewBox="0 0 16 16" aria-hidden="true" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
			<circle cx="8" cy="8" r="6.25" />
			<path d="M6.25 6.25a1.75 1.75 0 1 1 2.6 1.53c-.5.28-.85.62-.85 1.22v.25" />
			<path d="M8 11.4v.1" strokeWidth="1.8" />
		</svg>
	);
}

/** The icon for a decision: a shield for an approval, a question mark for a question. */
export function DecisionIcon({ decisionKey, className }: { decisionKey: string; className?: string }) {
	return decisionKey === APPROVAL_DECISION ? <ShieldIcon className={className} /> : <AskIcon className={className} />;
}

function InboxIcon() {
	return (
		<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
			<path d="M2 9.5 3.6 3.6a1 1 0 0 1 1-.85h6.8a1 1 0 0 1 1 .85L14 9.5v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-3Z" />
			<path d="M2 9.5h3.25l.75 1.5h4l.75-1.5H14" />
		</svg>
	);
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
	card.scrollIntoView?.({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
	if (!card.hasAttribute("tabindex")) card.tabIndex = -1;
	card.setAttribute(REVEAL_FOCUS_ATTR, "");
	card.focus({ preventScroll: true });
}

/**
 * The stream's one line while the agent waits on the user (direction C): how many decisions, and where they are.
 * It sits at the end of the turn; a click focuses the dock's card in front, never switching the tab the user chose.
 */
export function DecisionMarker({ taskId, count }: { taskId: string; count: number }) {
	const t = useT();
	return (
		<p data-testid="harness-decision-marker">
			<button
				type="button"
				className={`${FOCUS_RING} flex min-h-9 w-full items-center gap-2.5 rounded-[0.625rem] bg-warning/10 px-3 py-2 text-left text-sm-plus font-semibold text-warning-strong transition-colors hover:bg-warning/15 max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]`}
				onClick={() => showDecision(taskId)}
			>
				<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
					<path d="M2 9.5l1.8-6h8.4l1.8 6v3.5H2z" />
					<path d="M2 9.5h3.5l1 1.5h3l1-1.5H14" />
				</svg>
				<span className="min-w-0 text-pretty">{t.plural("harness.decisionMarker", count)}</span>
				<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
					<path d="M8 3v10M4 9l4 4 4-4" />
				</svg>
			</button>
		</p>
	);
}

/**
 * The decisions a dev3 conversation waits on, above its composer so none scrolls away: one at a time, a tab
 * each when two wait. Never dismissed and never focused on its own; answering one moves focus to the next,
 * or to the composer when none is left.
 */
export function DecisionDock({ taskId, decisions, onEmpty }: { taskId: string; decisions: readonly DockedDecision[]; onEmpty: () => void }) {
	const t = useT();
	const id = useId();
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
	const active = picked !== null && keys.includes(picked) ? picked : (keys[0] ?? null);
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
	const front = useRef(active);
	front.current = active;

	// The one in front stays there: a decision that arrives later never swaps the panel under the pointer.
	useLayoutEffect(() => {
		if (active !== picked) setPicked(active);
	}, [active, picked]);

	useEffect(() => {
		shows.set(taskId, (asked) => {
			const key = asked ?? front.current;
			if (key === null || !docked.current.includes(key)) return false;
			setPicked(key);
			setFocusKey({ key });
			return true;
		});
		return () => {
			shows.delete(taskId);
		};
	}, [taskId]);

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
		if (!focusInside.current || !before.active || keys.includes(before.active)) return;
		const lost = !document.activeElement || document.activeElement === document.body || !root.current?.contains(document.activeElement);
		if (!lost) return;
		focusInside.current = false;
		if (active) setFocusKey({ key: active });
		else onEmpty();
	});

	if (decisions.length === 0) return null;
	const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
		const last = decisions.length - 1;
		const to = event.key === "ArrowRight" ? (index + 1) % decisions.length : event.key === "ArrowLeft" ? (index + last) % decisions.length : event.key === "Home" ? 0 : event.key === "End" ? last : -1;
		if (to < 0) return;
		event.preventDefault();
		const next = decisions[to];
		setPicked(next.key);
		root.current?.querySelector<HTMLElement>(`[data-decision-tab="${CSS.escape(next.key)}"]`)?.focus();
	};
	const tabbed = decisions.length > 1;
	return (
		<section
			ref={root}
			aria-label={t("harness.dockTitle")}
			data-testid="harness-decision-dock"
			className={`${HARNESS_COLUMN} flex max-h-[33%] min-h-0 shrink-0 flex-col gap-2 pb-2 pt-3`}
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
			<div className="flex min-w-0 shrink-0 items-center gap-3 [container-type:inline-size]">
				<h3 className="flex shrink-0 items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.07em] text-warning-strong">
					<InboxIcon />
					{tabbed ? t("harness.dockTitleCount", { count: String(decisions.length) }) : t("harness.dockTitle")}
				</h3>
				{tabbed && (
					<div role="tablist" aria-label={t("harness.dockTitle")} className="flex min-w-0 gap-1.5">
						{decisions.map((decision, index) => {
							const selected = decision.key === active;
							return (
								<button
									key={decision.key}
									type="button"
									role="tab"
									id={`${id}-tab-${index}`}
									aria-selected={selected}
									aria-controls={`${id}-panel-${index}`}
									tabIndex={selected ? 0 : -1}
									data-decision-tab={decision.key}
									className={`${FOCUS_RING} ${decision.key === APPROVAL_DECISION ? "shrink-0" : "min-w-0"} flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors ${selected ? "border-warning/60 bg-warning/10 font-medium text-warning-strong" : "border-edge text-fg-2 hover:border-edge-active hover:text-fg"}`}
									onClick={() => setPicked(decision.key)}
									onKeyDown={(event) => onTabKey(event, index)}
								>
									<DecisionIcon decisionKey={decision.key} className="size-3.5 shrink-0" />
									<span className="min-w-0 truncate">{decision.label}</span>
								</button>
							);
						})}
					</div>
				)}
				<span className="hidden min-w-0 shrink text-xs text-fg-2 [@container(min-width:38rem)]:inline" data-testid="harness-dock-hint">
					{t("harness.dockHint")}
				</span>
			</div>
			<div ref={scroller} onScroll={measure} data-covered={covered || undefined} className="group/dock min-h-0 scroll-pb-[4.5rem] overflow-y-auto rounded-[16px]" data-testid="harness-dock-scroll">
			{decisions.map((decision, index) => (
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
		</section>
	);
}
