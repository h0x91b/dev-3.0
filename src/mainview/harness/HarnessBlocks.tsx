import { createContext, memo, useContext, useEffect, useId, useState } from "react";
import type { HarnessToolResult } from "../../shared/harness-conversation";
import Tooltip from "../components/Tooltip";
import { PathLink, TaskRefScopeContext } from "../components/TaskRefText";
import { useT } from "../i18n";
import { visibleApprovalText, visibleBidi } from "../../shared/visible-text";
import { copyTextToClipboard } from "../utils/clipboard";
import { InlineToolsContext, ItemScopeContext, itemPanelId, openHarnessItem, publishHarnessItem, scopedItemId, useItemInFront, useItemTabOpen, useItemTabsAvailable } from "./item-tabs";

const COPIED_MS = 1500;
const PATH_TOOLS = new Set(["read", "edit", "write"]);

/** `not-run`: dev3 held the call back (the batch rule, a cancel): nothing failed. */
export type ToolState = "running" | "done" | "failed" | "unfinished" | "not-run";

/**
 * Which tool cards the reader opened, by call id, held by the view: the live card and the stored one that
 * replaces it at the turn's end are different components, and the second must open where the first was.
 */
export interface OpenTools {
	open: ReadonlySet<string>;
	toggle: (id: string) => void;
}
export const OpenToolsContext = createContext<OpenTools | null>(null);

/** The line `clipMiddle` puts where it cut: not content, and never a diff line. */
const CLIP_MARKER = /^… \d+ characters not shown …$/;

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
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const lines = (text: string): string[] => text.replace(/\n$/, "").split("\n");

/** The header's one line: what the call did, never the whole payload, and no control that could reorder it. */
export function toolSummary(name: string, args: Record<string, unknown>): string {
	if (name === "bash") return visibleApprovalText(lines(str(args.command))[0] ?? "");
	if (PATH_TOOLS.has(name) && str(args.path)) return visibleApprovalText(str(args.path));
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

function CopyButton({ text, label }: { text: string; label: string }) {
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
				onClick={() => void copyTextToClipboard(text).then(setCopied)}
				className="absolute right-1 top-1 flex size-7 items-center justify-center rounded-md bg-raised/80 text-fg-3 hover:bg-raised-hover hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent max-sm:size-[44px] [@media(pointer:coarse)]:size-[44px]"
				data-testid="harness-tool-copy"
			>
				<svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
					{copied ? <path d="M3 8.5l3 3 7-7" /> : <><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></>}
				</svg>
			</button>
		</Tooltip>
	);
}

/** The kit's verdict pill per tool state that carries a word. */
const TOOL_STATE_PILL: Record<ToolState, string> = { running: "accent", failed: "danger", unfinished: "warning", "not-run": "warning", done: "" };

function StatusGlyph({ state }: { state: ToolState }) {
	if (state === "running") return <span aria-hidden="true" className="size-3 shrink-0 rounded-full border-2 border-fg-3 border-t-transparent motion-safe:animate-spin" />;
	const glyph = state === "done" ? "✓" : state === "failed" ? "✕" : "–";
	const tone = state === "done" ? "text-success" : state === "failed" ? "text-danger" : "text-fg-muted";
	return <span aria-hidden="true" className={`w-3 shrink-0 text-center text-xs ${tone}`}>{glyph}</span>;
}

const BOX = "overflow-auto rounded-md bg-raised px-2.5 py-2 font-mono text-xs leading-relaxed text-fg-2";
const CARD_BOX = `max-h-80 whitespace-pre ${BOX}`;
/** A tab has the height to show it all, so its long lines wrap instead of scrolling sideways. */
const TAB_BOX = `whitespace-pre-wrap break-words pr-9 ${BOX}`;

/** The state as a word, for every state but `done`. */
export function useToolStateWord(state: ToolState): string | null {
	const t = useT();
	return state === "running" ? t("harness.toolRunning") : state === "failed" ? t("harness.toolFailed") : state === "unfinished" ? t("harness.toolNoResult") : state === "not-run" ? t("harness.toolNotRun") : null;
}

