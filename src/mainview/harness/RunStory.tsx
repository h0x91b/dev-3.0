import { createContext, memo, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { visibleBidi } from "../../shared/visible-text";
import { HarnessReplyMarkdown } from "../components/pr-review/markdown";
import { ToolCardChain } from "../harness-slots/tool-renderers";
import { useLocale, useT } from "../i18n";
import { HarnessIcon } from "./HarnessIcon";
import { Elapsed, InToolStepContext, type PinnedTool, PinnedToolContext, type ToolCardProps } from "./HarnessBlocks";
import { ItemScopeContext, messageIdOf, scopedItemId } from "./item-tabs";
import { type CallKind, callKind, callTarget, changeStat, firstSentence, leadKind, staysInSight, tally } from "./run-steps";
import { formatDuration } from "./tool-outcome";
import { TOUCH_TARGET } from "./touch-target";
import "./run-story.css";

/** Steps a run shows when it opens; the ones before them are "7 earlier steps". */
const KEPT_STEPS = 5;

/** Failed calls a later call of their turn redid and that worked (`fixedCalls`), held by the view: "Failed, then fixed". */
export const FixedToolsContext = createContext<ReadonlySet<string>>(new Set());

/** A reader's own open or closed choice; the newest choice among the ids it was made for wins. */
export interface StepChoice {
	open: boolean;
	order: number;
}

/**
 * The reader's choices by scoped call id, held by the view: a run remounts when its live message is stored or joins
 * the run before it, and the choice must outlive that, as `OpenTools` does for a row.
 */
export interface StepChoices {
	choices: ReadonlyMap<string, StepChoice>;
	choose: (itemIds: readonly string[], open: boolean) => void;
}
export const StepChoicesContext = createContext<StepChoices | null>(null);

/** What is chosen for a run or a file rather than a step hangs on the same call ids, with one of these at the end. */
const EARLIER = "::earlier";
const FILE = "::file";
export const CHOICE_SUFFIX = /::(?:earlier|file)$/;

function chosenOpen(choices: ReadonlyMap<string, StepChoice> | undefined, itemIds: readonly string[], suffix = ""): boolean | null {
	let newest: StepChoice | undefined;
	for (const id of itemIds) {
		const choice = choices?.get(id + suffix);
		if (choice && (!newest || choice.order > newest.order)) newest = choice;
	}
	return newest?.open ?? null;
}

/** Whether the view follows the newest message, and what its runs show: a line goes only once it is out of view. */
export interface StoryPlace {
	following: () => boolean;
	/** Steps with a line, and calls with one of their own. They keep it when the live turn's rows are stored. */
	shown: Set<string>;
}
export const StoryPlaceContext = createContext<StoryPlace | null>(null);

export interface StepThought {
	text: string;
	redacted?: boolean;
	shortened?: boolean;
	/** Still being written. */
	writing: boolean;
	durationMs?: number;
}

export interface StepCall extends ToolCardProps {
	scope: string | null;
}

export interface RunStep {
	/** The reader's choice for it hangs on these: its thought's id, then its calls'. */
	ids: string[];
	/** The message it begins in; empty while its turn streams. */
	entryId: string;
	thought?: StepThought;
	calls: StepCall[];
}

const KIND_ICON = {
	edit: "file-pen-line",
	test: "flask-conical",
	check: "list-checks",
	subagent: "bot",
	job: "play",
	background: "timer",
	git: "git-branch",
	search: "search",
	read: "book-open",
	command: "terminal",
	other: "play",
} as const satisfies Record<CallKind, Parameters<typeof HarnessIcon>[0]["name"]>;

/** "Edited 2 files, read 3 files, searched once": what calls did, in words. */
function useWords(): (calls: readonly StepCall[]) => string {
	const t = useT();
	return (calls) => {
		const { counts, tool } = tally(calls);
		const said = counts.map(({ kind, count }) => {
			switch (kind) {
				case "edit": return t.plural("harness.storyEdited", count);
				case "read": return t.plural("harness.storyRead", count);
				case "search": return t.plural("harness.storySearched", count);
				case "test": return t.plural("harness.storyTested", count);
				case "check": return t.plural("harness.storyChecked", count);
				case "git": return t.plural("harness.storyGit", count);
				case "command": return t.plural("harness.storyRan", count);
				case "job": return t.plural("harness.storyJob", count);
				case "subagent": return t.plural("harness.storySubagent", count);
				default: return tool ? t.plural("harness.storyUsed", count, { tool: visibleBidi(tool) }) : t.plural("harness.storyOther", count);
			}
		});
		const words = said.join(", ");
		return words.charAt(0).toLocaleUpperCase() + words.slice(1);
	};
}

/** How long the steps took, or null when one of them has no time on record: never less than it was. */
function tookMs(steps: readonly RunStep[]): number | null {
	let total = 0;
	for (const { thought, calls } of steps) {
		if (thought && !thought.redacted && thought.durationMs === undefined) return null;
		if (calls.some((call) => call.result?.durationMs === undefined)) return null;
		// The calls of one message run side by side.
		total += (thought?.durationMs ?? 0) + Math.max(0, ...calls.map((call) => call.result?.durationMs ?? 0));
	}
	return total;
}

interface FileSum {
	added: number;
	removed: number;
	partial: boolean;
	count: number;
	path: string;
	open: boolean;
	ids: string[];
}

const itemOf = (call: StepCall): string => scopedItemId(call.scope, call.id);
const stepKey = (step: RunStep, index: number): string => step.calls[0]?.id ?? step.ids[0] ?? String(index);
const callKey = (call: StepCall): string => `call:${call.id}`;

/** Changes that worked, by file: several of one file are one line, at the first of them. */
function fileSums(steps: readonly RunStep[], choices: ReadonlyMap<string, StepChoice> | undefined): Map<StepCall, FileSum | "summed"> {
	const byPath = new Map<string, StepCall[]>();
	for (const { calls } of steps)
		for (const call of calls) {
			if (call.state !== "done" || callKind(call) !== "edit" || typeof call.args.path !== "string") continue;
			const same = byPath.get(call.args.path);
			if (same) same.push(call);
			else byPath.set(call.args.path, [call]);
		}
	const sums = new Map<StepCall, FileSum | "summed">();
	for (const [path, calls] of byPath) {
		if (calls.length < 2) continue;
		const ids = calls.map(itemOf);
		const sum: FileSum = { added: 0, removed: 0, partial: false, count: calls.length, path, open: chosenOpen(choices, ids, FILE) === true, ids };
		for (const call of calls) {
			const stat = changeStat(call);
			sum.added += stat?.added ?? 0;
			sum.removed += stat?.removed ?? 0;
			sum.partial ||= !stat || stat.partial;
		}
		calls.forEach((call, index) => {
			if (index === 0) sums.set(call, sum);
			else if (!sum.open) sums.set(call, "summed");
		});
	}
	return sums;
}

const sameSum = (a: FileSum | "summed" | undefined, b: FileSum | "summed" | undefined): boolean =>
	a === b || (typeof a === "object" && typeof b === "object" && a.added === b.added && a.removed === b.removed && a.partial === b.partial && a.count === b.count && a.open === b.open && a.path === b.path);

function sameFields<T extends object>(a: T | undefined, b: T | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	const keys = Object.keys({ ...a, ...b }) as (keyof T)[];
	return keys.every((key) => a[key] === b[key]);
}

interface StepRowProps {
	step: RunStep;
	/** Rolled into the counter: only its calls that stay in sight show. */
	rolled: boolean;
	open: boolean;
	/** Its turn still works on it. */
	working: boolean;
	stepKey: string;
	/** Calls that had a line of their own before, by place: one keeps it whatever becomes of the call. */
	held: string;
	sums: readonly (FileSum | "summed" | undefined)[];
	fixed: string;
	choose: (itemIds: readonly string[], open: boolean) => void;
	projectId: string;
	taskId: string;
}

const sameRow = (a: StepRowProps, b: StepRowProps): boolean =>
	a.stepKey === b.stepKey && a.rolled === b.rolled && a.open === b.open && a.working === b.working && a.held === b.held && a.fixed === b.fixed && a.choose === b.choose && a.taskId === b.taskId && a.projectId === b.projectId
	&& a.step.entryId === b.step.entryId && a.step.ids.length === b.step.ids.length && a.step.ids.every((id, at) => id === b.step.ids[at])
	&& sameFields(a.step.thought, b.step.thought)
	&& a.step.calls.length === b.step.calls.length && a.step.calls.every((call, at) => sameFields(call, b.step.calls[at]))
	&& a.sums.every((sum, at) => sameSum(sum, b.sums[at]));

const Chevron = ({ className }: { className: string }) => <HarnessIcon name="chevron-right" className={`size-3 shrink-0 text-fg-3 transition-transform motion-reduce:transition-none ${className}`} />;

/** Several changes of one file on one line; it opens to each of them, where it was made. */
function FileLine({ sum, choose }: { sum: FileSum; choose: StepRowProps["choose"] }) {
	const t = useT();
	return (
		<button
			type="button"
			aria-expanded={sum.open}
			onClick={() => choose(sum.ids.map((id) => id + FILE), !sum.open)}
			className={`grid min-h-7 w-full min-w-0 grid-cols-[1rem_minmax(0,1fr)_auto_0.875rem] items-center gap-2.5 rounded-md px-2 py-1 text-start text-sm-plus transition-colors hover:bg-raised-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${TOUCH_TARGET}`}
			data-testid="harness-file-sum"
		>
			<HarnessIcon name="file-pen-line" className="size-3.5 text-accent" />
			<span className="min-w-0 truncate font-mono text-fg">{visibleBidi(sum.path)}</span>
			<span className="whitespace-nowrap text-xs tabular-nums text-fg-3">
				<span className="font-mono"><span className="text-success">+{sum.added}</span> <span className="text-danger">−{sum.removed}</span>{sum.partial && <span title={t("harness.diffPartial")}> …</span>}</span>
				{" · "}{t.plural("harness.storyEdits", sum.count)}
			</span>
			<Chevron className={sum.open ? "rotate-90" : ""} />
		</button>
	);
}

const StepRow = memo(function StepRow({ step, stepKey, rolled, open, working, held, sums, fixed, choose, projectId, taskId }: StepRowProps) {
	const t = useT();
	const [locale] = useLocale();
	const words = useWords();
	const bodyId = useId();
	const { thought, calls } = step;
	const heldAt = new Set(held.split(" "));
	const fixedIds = new Set(fixed.split("\n"));
	const pinnedCalls = calls.map((call, at) => sums[at] !== "summed" && (staysInSight(call) || heldAt.has(String(at))));
	const sentence = thought && !thought.redacted ? firstSentence(thought.text, thought.writing) : null;
	const kind = leadKind(calls);
	const did = calls.length > 0 ? words(calls) : null;
	const line = sentence ? visibleBidi(sentence) : (did ?? (thought?.redacted ? t("harness.thinkingHidden") : thought?.writing ? t("harness.thinking") : t("harness.thought")));
	// What runs now takes the place of what the step was about: same line, same height.
	const runs = calls.filter((call, at) => call.state === "running" && !pinnedCalls[at]);
	const about = [...new Set(calls.filter((_, at) => !pinnedCalls[at]).map(callTarget))].join(", ");
	const summarized = calls.filter((call) => !call.dropped && call.result?.contextReplacement !== undefined).length;
	const pin = (call: StepCall): PinnedTool => {
		const settled = call.state === "failed" && fixedIds.has(call.id);
		const own = callKind(call);
		return {
			icon: settled ? "triangle-alert" : call.state === "done" ? KIND_ICON[own] : null,
			label: call.state === "failed" ? t(settled ? "harness.storyFailedFixed" : "harness.storyFailed") : null,
			settled,
		};
	};
	return (
		<div className="min-w-0" data-testid="harness-step" data-step-key={stepKey} data-rolled={rolled || undefined} data-open={open || undefined}>
			<div hidden={rolled} data-step-entry={step.entryId}>
				<button
					type="button"
					aria-expanded={open}
					aria-controls={bodyId}
					onClick={() => choose(step.ids, !open)}
					className={`harness-step-line group/step flex w-full min-w-0 items-center gap-2.5 rounded-md py-0.5 pe-2 ps-0.5 text-start transition-colors hover:bg-raised-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${TOUCH_TARGET}`}
					data-testid="harness-step-toggle"
				>
					{working ? (
						<span aria-hidden="true" className="m-px size-3 shrink-0 rounded-full border-2 border-fg-3 border-t-transparent motion-safe:animate-spin" />
					) : (
						<HarnessIcon name={kind ? KIND_ICON[kind] : "sparkles"} className="size-3.5 shrink-0 text-fg-3" />
					)}
					<span className="harness-step-text min-w-0 flex-1">
						<span className={`harness-step-words min-w-0 truncate text-sm ${working ? "text-fg-2" : "text-fg"}`} data-testid="harness-step-words">{line}</span>
						{/* The icon says what it did only to the eye. */}
						{sentence && did && <span className="sr-only">. {did}</span>}
						<span className="harness-step-about min-w-0 font-mono text-xs text-fg-3">
							{runs.length > 0 ? (
								<span className="flex min-w-0 items-baseline justify-end gap-2" data-testid="harness-step-running">
									<span className="min-w-0 truncate">{visibleBidi(`${runs[0].name} ${callTarget(runs[0]) === runs[0].name ? "" : callTarget(runs[0])}`.trim())}</span>
									{runs.length > 1 && <span className="shrink-0">+{runs.length - 1}</span>}
									{runs[0].startedAt !== undefined && <span className="shrink-0 text-fg-2"><Elapsed since={runs[0].startedAt} /></span>}
								</span>
							) : (
								visibleBidi(about)
							)}
						</span>
					</span>
					{summarized > 0 && <span className="shrink-0 text-xs text-fg-3">{t.plural("harness.toolGroupSummarized", summarized)}</span>}
					<Chevron className={open ? "rotate-90" : "opacity-0 group-hover/step:opacity-100 group-focus-visible/step:opacity-100 [@media(hover:none)]:opacity-60"} />
				</button>
			</div>
			{/* Every call stays mounted where it is, only hidden: an open dock tab keeps following it, and no focus is lost. */}
			<div id={bodyId} className="ps-[1.125rem]">
				{open && thought && (
					<div className="min-w-0 px-2 pb-1.5 pt-0.5" data-testid="harness-thinking">
						{thought.redacted ? (
							<p className="text-sm-plus text-fg-3">{t("harness.thinkingHidden")}</p>
						) : (
							<>
								<p className="text-xs text-fg-3">{thought.writing ? t("harness.thinking") : thought.durationMs !== undefined ? t("harness.thoughtFor", { duration: formatDuration(thought.durationMs, locale, { whole: true }) }) : t("harness.thought")}</p>
								{thought.shortened && <p className="text-xs text-fg-3">{t("harness.shortened")}</p>}
								<HarnessReplyMarkdown body={thought.text} projectId={projectId} taskId={taskId} streaming={thought.writing} compact="thought" />
							</>
						)}
					</div>
				)}
				{calls.map((call, at) => {
					const { scope, ...card } = call;
					const sum = sums[at];
					const summing = typeof sum === "object" && !open;
					const inSight = open || (pinnedCalls[at] && !(summing && !sum.open));
					return (
						// By place: a provider may repeat a call id in two messages of one run.
						<div key={at}>
							{summing && <div className="py-0.5"><FileLine sum={sum} choose={choose} /></div>}
							<div hidden={!inSight} data-step-entry={messageIdOf(scope)}>
								{/* Always under its own scope element: storing the message must not remount the card. */}
								<ItemScopeContext.Provider value={scope}>
									<InToolStepContext.Provider value={true}>
										<PinnedToolContext.Provider value={!open && pinnedCalls[at] ? pin(call) : null}>
											<ToolCardChain {...card} />
										</PinnedToolContext.Provider>
									</InToolStepContext.Provider>
								</ItemScopeContext.Provider>
							</div>
						</div>
					);
				})}
			</div>
		</div>
	);
}, sameRow);

interface RunStoryProps {
	steps: readonly RunStep[];
	/** Its turn still runs and this is the end of it. */
	live: boolean;
	projectId: string;
	taskId: string;
}

/**
 * What the agent did between two things it said (`decisions/2026/12/26/agent-runs-as-a-story.md`): a line per step,
 * in the first words of its own thought. Nothing opens or folds by itself: a call starts folded and stays so until the
 * reader opens it. What needs a look (`staysInSight`) has a line of its own, and a step rolls into the counter only
 * once its line is out of view.
 */
export function RunStory({ steps, live, projectId, taskId }: RunStoryProps) {
	const t = useT();
	const [locale] = useLocale();
	const words = useWords();
	const fixedIds = useContext(FixedToolsContext);
	const kept = useContext(StepChoicesContext);
	const place = useContext(StoryPlaceContext);
	const [own, setOwn] = useState<StepChoices["choices"]>(new Map());
	const choices = kept?.choices ?? own;
	const chooseOwn = useRef<StepChoices["choose"]>((itemIds, open) => setOwn((current) => new Map([...current, ...itemIds.map((id) => [id, { open, order: current.size + 1 }] as const)]))).current;
	const choose = kept?.choose ?? chooseOwn;
	const story = useRef<HTMLDivElement>(null);

	const keys = steps.map(stepKey);
	const opens = steps.map((step) => chosenOpen(choices, step.ids) === true);
	// The last five always show; so does what the reader opened, and a line on screen until it has left the view.
	const old = steps.length > KEPT_STEPS + 1 ? steps.length - KEPT_STEPS : 0;
	const waiting = keys.slice(0, old).filter((key, index) => !opens[index] && place?.shown.has(key));
	const gone = waiting.length > 0 && place?.following() ? outOfView(story.current, new Set(waiting)) : null;
	const rolled = keys.map((key, index) => index < old && !opens[index] && !(place?.shown.has(key) && !gone?.has(key)));
	useEffect(() => {
		if (!place) return;
		keys.forEach((key, index) => (rolled[index] ? place.shown.delete(key) : place.shown.add(key)));
		for (const { calls } of steps) for (const call of calls) if (staysInSight(call)) place.shown.add(callKey(call));
	});
	// A thought opened while it was written: its calls, which outlive the live turn's ids, take the choice over.
	useEffect(() => {
		for (const step of steps) {
			const [thoughtId, ...callIds] = step.ids;
			const chosen = step.thought && callIds.length > 0 && !callIds.some((id) => choices.has(id)) ? choices.get(thoughtId) : undefined;
			if (chosen) choose(step.ids, chosen.open);
		}
	});

	const allIds = steps.flatMap((step) => step.calls.map(itemOf));
	const showEarlier = chosenOpen(choices, allIds, EARLIER) === true;
	const earlier = steps.filter((_, index) => rolled[index]);
	const took = earlier.length > 0 ? tookMs(earlier) : null;
	const sums = useMemo(() => fileSums(steps, choices), [steps, choices]);
	return (
		<div ref={story} className="min-w-0" data-run-story data-testid="harness-story">
			{earlier.length > 0 && (
				<button
					type="button"
					aria-expanded={showEarlier}
					// Its first and last call are enough: one of them stays loaded as the page slides along the run.
					onClick={() => choose([allIds[0], allIds[allIds.length - 1]].filter(Boolean).map((id) => id + EARLIER), !showEarlier)}
					className={`flex min-h-7 w-full min-w-0 items-center gap-2.5 rounded-md py-0.5 pe-2 ps-0.5 text-start text-sm-plus transition-colors hover:bg-raised-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${TOUCH_TARGET}`}
					data-testid="harness-earlier-steps"
				>
					<Chevron className={`mx-px ${showEarlier ? "rotate-90" : ""}`} />
					<span className="shrink-0 font-medium tabular-nums text-fg-2">{t.plural("harness.storyEarlier", earlier.length)}</span>
					<span className="min-w-0 truncate text-xs tabular-nums text-fg-3">
						{[words(earlier.flatMap((step) => step.calls)), ...(took ? [formatDuration(took, locale, { whole: true })] : [])].filter(Boolean).join(" · ")}
					</span>
				</button>
			)}
			{steps.map((step, index) => (
				<StepRow
					key={index}
					step={step}
					stepKey={keys[index]}
					rolled={rolled[index] && !showEarlier}
					open={opens[index]}
					working={live && index === steps.length - 1 && (!!step.thought?.writing || step.calls.some((call) => call.state === "running"))}
					held={step.calls.flatMap((call, at) => (place?.shown.has(callKey(call)) ? [at] : [])).join(" ")}
					sums={step.calls.map((call) => sums.get(call))}
					fixed={step.calls.filter((call) => fixedIds.has(call.id)).map((call) => call.id).join("\n")}
					choose={choose}
					projectId={projectId}
					taskId={taskId}
				/>
			))}
		</div>
	);
}

/** Which of these steps' lines have left the view upwards. One with the keyboard's focus in it has not. */
function outOfView(story: HTMLElement | null, keys: ReadonlySet<string>): ReadonlySet<string> {
	const gone = new Set<string>();
	const top = story?.closest('[data-testid="harness-transcript"]')?.getBoundingClientRect().top;
	if (!story || top === undefined) return gone;
	for (const step of story.children) {
		const key = step.getAttribute("data-step-key");
		if (key && keys.has(key) && !step.contains(document.activeElement) && (step.firstElementChild as Element).getBoundingClientRect().bottom <= top) gone.add(key);
	}
	return gone;
}
