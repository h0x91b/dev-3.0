import { HarnessIcon } from "./HarnessIcon";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { createContext, memo, type ReactNode, useContext, useEffect, useId, useRef, useState } from "react";
import { AbortToolButton, canAbortTool, ToolAbortRunContext, type ToolAbortTarget } from "./AbortToolButton";
import type { HarnessToolResult } from "../../shared/harness-conversation";
import Tooltip from "../components/Tooltip";
import { ContextMarker } from "./ContextMarker";
import { PathLink, TaskRefScopeContext } from "../components/TaskRefText";
import { useLocale, useT, type TFunction } from "../i18n";
import { commandName } from "../../shared/background-command";
import { visibleApprovalText, visibleBidi } from "../../shared/visible-text";
import { copyTextToClipboard } from "../utils/clipboard";
import { toast } from "../toast";
import { failureExcerpt, namesFailure } from "./failure-excerpt";
import { formatDuration, toolCount } from "./tool-outcome";
import { InlineToolsContext, ItemScopeContext, itemPanelId, openHarnessItem, publishHarnessItem, scopedItemId, useItemInFront, useItemTabOpen, useItemTabsAvailable } from "./item-tabs";

const COPIED_MS = 1500;
const PATH_TOOLS = new Set(["read", "edit", "write"]);

/**
 * `not-run`: dev3 held the call back (the batch rule, a cancel): nothing failed. `waiting`: its batch waits for the
 * user's Run or Don't run. `aborted`: the user aborted that one call while it ran; its output is partial.
 */
export type ToolState = "running" | "done" | "failed" | "unfinished" | "not-run" | "waiting" | "aborted";

/**
 * Which tool cards the reader opened, by call id, held by the view: the live card and the stored one that
 * replaces it at the turn's end are different components, and the second must open where the first was.
 */
export interface OpenTools {
	open: ReadonlySet<string>;
	toggle: (id: string) => void;
}
export const OpenToolsContext = createContext<OpenTools | null>(null);

/** Set by a run's step: its calls draw as flat rows under it, not as cards of their own. */
export const InToolStepContext = createContext(false);

/** Set around a call that stays in sight while its step is folded: a quiet line that says why it is there. */
export interface PinnedTool {
	icon: Parameters<typeof HarnessIcon>[0]["name"] | null;
	/** "Failed", "Failed, then fixed": in words, never by colour alone. */
	label: string | null;
	/** It failed, and a later call of its turn redid it. */
	settled: boolean;
}
export const PinnedToolContext = createContext<PinnedTool | null>(null);

/** The line `clipMiddle` puts where it cut: not content, and never a diff line. */
const CLIP_MARKER = /^… \d+ characters not shown …$/;
/** Cut in the middle, or at the end as the list of running commands cuts one. */
const isCut = (text: string): boolean => text.endsWith("…") || text.split("\n").some((line) => CLIP_MARKER.test(line));