/** A tool call's glyph, state word, name, summary and diff count: the row's one line, and the item tab's heading. */
export function ToolHeadline({ name, args, result, state, wrap = false }: Pick<ToolCardProps, "name" | "args" | "result" | "state"> & { wrap?: boolean }) {
	const t = useT();
	const word = useToolStateWord(state);
	const summary = toolSummary(name, args);
	const diff = diffLines(name, args, result);
	const stat = diff ? diffStat(diff.join("\n")) : null;
	return (
		<>
			<StatusGlyph state={state} />
			{word && <span className="dev3-ui shrink-0"><span className={`pill ${TOOL_STATE_PILL[state]}`}>{word}</span></span>}
			<span className="shrink-0 font-mono text-xs text-fg-3">{visibleApprovalText(name)}</span>
			<span className={`min-w-0 flex-1 font-mono text-xs text-fg-2 ${wrap ? "break-all" : "truncate"}`}>{summary}</span>
			{result?.contextReplacement !== undefined && (
				<span className="shrink-0 text-xs text-fg-muted" data-testid="harness-summarized">
					{t("harness.summarized")}
				</span>
			)}
			{stat && (
				<span className="shrink-0 font-mono text-xs tabular-nums">
					<span className="text-success">+{stat.added}</span> <span className="text-danger">−{stat.removed}</span>
					{stat.partial && <span className="text-fg-muted" title={t("harness.diffPartial")}> …</span>}
				</span>
			)}
		</>
	);
}

/** What a tool call did in full: its path, command or arguments, then its diff or output with Copy. */
export function ToolDetail({ name, args, result, tail, state, shortened = false, dropped = false, projectId, taskId, fill = false }: Omit<ToolCardProps, "id"> & { fill?: boolean }) {
	const t = useT();
	const box = fill ? TAB_BOX : CARD_BOX;
	const diff = diffLines(name, args, result);
	const output = result?.text ?? tail ?? "";
	const copy = toolCopyText(name, args, result, tail);
	const path = PATH_TOOLS.has(name) ? str(args.path) : "";
	return (
		<>
			{path && (
				<TaskRefScopeContext.Provider value={{ projectId, taskId }}>
					<p className="min-w-0 text-xs">
						<PathLink path={path}>
							<span className="font-mono text-fg-2">{visibleApprovalText(path)}</span>
						</PathLink>
					</p>
				</TaskRefScopeContext.Provider>
			)}
			{shortened && <p className="text-xs text-fg-muted" data-testid="harness-shortened">{t("harness.shortened")}</p>}
			{dropped ? (
				<p className="text-xs text-fg-muted" data-testid="harness-tool-dropped">{t("harness.toolDroppedFromContext")}</p>
			) : (
				result?.contextReplacement !== undefined && <AgentView replacement={result.contextReplacement} box={box} />
			)}
			{name === "bash" && str(args.command) && <pre className={box}>{visibleBidi(`$ ${str(args.command)}`)}</pre>}
			{!PATH_TOOLS.has(name) && name !== "bash" && <pre className={box}>{visibleBidi(JSON.stringify(args, null, 2))}</pre>}
			<div className="relative">
				{diff ? (
					<pre className={box} data-testid="harness-tool-diff">
						{diff.map((line, index) => (
							<span key={index} className={`block ${diffLineClass(line)}`}>
								{visibleBidi(line) || " "}
							</span>
						))}
					</pre>
				) : (
					<pre className={`${box} ${state === "failed" ? "text-danger" : ""}`} data-testid="harness-tool-output">
						{visibleBidi(output) || (state === "running" ? "" : t("harness.toolNoOutput"))}
					</pre>
				)}
				{copy && (
					<CopyButton
						text={copy}
						label={copy.split("\n").some((line) => CLIP_MARKER.test(line)) ? t("harness.copyShortened") : diff ? t("harness.copyDiff") : t("harness.copyOutput")}
					/>
				)}
			</div>
		</>
	);
}

/** A result the agent summarised in its own context (H10a): the output stays below, and what the agent reads opens on demand. */
function AgentView({ replacement, box }: { replacement: string; box: string }) {
	const t = useT();
	const bodyId = useId();
	const [open, setOpen] = useState(false);
	return (
		<div className="flex min-w-0 flex-col gap-1" data-testid="harness-agent-view">
			<p className="text-xs text-fg-muted">{t("harness.summarizedDetail")}</p>
			<button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setOpen((value) => !value)}
				className="-mx-1 flex min-h-7 w-fit items-center gap-1 rounded-md px-1 text-xs text-fg-3 hover:text-fg-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
			>
				<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
					<path d="M6 4l4 4-4 4" />
				</svg>
				{t("harness.whatAgentSees")}
			</button>
			<div id={bodyId} hidden={!open}>
				{open && <pre className={box}>{visibleBidi(replacement)}</pre>}
			</div>
		</div>
	);
}

