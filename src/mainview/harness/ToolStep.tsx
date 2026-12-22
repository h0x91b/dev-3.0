import { HarnessIcon } from "./HarnessIcon";
import { createContext, type ReactNode, useContext, useId, useState } from "react";
import { useLocale, useT } from "../i18n";
import { HARNESS_FIT } from "./column";
import { InToolStepContext, OpenToolsContext, type ToolState } from "./HarnessBlocks";
import { ItemScopeContext, itemPanelId, messageIdOf, scopedItemId, useFrontItem } from "./item-tabs";
import { formatDuration } from "./tool-outcome";
import { TOUCH_TARGET } from "./touch-target";
import "./tool-step.css";

/** Status dots past this many say nothing more than the count beside them. */
const MAX_DOTS = 12;

const DOT_CLASS: Record<ToolState, string> = {
	done: "bg-success",
	failed: "bg-danger",
	running: "bg-accent motion-safe:animate-pulse",
	unfinished: "ring-1 ring-inset ring-fg-muted",
	"not-run": "ring-1 ring-inset ring-fg-muted",
	waiting: "bg-warning",
	aborted: "bg-fg-muted",
};

/** Failed calls a later call of their turn redid and that worked (`fixedCalls`), held by the view: "1 failed, then fixed". */
export const FixedToolsContext = createContext<ReadonlySet<string>>(new Set());

/** A reader's own open or closed choice for a tool step; the newest choice among a step's calls wins. */
export interface ToolStepChoice {
	open: boolean;
	order: number;
}

/**
 * The reader's choices by scoped call id, held by the view: a step remounts when its live message is stored or joins
 * the step before it, and the choice must outlive that, as `OpenTools` does for a row.
 */
export interface ToolStepChoices {
	choices: ReadonlyMap<string, ToolStepChoice>;
	choose: (itemIds: readonly string[], open: boolean) => void;
}
export const ToolStepChoicesContext = createContext<ToolStepChoices | null>(null);

export function chosenOpen(choices: ReadonlyMap<string, ToolStepChoice>, itemIds: readonly string[]): boolean | null {
	let newest: ToolStepChoice | undefined;
	for (const id of itemIds) {
		const choice = choices.get(id);
		if (choice && (!newest || choice.order > newest.order)) newest = choice;
	}
	return newest?.open ?? null;
}

export interface ToolGroupCall {
	id: string;
	state: ToolState;
	/** The agent reads a summary of its result instead (H10c): a folded step still says so. */
	summarized?: boolean;
	durationMs?: number;
	/** Its message's item scope, when the step spans several messages; the surrounding scope otherwise. */
	scope?: string | null;
	/** Which of the step's messages it came from: each is one parallel batch. */
	batch?: number;
	node: ReactNode;
}

/**
 * Consecutive tool calls of one step (direction C), in one frame of flat rows. From two calls up a header sums
 * the step up, "4 tool calls · 1 failed, then fixed · 6.2s", and folds it: open while a call needs a look (running,
 * waiting, failed and not redone, cut short, held back), is open inline, holds the focus or is the dock tab in
 * front. A step whose calls all worked folds the moment the last one ends, even while its turn goes on; a new call
 * reopens it. A lone call gets the frame without the header, through this same element: when a second call joins,
 * the first row keeps its parent and its focus. Folded rows stay mounted, so an open dock tab keeps following.
 */