export interface ToolCardProps {
	id: string;
	name: string;
	args: Record<string, unknown>;
	result?: HarnessToolResult;
	tail?: string;
	state: ToolState;
	/** An older message's body, cut to keep the transcript small. */
	shortened?: boolean;
	/** The agent dropped the reply that ran this call from its own context (H10a). */
	dropped?: boolean;
	projectId: string;
	taskId: string;
	/** When this view saw it start (`performance.now()`): its running time ticks from there. */
	startedAt?: number;
	/** Which live call this row's Abort stops, when it is not the running turn's own call `id` (a subagent's step). */
	abortTarget?: ToolAbortTarget;
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const lines = (text: string): string[] => text.replace(/\n$/, "").split("\n");

/** A `bash` call meant for the background, or one that moved there by itself. */
const inBackgroundCall = (name: string, args: Record<string, unknown>, result?: HarnessToolResult): boolean => name === "bash" && (args.background === true || args.service === true || result?.background === true);

/** The agent's own words for a background command: read as text where a command is read as code. */
export const backgroundTitle = (name: string, args: Record<string, unknown>, result?: HarnessToolResult): string | undefined => (inBackgroundCall(name, args, result) && str(args.title)) || undefined;

/** What names a call: while the user decides on it, its command alone, since a title is only what the agent says of it. */
export const namingArgs = (args: Record<string, unknown>, state: ToolState): Record<string, unknown> => (state === "waiting" && args.title !== undefined ? { command: args.command } : args);

/** The header's one line: what the call did, never the whole payload, and no control that could reorder it. */
export function toolSummary(name: string, args: Record<string, unknown>, result?: HarnessToolResult): string {
	if (inBackgroundCall(name, args, result)) return commandName({ title: backgroundTitle(name, args, result), command: str(args.command) });
	if (name === "read_terminal") return typeof args.tab === "string" ? args.tab : "";
	if (name === "bash") return visibleApprovalText(lines(str(args.command))[0] ?? "");
	if (PATH_TOOLS.has(name) && str(args.path)) return visibleApprovalText(str(args.path));
	// pi's search tools: the pattern, then where, as a person would say it, not their JSON.
	if ((name === "grep" || name === "find") && str(args.pattern)) return visibleApprovalText([str(args.pattern), str(args.path)].filter(Boolean).join("  "));
	if (name === "ls") return visibleApprovalText(str(args.path) || ".");
	const json = JSON.stringify(args);
	return json === "{}" ? "" : visibleApprovalText(json);
}

/** Added and removed lines of a unified patch, its file headers left out; `partial` when part of it was cut. */
export function diffStat(patch: string): { added: number; removed: number; partial: boolean } {
	let added = 0;
	let removed = 0;
	let partial = false;
	for (const line of patch.split("\n")) {
		if (CLIP_MARKER.test(line)) partial = true;
		else if (line.startsWith("+") && !line.startsWith("+++")) added++;
		else if (line.startsWith("-") && !line.startsWith("---")) removed++;
	}
	return { added, removed, partial };
}

function diffLines(name: string, args: Record<string, unknown>, result?: HarnessToolResult): string[] | null {
	if (name === "edit" && result?.patch) return lines(result.patch);
	if (name === "write" && str(args.content)) return lines(str(args.content)).map((line) => (CLIP_MARKER.test(line) ? line : `+${line}`));
	return null;
}

function diffLineClass(line: string): string {
	if (CLIP_MARKER.test(line)) return "text-fg-muted italic";
	if (line.startsWith("+") && !line.startsWith("+++")) return "bg-success/10 text-success";
	if (line.startsWith("-") && !line.startsWith("---")) return "bg-danger/10 text-danger";
	return "";
}

/** What Copy puts on the clipboard: the diff for a change, otherwise the output. */
export function toolCopyText(name: string, args: Record<string, unknown>, result?: HarnessToolResult, tail?: string): string {
	if (name === "edit" && result?.patch) return result.patch;
	if (name === "write" && str(args.content)) return str(args.content);
	return result?.text ?? tail ?? "";
}

interface CopyButtonProps {
	/** What goes on the clipboard; a function is read at the click, so a long reply is joined, or loaded, only when copied. */
	text: string | (() => string | Promise<string>);
	label: string;
	testId?: string;
	/** Extra classes, e.g. how the button shows on hover only. */
	className?: string;
}

/** An icon button that copies `text` and says, on screen and to a screen reader, whether it did. */
export function CopyButton({ text, label, testId = "harness-tool-copy", className = "" }: CopyButtonProps) {
	const t = useT();
	const [copied, setCopied] = useState<boolean | null>(null);
	useEffect(() => {
		if (copied === null) return;
		const timer = setTimeout(() => setCopied(null), COPIED_MS);
		return () => clearTimeout(timer);
	}, [copied]);
	const said = copied === null ? label : copied ? t("harness.copied") : t("harness.copyFailed");
	return (
		<Tooltip content={said}>
			<button
				type="button"
				aria-label={said}
				onClick={() =>
					void copyTextToClipboard(typeof text === "function" ? text() : text).then((ok) => {
						setCopied(ok);
						// On touch there is no tooltip to read: a failure is said in words too.
						if (!ok) toast.error(t("harness.copyFailed"));
					})
				}
				className={`flex size-7 shrink-0 select-none items-center justify-center rounded-md text-fg-3 hover:bg-raised-hover hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent max-sm:size-[44px] [@media(pointer:coarse)]:size-[44px] ${className}`}
				data-testid={testId}
				data-copied={copied === null ? undefined : String(copied)}
			>
				{copied ? <HarnessIcon name="check-check" className="size-3.5 text-success" /> : copied === false ? <HarnessIcon name="triangle-alert" className="size-3.5 text-danger" /> : (
					<svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
						<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
					</svg>
				)}
				{/* The label changes under focus, which not every screen reader repeats: the outcome is also announced. */}
				<span role="status" className="sr-only">{copied === null ? "" : said}</span>
			</button>
		</Tooltip>
	);
}

function StatusGlyph({ state }: { state: ToolState }) {
	if (state === "running") return <span aria-hidden="true" className="size-3 shrink-0 rounded-full border-2 border-fg-3 border-t-transparent motion-safe:animate-spin" />;
	if (state === "waiting")
		return (
			<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5 shrink-0 text-warning-strong" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
				<circle cx="8" cy="8" r="5.8" />
				<path d="M8 5v3.2l2 1.3" />
			</svg>
		);
	if (state === "done") return <HarnessIcon name="check-check" className="size-3 shrink-0 text-success" />;
	if (state === "failed") return <HarnessIcon name="triangle-alert" className="size-3 shrink-0 text-danger" />;
	if (state === "aborted") return <HarnessIcon name="circle-minus" className="size-3 shrink-0 text-fg-3" />;
	return <span aria-hidden="true" className="w-3 shrink-0 text-center text-xs text-fg-muted">–</span>;
}

const BOX = "overflow-auto rounded-md bg-raised px-2.5 py-2 font-mono text-xs leading-relaxed text-fg-2";
const CARD_BOX = `max-h-80 whitespace-pre ${BOX}`;
/** A tab has the height to show it all, so its long lines wrap instead of scrolling sideways. */
const TAB_BOX = `whitespace-pre-wrap break-words ${BOX}`;

/** The state as a word, for every state but `done`. */
export function useToolStateWord(state: ToolState): string | null {
	const t = useT();
	return state === "running" ? t("harness.toolRunning") : state === "failed" ? t("harness.toolFailed") : state === "unfinished" ? t("harness.toolNoResult") : state === "not-run" ? t("harness.toolNotRun") : state === "waiting" ? t("harness.toolWaiting") : state === "aborted" ? t("harness.toolAborted") : null;
}

/** Plural keys per counted unit: plain, then capped ("100+ matches"). Spelled out so the keys stay greppable. */
const COUNT_KEYS = {
	lines: ["harness.toolLines", "harness.toolLines"],
	matches: ["harness.toolMatches", "harness.toolCappedMatches"],
	files: ["harness.toolFiles", "harness.toolCappedFiles"],
	entries: ["harness.toolEntries", "harness.toolCappedEntries"],
} as const;

/** The state as the row's outcome says it, lower-case beside "184 lines" and "0.1s". */
function useToolOutcomeWord(state: ToolState): string | null {
	const t = useT();
	return state === "running" ? t("harness.toolOutcomeRunning") : state === "failed" ? t("harness.toolOutcomeFailed") : state === "unfinished" ? t("harness.toolOutcomeNoResult") : state === "not-run" ? t("harness.toolOutcomeNotRun") : state === "waiting" ? t("harness.toolOutcomeWaiting") : state === "aborted" ? t("harness.toolOutcomeAborted") : null;
}

/** How long a call has run, ticking on its own; nothing in its first second. */
export function Elapsed({ since }: { since: number }) {
	const [locale] = useLocale();
	const [now, setNow] = useState(() => performance.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(performance.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	return now - since < 1000 ? null : <span className="tabular-nums" data-testid="harness-tool-elapsed">{formatDuration(Math.floor((now - since) / 1000) * 1000, locale, { whole: true })}</span>;
}

/** A finished call's outcome and duration, right-aligned on its row: "184 lines · 0.1s", "exit 1 · 6.2s", "+12 −3 · 0.1s". */
export function ToolMeta({ name, args, result, state, startedAt }: Pick<ToolCardProps, "name" | "args" | "result" | "state" | "startedAt">) {
	const t = useT();
	const [locale] = useLocale();
	const inBackground = inBackgroundCall(name, args, result);
	const stateWord = useToolOutcomeWord(state);
	// A background command may be stopped by dev3 too, not only by the user.
	const word = inBackground && state === "aborted" ? t("harnessCommand.outcomeStopped") : stateWord;
	const diff = diffLines(name, args, result);
	const stat = diff ? diffStat(diff.join("\n")) : null;
	const count = toolCount(name, args, result);
	const counted = !count
		? null
		: count.kind === "exit"
			? t("harness.toolExit", { code: String(count.code) })
			: count.kind === "linesOf"
				? t.plural("harness.toolLinesOf", count.total, { shown: count.shown })
				: count.kind === "none"
					? t(count.unit === "matches" ? "harness.toolNoMatches" : count.unit === "files" ? "harness.toolNoFiles" : "harness.toolNoEntries")
					: t.plural(COUNT_KEYS[count.unit][count.capped ? 1 : 0], count.count);
	// A failed bash call names its exit code; any other state that is not done says its word instead of a count.
	const outcome = state === "done" || (state === "failed" && count?.kind === "exit") ? counted : word;
	const duration = result?.durationMs !== undefined && state !== "running" ? formatDuration(result.durationMs, locale) : null;
	if (inBackground && state === "done" && result?.exitCode === undefined) return <span className="shrink-0 whitespace-nowrap text-xs text-fg-3" data-testid="harness-tool-meta">{t("harnessCommand.inBackground")}</span>;
	if (!outcome && !stat && !duration) return null;
	const tone = state === "failed" ? "text-danger-strong" : state === "waiting" ? "font-medium text-warning-strong" : state === "unfinished" ? "text-warning-strong" : "text-fg-3";
	return (
		<span className={`shrink-0 whitespace-nowrap text-xs tabular-nums ${tone}`} data-testid="harness-tool-meta">
			{stat && state === "done" ? (
				<span className="font-mono">
					<span className="text-success">+{stat.added}</span> <span className="text-danger">−{stat.removed}</span>
					{stat.partial && <span className="text-fg-muted" title={t("harness.diffPartial")}> …</span>}
				</span>
			) : (
				outcome
			)}
			{state === "running" && startedAt !== undefined && <>{" "}<Elapsed since={startedAt} /></>}
			{duration && (outcome || (stat && state === "done")) && " · "}
			{duration}
		</span>
	);
}

/** A tool call's glyph, tool chip, summary, and what it came to: a card's line and the item tab's heading (direction C). */
/** Why a folded call failed, on its own line beside the command: the line never grows when the call ends. */
function FailureReason({ text, settled }: { text: string; settled: boolean }) {
	return <span className={`min-w-0 max-w-[60%] shrink-0 truncate font-mono text-xs ${settled ? "text-fg-3" : "text-danger-strong"}`} title={visibleBidi(text)} data-testid="harness-tool-failure">{visibleBidi(text)}</span>;
}

export function ToolHeadline({ name, args, result, state, startedAt, reason, wrap = false }: Pick<ToolCardProps, "name" | "args" | "result" | "state" | "startedAt"> & { wrap?: boolean; reason?: string }) {
	const t = useT();
	const word = useToolStateWord(state);
	const named = namingArgs(args, state);
	const title = backgroundTitle(name, named, result);
	return (
		<>
			<StatusGlyph state={state} />
			<span className="shrink-0 rounded-md bg-edge/30 px-1.5 py-px font-mono text-micro font-semibold leading-4 text-fg-2">{visibleApprovalText(name)}</span>
			{/* `wrap` is the dock tab's heading, which keeps the inspector's 12 px; a row in the stream reads at 13 px. */}
			<span className={`min-w-0 flex-1 text-fg ${title ? "" : "font-mono"} ${wrap ? `${title ? "break-words" : "break-all"} text-xs font-semibold` : "truncate text-sm-plus"}`} title={title && visibleApprovalText(str(args.command))}>
				{word && <span className="sr-only">{word}: </span>}
				{toolSummary(name, named, result)}
			</span>
			{reason && <FailureReason text={reason} settled={false} />}
			{result?.contextReplacement !== undefined && (
				<span className="shrink-0 text-xs text-fg-3" data-testid="harness-summarized">
					{t("harness.summarized")}
				</span>
			)}
			<ToolMeta name={name} args={args} result={result} state={state} startedAt={startedAt} />
		</>
	);
}

/** A framed block with a small heading and an optional action on its right: the command, the arguments, the output. */
function DetailFrame({ label, action, children, testId }: { label: string; action?: ReactNode; children: ReactNode; testId?: string }) {
	return (
		// `shrink-0`: in the tab's flex column a clipping frame would shrink and cut its text instead of letting the tab scroll.
		<section className="min-w-0 shrink-0 overflow-hidden rounded-lg bg-raised shadow-[0_0_0_1px_rgb(var(--border-default)/0.5)]" data-testid={testId}>
			<header className="flex min-h-8 items-center justify-between gap-2 border-b border-edge/30 py-0.5 pl-3 pr-1">
				<h4 className="text-micro font-semibold uppercase tracking-wide text-fg-3">{label}</h4>
				{action}
			</header>
			{children}
		</section>
	);
}

const PASSING_LINE = /^(\s*)([✓✔√])(.*)$/;

/** One output line the way the mockup's block draws it: a passing line's tick in green and, in a failed call, a failing line in red. */
function OutputLine({ line, failed }: { line: string; failed: boolean }) {
	if (CLIP_MARKER.test(line)) return <span className="block text-fg-muted italic">{line}</span>;
	const passing = PASSING_LINE.exec(line);
	if (passing) {
		return (
			<span className="block">
				{passing[1]}
				<span className="text-success">{passing[2]}</span>
				{visibleBidi(passing[3])}
			</span>
		);
	}
	// Only a failed call's lines: a successful read of `class FooError:` or a grep for "Error:" is not a failure.
	return <span className={`block ${failed && namesFailure(line) ? "text-danger" : ""}`}>{visibleBidi(line) || " "}</span>;
}

/** A value of an unknown tool's argument, on one line where it fits: strings bare, the rest as compact JSON. */
function argValue(value: unknown): string {
	return typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
}

function failureReason(name: string, output: string, exitCode: number | undefined, t: TFunction): string | undefined {
	const failure = failureExcerpt(output, exitCode, name);
	if (failure?.kind === "missingBash") return t("harness.missingBash");
	// The exit code is already in the heading.
	return failure?.kind === "line" ? failure.text : undefined;
}

/** What a tool call did in full: its path, command or arguments, what failed, then its diff or output, each framed. */
export function ToolDetail({ name, args, result, tail, state, shortened = false, dropped = false, projectId, taskId, fill = false }: Omit<ToolCardProps, "id"> & { fill?: boolean }) {
	const t = useT();
	const box = fill ? TAB_BOX : CARD_BOX;
	const body = fill ? "whitespace-pre-wrap break-words" : "max-h-80 whitespace-pre";
	const diff = diffLines(name, args, result);
	const output = result?.text ?? tail ?? "";
	const copy = toolCopyText(name, args, result, tail);
	const path = PATH_TOOLS.has(name) ? str(args.path) : "";
	const failureLine = state === "failed" ? failureReason(name, output, result?.exitCode, t) : undefined;
	const command = name === "bash" ? str(args.command) : "";
	const background = inBackgroundCall(name, args, result);
	const argRows = !PATH_TOOLS.has(name) && name !== "bash" ? Object.entries(args) : [];
	const pre = `overflow-auto px-3 py-2 font-mono text-xs leading-relaxed text-fg-2 ${body}`;
	return (
		<>
			{path && (
				<TaskRefScopeContext.Provider value={{ projectId, taskId: harnessOwnerTaskId(taskId) }}>
					<p className="min-w-0 text-xs">
						<PathLink path={path}>
							<span className="font-mono text-fg-2">{visibleApprovalText(path)}</span>
						</PathLink>
					</p>
				</TaskRefScopeContext.Provider>
			)}
			{shortened && <p className="text-xs text-fg-muted" data-testid="harness-shortened">{t("harness.shortened")}</p>}
			{dropped ? (
				<ContextMarker label={t("harness.toolDroppedFromContext")} testId="harness-tool-dropped" />
			) : (
				result?.contextReplacement !== undefined && <AgentView replacement={result.contextReplacement} box={box} />
			)}
			{failureLine && (
				<p className="flex min-w-0 items-start gap-2 rounded-lg bg-danger/[0.08] px-3 py-2 font-mono text-xs text-danger-strong" data-testid="harness-tool-failure-detail">
					<span className="min-w-0 break-words">{visibleBidi(failureLine)}</span>
				</p>
			)}
			{/* A tab's heading wraps an ordinary one-line command whole; a background one is only named there. */}
			{command && (background || !fill || command.trim().includes("\n")) && (
				<DetailFrame
					label={t("harness.toolCommand")}
					action={background && <CopyButton text={command} label={t(isCut(command) ? "harness.copyShortened" : "harness.copyCommand")} testId="harness-command-copy" />}
				>
					<pre className={pre}>{visibleBidi(`$ ${command}`)}</pre>
				</DetailFrame>
			)}
			{argRows.length > 0 && (
				<DetailFrame label={t("harness.toolArguments")} testId="harness-tool-args">
					<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 px-3 py-2 font-mono text-xs">
						{argRows.map(([key, value]) => (
							<div key={key} className="contents">
								<dt className="text-fg-3">{visibleApprovalText(key)}</dt>
								<dd className={`min-w-0 text-fg ${fill ? "whitespace-pre-wrap break-words" : "truncate"}`}>{visibleBidi(argValue(value))}</dd>
							</div>
						))}
					</dl>
				</DetailFrame>
			)}
			<DetailFrame
				label={diff ? t("harness.toolChanges") : t("harness.toolOutput")}
				action={copy && <CopyButton text={copy} label={isCut(copy) ? t("harness.copyShortened") : diff ? t("harness.copyDiff") : t("harness.copyOutput")} />}
			>
				{diff ? (
					<pre className={pre} data-testid="harness-tool-diff">
						{diff.map((line, index) => (
							<span key={index} className={`block ${diffLineClass(line)}`}>
								{visibleBidi(line) || " "}
							</span>
						))}
					</pre>
				) : (
					<pre className={pre} data-testid="harness-tool-output">
						{/* A running tail renews on every progress push: one text node, not thousands of spans. */}
						{output && state === "running"
							? visibleBidi(output)
							: output
							? lines(output).map((line, index) => <OutputLine key={index} line={line} failed={state === "failed"} />)
							: state === "running"
								? ""
								: t("harness.toolNoOutput")}
					</pre>
				)}
			</DetailFrame>
		</>
	);
}

/** A result the agent summarised in its own context (H10a): the output stays below, and what the agent reads opens on demand. */
function AgentView({ replacement, box }: { replacement: string; box: string }) {
	const t = useT();
	return <ContextMarker label={t("harness.summarizedDetail")} detail={replacement} box={box} testId="harness-agent-view" />;
}

/**
 * One tool call, collapsed to a line (H3 UX plan). Where the task shows a dock, the line opens the
 * call as a dock tab and stays selected while that tab is in front; elsewhere it opens below the header.
 */
export const ToolCard = memo(function ToolCard(props: ToolCardProps) {
	const { id, name, args, result, tail, state, shortened = false, dropped = false, projectId, taskId, startedAt, abortTarget } = props;
	const t = useT();
	const word = useToolStateWord(state);
	const named = namingArgs(args, state);
	const title = backgroundTitle(name, named, result);
	const flat = useContext(InToolStepContext);
	const pinned = useContext(PinnedToolContext);
	const runId = useContext(ToolAbortRunContext);
	const rowRef = useRef<HTMLButtonElement>(null);
	const target = abortTarget ?? (runId ? { runId, toolCallId: id } : null);
	const abort = state === "running" && target && canAbortTool(name) ? <AbortToolButton projectId={projectId} taskId={taskId} target={target} summary={toolSummary(name, args, result)} returnFocusTo={rowRef} /> : null;
	const bodyId = useId();
	const shared = useContext(OpenToolsContext);
	const [ownOpen, setOwnOpen] = useState(false);
	const itemId = scopedItemId(useContext(ItemScopeContext), id);
	const panelId = itemPanelId(taskId, itemId);
	const inTab = useContext(InlineToolsContext);
	const asTab = useItemTabsAvailable(taskId) && !inTab;
	const tabOpen = useItemTabOpen(taskId, panelId);
	const selected = useItemInFront(taskId, panelId) && asTab;
	const open = !asTab && (shared ? shared.open.has(itemId) : ownOpen);
	// `detail` is 0 for a click from Enter or Space: the keyboard user is taken to the tab.
	const onClick = (event: React.MouseEvent<HTMLButtonElement>) => {
		if (asTab && openHarnessItem({ ...props, id: itemId, shortened }, { from: event.currentTarget, keyboard: event.detail === 0 })) return;
		if (shared) shared.toggle(itemId);
		else setOwnOpen((value) => !value);
	};
	// The open tab follows the call: a running tool's output, then its result.
	useEffect(() => {
		if (tabOpen) publishHarnessItem(panelId, { id: itemId, name, args, result, tail, state, shortened, dropped, projectId, taskId });
	}, [tabOpen, panelId, itemId, name, args, result, tail, state, shortened, dropped, projectId, taskId]);
	const output = result?.text ?? tail ?? "";
	// A folded row is one line whatever happens to its call: running, then done, or failed with the reason beside it.
	const failureLine = state === "failed" && !open ? failureReason(name, output, result?.exitCode, t) : undefined;

	const chevron = (
		<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 shrink-0 text-fg-muted transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
			<path d="M6 4l4 4-4 4" />
		</svg>
	);
	const body = !asTab && (
		// No display class while hidden: Tailwind's `flex` would override the attribute and leave the padding showing.
		<div id={bodyId} hidden={!open} className={open ? (flat ? "flex flex-col gap-2 pb-2 pl-[2.125rem] pr-2" : "flex flex-col gap-2 px-2.5 pb-2.5") : undefined} data-testid="harness-tool-body">
			{open && <ToolDetail name={name} args={args} result={result} tail={tail} state={state} shortened={shortened} dropped={dropped} projectId={projectId} taskId={taskId} />}
		</div>
	);

	if (flat) {
		return (
			<div className="min-w-0 py-0.5 text-sm" data-testid="harness-tool-card" data-tool={name} data-state={state} data-tool-call-id={id} data-selected={selected || undefined} data-compact={!open || undefined}>
				{/* Abort sits beside the row, never inside it: a button in a button is neither valid nor reachable. */}
				<div className="flex min-w-0 items-center gap-1">
				<button
					ref={rowRef}
					type="button"
					aria-expanded={asTab ? undefined : open}
					aria-controls={asTab ? undefined : bodyId}
					aria-current={selected || undefined}
					onClick={onClick}
					className={`group/row grid w-full min-w-0 ${pinned ? "min-h-7 grid-cols-[1rem_minmax(0,1fr)_auto_0.875rem]" : "min-h-8 grid-cols-[1rem_auto_minmax(0,1fr)_auto_0.875rem]"} items-center gap-2.5 rounded-md px-2 py-1 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px] ${
						selected ? "bg-accent/[0.12] shadow-[inset_2px_0_0_rgb(var(--accent))]" : state === "failed" && !pinned?.settled ? "bg-danger/[0.06] hover:bg-danger/10" : "hover:bg-raised-hover"
					}`}
				>
					{pinned?.icon ? <HarnessIcon name={pinned.icon} className={`size-3.5 shrink-0 ${pinned.settled ? "text-fg-3" : "text-accent"}`} /> : <StatusGlyph state={state} />}
					<span className={pinned ? "sr-only" : "rounded-md bg-edge/30 px-1.5 py-px font-mono text-micro font-semibold leading-4 text-fg-2"}>{visibleApprovalText(name)}</span>
					<span className="flex min-w-0 items-baseline gap-2">
					<span className={`min-w-0 truncate text-sm-plus text-fg ${title ? "" : "font-mono"}`} title={title && visibleApprovalText(str(args.command))}>
						{pinned?.label ? <span className={`font-sans font-semibold ${pinned.settled ? "text-fg-2" : "text-danger-strong"}`}>{pinned.label} </span> : word && <span className="sr-only">{word}: </span>}
						{toolSummary(name, named, result)}
					</span>
						{failureLine && <FailureReason text={failureLine} settled={pinned?.settled === true} />}
					</span>
					<span className="flex min-w-0 items-center gap-2">
						{result?.contextReplacement !== undefined && (
							<span className="shrink-0 text-xs text-fg-3" data-testid="harness-summarized">
								{t("harness.summarized")}
							</span>
						)}
						<ToolMeta name={name} args={args} result={result} state={state} startedAt={startedAt} />
					</span>
					{asTab ? (
						// The row opens a dock tab: the panel glyph says so, on hover and while that tab is in front.
						<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3.5 shrink-0 transition-opacity ${selected ? "text-accent opacity-100" : "text-fg-3 opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100 [@media(hover:none)]:opacity-60"}`} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
							<rect x="1.8" y="2.5" width="12.4" height="11" rx="2" />
							<path d="M9.5 2.5v11" />
						</svg>
					) : (
						chevron
					)}
				</button>
				{abort}
				</div>
				{body}
			</div>
		);
	}

	return (
		<div
			className={`min-w-0 rounded-lg text-sm ${selected ? "bg-accent/10 shadow-[0_0_0_1px_rgb(var(--accent)/0.5)]" : "bg-base shadow-[0_0_0_1px_rgb(var(--border-default))]"}`}
			data-testid="harness-tool-card"
			data-tool={name}
			data-state={state}
			data-tool-call-id={id}
			data-selected={selected || undefined}
		>
			<div className={`flex min-w-0 items-center gap-1 ${abort ? "pe-1" : ""}`}>
			<button
				ref={rowRef}
				type="button"
				aria-expanded={asTab ? undefined : open}
				aria-controls={asTab ? undefined : bodyId}
				aria-current={selected || undefined}
				onClick={onClick}
				className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-raised-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
			>
				<ToolHeadline name={name} args={args} result={result} state={state} startedAt={startedAt} reason={failureLine} />
				{/* The chevron promises an inline body; a row that opens a tab has none. */}
				{!asTab && chevron}
			</button>
			{abort}
			</div>
			{body}
		</div>
	);
});