/**
 * One tool call, collapsed to a line (H3 UX plan). Where the task shows a dock, the line opens the
 * call as a dock tab and stays selected while that tab is in front; elsewhere it opens below the header.
 */
export const ToolCard = memo(function ToolCard(props: ToolCardProps) {
	const { id, name, args, result, tail, state, shortened = false, dropped = false, projectId, taskId } = props;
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
	// A folded row keeps one line of what matters: the newest output line while it runs, the first one once it failed.
	const latestLine = state === "running" && !open && tail ? lines(tail).filter((line) => line.trim()).pop() : undefined;
	const firstError = state === "failed" && !open ? lines(output).find((line) => line.trim()) : undefined;

	return (
		<div
			className={`min-w-0 rounded-lg text-sm ${selected ? "bg-accent/10 shadow-[0_0_0_1px_rgb(var(--accent)/0.5)]" : "bg-base shadow-[0_0_0_1px_rgb(var(--border-default))]"}`}
			data-testid="harness-tool-card"
			data-tool={name}
			data-state={state}
			data-tool-call-id={id}
			data-selected={selected || undefined}
		>
			<button
				type="button"
				aria-expanded={asTab ? undefined : open}
				aria-controls={asTab ? undefined : bodyId}
				aria-current={selected || undefined}
				onClick={onClick}
				className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-raised-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
			>
				<ToolHeadline name={name} args={args} result={result} state={state} />
				{/* The chevron promises an inline body; a row that opens a tab has none. */}
				{!asTab && (
					<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 shrink-0 text-fg-muted transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
						<path d="M6 4l4 4-4 4" />
					</svg>
				)}
			</button>
			{firstError && <p className="truncate px-2.5 pb-1.5 font-mono text-xs text-danger">{visibleBidi(firstError)}</p>}
			{latestLine && <p className="truncate px-2.5 pb-1.5 font-mono text-xs text-fg-3" data-testid="harness-tool-tail">{visibleBidi(latestLine)}</p>}
			{/* No display class while hidden: Tailwind's `flex` would override the attribute and leave the padding showing. */}
			{!asTab && (
				<div id={bodyId} hidden={!open} className={open ? "flex flex-col gap-2 px-2.5 pb-2.5" : undefined} data-testid="harness-tool-body">
					{open && <ToolDetail name={name} args={args} result={result} tail={tail} state={state} shortened={shortened} dropped={dropped} projectId={projectId} taskId={taskId} />}
				</div>
			)}
		</div>
	);
});

/** The model's reasoning, collapsed; a redacted block only says that it was hidden. */
interface ThinkingCardProps {
	text: string;
	redacted?: boolean;
	shortened?: boolean;
	streaming?: boolean;
}

export const ThinkingCard = memo(function ThinkingCard({ text, redacted = false, shortened = false, streaming = false }: ThinkingCardProps) {
	const t = useT();
	const bodyId = useId();
	const [open, setOpen] = useState(false);
	if (redacted) return <p className="text-xs text-fg-muted" data-testid="harness-thinking-hidden">{t("harness.thinkingHidden")}</p>;
	return (
		<div className="min-w-0" data-testid="harness-thinking">
			<button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setOpen((value) => !value)}
				className="-mx-1 flex min-h-7 items-center gap-1 rounded-md px-1 text-xs text-fg-3 hover:text-fg-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
			>
				<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
					<path d="M6 4l4 4-4 4" />
				</svg>
				{streaming ? t("harness.thinking") : t("harness.thought")}
			</button>
			<div id={bodyId} hidden={!open}>
				{open && (
					<div className="mt-1 border-l-2 border-edge pl-3">
						{shortened && <p className="text-xs text-fg-muted">{t("harness.shortened")}</p>}
						<p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-fg-3">{text}</p>
					</div>
				)}
			</div>
		</div>
	);
});