export function ToolStep({ calls, taskId }: { calls: readonly ToolGroupCall[]; taskId: string }) {
	const t = useT();
	const [locale] = useLocale();
	const bodyId = useId();
	const scope = useContext(ItemScopeContext);
	const shared = useContext(OpenToolsContext);
	const fixedIds = useContext(FixedToolsContext);
	const front = useFrontItem(taskId);
	const held = useContext(ToolStepChoicesContext);
	const [ownChoice, setOwnChoice] = useState<boolean | null>(null);
	// Folding hides the rows: a step never folds by itself from under the keyboard's focus.
	const [focusInside, setFocusInside] = useState(false);
	const grouped = calls.length > 1;
	const failed = calls.filter((call) => call.state === "failed");
	const fixed = failed.filter((call) => fixedIds.has(call.id)).length;
	const running = calls.filter((call) => call.state === "running").length;
	const waiting = calls.filter((call) => call.state === "waiting").length;
	const aborted = calls.filter((call) => call.state === "aborted").length;
	const summarized = calls.filter((call) => call.summarized).length;
	const needsLook = calls.some((call) => call.state !== "done" && !(call.state === "failed" && fixedIds.has(call.id)));
	const itemOf = (call: ToolGroupCall) => scopedItemId(call.scope === undefined ? scope : call.scope, call.id);
	const openInline = shared !== null && calls.some((call) => shared.open.has(itemOf(call)));
	const inFront = front !== null && calls.some((call) => itemPanelId(taskId, itemOf(call)) === front);
	const itemIds = calls.map(itemOf);
	const chosen = held ? chosenOpen(held.choices, itemIds) : ownChoice;
	const open = !grouped || (chosen ?? (needsLook || openInline || inFront || focusInside));
	const choose = (next: boolean) => (held ? held.choose(itemIds, next) : setOwnChoice(next));
	// pi runs one message's calls in parallel and its messages one after another: each batch took its longest call.
	const longest = new Map<number, number>();
	for (const call of calls) if (call.durationMs !== undefined) longest.set(call.batch ?? 0, Math.max(longest.get(call.batch ?? 0) ?? 0, call.durationMs));
	const took = running === 0 && waiting === 0 && longest.size > 0 ? formatDuration([...longest.values()].reduce((sum, ms) => sum + ms, 0), locale) : null;
	const failedPart =
		failed.length === 0
			? []
			: fixed === failed.length
				? [t.plural("harness.toolGroupFailedFixed", failed.length)]
				: [t.plural("harness.toolGroupFailed", failed.length), ...(fixed ? [t.plural("harness.toolGroupFixed", fixed)] : [])];
	const summary = [
		t.plural("harness.toolGroupCalls", calls.length),
		...failedPart,
		...(running ? [t.plural("harness.toolGroupRunning", running)] : []),
		...(waiting ? [t.plural("harness.toolGroupWaiting", waiting)] : []),
		...(aborted ? [t.plural("harness.toolGroupAborted", aborted)] : []),
		...(summarized ? [t.plural("harness.toolGroupSummarized", summarized)] : []),
		...(took ? [took] : []),
	].join(" · ");
	return (
		<div
			className={`harness-tools ${HARNESS_FIT} rounded-[0.625rem] bg-raised/60 shadow-[0_0_0_1px_rgb(var(--border-default)/0.5)]`}
			data-testid={grouped ? "harness-tool-group" : "harness-tool-step"}
			data-open={(grouped && open) || undefined}
		>
			{grouped && <button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => choose(!open)}
				className={`flex min-h-8 w-full min-w-0 items-center gap-2.5 rounded-[0.625rem] px-3 py-1.5 text-left text-sm-plus transition-colors hover:bg-raised-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${TOUCH_TARGET}`}
				data-testid="harness-tool-group-toggle"
			>
				<span aria-hidden="true" className="flex shrink-0 items-center gap-[3px]">
					{calls.slice(0, MAX_DOTS).map((call, index) => (
						<span key={index} className={`size-[7px] rounded-full ${DOT_CLASS[call.state]}`} />
					))}
				</span>
				<span className="min-w-0 truncate font-semibold tabular-nums text-fg">{summary}</span>
				<HarnessIcon name="list-collapse" className={`ml-auto size-3.5 shrink-0 text-fg-3 ${open ? "[&>path:nth-child(-n+2)]:rotate-90" : ""}`} />
			</button>}
			{/* No display class while hidden: Tailwind's `flex` would override the attribute. */}
			<div
				id={bodyId}
				hidden={!open}
				className={open ? `flex flex-col px-1 ${grouped ? "harness-tool-calls border-t border-edge/30 pb-1" : "py-0.5"}` : undefined}
				data-testid={grouped ? "harness-tool-group-body" : undefined}
				data-call-entries={calls.map((call) => messageIdOf(call.scope)).join(" ")}
				onFocus={() => setFocusInside(true)}
				onBlur={(event) => {
					if (!event.currentTarget.contains(event.relatedTarget)) setFocusInside(false);
				}}
			>
				<InToolStepContext.Provider value={true}>{calls.map((call) => call.node)}</InToolStepContext.Provider>
			</div>
		</div>
	);
}
