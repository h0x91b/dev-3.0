import { HarnessIcon } from "./HarnessIcon";
import { memo, useContext, useEffect, useId, useRef, useState } from "react";
import { AbortToolButton, canAbortTool, ToolAbortRunContext } from "./AbortToolButton";
import type { HarnessSubagentTranscript, HarnessSubagentUsage, HarnessTurnOutcome } from "../../shared/harness-conversation";
import { useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { HarnessReplyMarkdown } from "../components/pr-review/markdown";
import { HARNESS_FIT } from "./column";
import { formatTokens, formatUsd } from "./composer-commands";
import { OpenToolsContext, ToolCard, type ToolCardProps, type ToolState, toolSummary } from "./HarnessBlocks";
import { InlineToolsContext, ItemScopeContext, itemPanelId, openHarnessItem, publishHarnessItem, scopedItemId, subagentItemId, useItemInFront, useItemTabOpen, useItemTabsAvailable } from "./item-tabs";
import { useSubagentLive, type SubagentLiveTool } from "./subagent-live";

type Verdict = "running" | "done" | "stopped" | "aborted" | "failed" | "no-result";

const VERDICT_TONE: Record<Verdict, string> = { running: "text-accent", done: "text-agent", stopped: "text-warning-strong", aborted: "text-fg-3", failed: "text-danger", "no-result": "text-fg-muted" };

const VERDICT_ICON = { done: "check-check", failed: "triangle-alert", stopped: "circle-stop", aborted: "circle-minus", "no-result": "circle-minus" } as const;

/** How a child ended, as a small mark beside its word: the card's colour stays the subagent's own. */
function VerdictMark({ verdict }: { verdict: Verdict }) {
	if (verdict === "running") return <span aria-hidden="true" className="size-3 shrink-0 rounded-full border-2 border-accent/25 border-t-accent motion-safe:animate-spin" />;
	return (
		<HarnessIcon name={VERDICT_ICON[verdict]} className={`size-3.5 shrink-0 ${VERDICT_TONE[verdict]}`} />
	);
}

/** The model as the account names it, else its id without the provider. */
export function subagentModelName(label: string | null | undefined, model: string | null | undefined): string | null {
	if (label) return label;
	if (!model) return null;
	return model.slice(model.indexOf("/") + 1) || model;
}

function verdictOf(outcome: HarnessTurnOutcome | undefined, state: ToolState): Verdict {
	if (state === "aborted") return "aborted";
	if (outcome === "settled") return "done";
	if (outcome === "aborted") return "stopped";
	if (outcome) return "failed";
	return state === "running" ? "running" : "no-result";
}

function childToolState(tool: { result?: SubagentLiveTool["result"] }, childRunning: boolean): ToolState {
	if (!tool.result) return childRunning ? "running" : "unfinished";
	if (tool.result.notRun) return "not-run";
	if (tool.result.userAborted) return "aborted";
	return tool.result.isError ? "failed" : "done";
}

/** The answer without the usage line the tool adds for the model: the card's header already says it. */
export function subagentAnswer(text: string): string {
	return text.replace(/(?:^|\n+)\[subagent "[^\n]*\]$/, "").trim();
}

type Steps = { status: "loading" } | { status: "failed" } | { status: "ready"; transcript: HarnessSubagentTranscript };

/**
 * The child's tool calls from its own session file, read once when its card opens (the host finds the file).
 * `entryId` names the stored result itself: an old session may give two children the same subagent id.
 */
function useStoredSteps(projectId: string, taskId: string, subagentId: string | undefined, entryId: string | undefined, wanted: boolean): Steps | null {
	const [steps, setSteps] = useState<Steps | null>(null);
	useEffect(() => {
		if (!wanted || !subagentId) return;
		let current = true;
		setSteps({ status: "loading" });
		api.request
			.getHarnessSubagentTranscript({ projectId, taskId, subagentId, ...(entryId ? { entryId } : {}) })
			// No file is no steps: a child stopped before it wrote one.
			.then((transcript) => current && setSteps({ status: "ready", transcript: transcript ?? { messages: [], truncated: false } }))
			.catch((error: unknown) => {
				// The host's message may name a path, which the view never shows (review 2679 N3).
				console.warn("[harness] subagent steps could not be read", error);
				if (current) setSteps({ status: "failed" });
			});
		return () => {
			current = false;
		};
	}, [projectId, taskId, subagentId, entryId, wanted]);
	return steps;
}

/** A run's length in the locale's own short units: seconds under a minute, whole minutes after. */
export function formatSubagentDuration(durationMs: number, locale: string): string {
	const seconds = Math.round(durationMs / 1000);
	const [value, unit] = seconds < 60 ? [seconds, "second"] : [Math.round(seconds / 60), "minute"];
	return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(value);
}

function UsageLine({ usage, durationMs }: { usage: HarnessSubagentUsage; durationMs: number }) {
	const t = useT();
	const [locale] = useLocale();
	const cost = usage.billing === "subscription" ? t("harnessSubagent.subscription") : usage.priced ? `$${formatUsd(usage.cost)}` : null;
	const tokens = t("harnessSubagent.tokens", { input: formatTokens(usage.input + usage.cacheRead + usage.cacheWrite), output: formatTokens(usage.output) });
	const duration = formatSubagentDuration(durationMs, locale);
	return (
		<span className="tabular-nums" data-testid="harness-subagent-usage">
			{cost ? t("harnessSubagent.usageWithCost", { tokens, cost, duration }) : t("harnessSubagent.usage", { tokens, duration })}
		</span>
	);
}

/** Everything the card and its dock tab show about one child, live or stored; `wantSteps` reads its stored steps. */
function useSubagentView({ id, args, result, state, projectId, taskId }: ToolCardProps, wantSteps: (cardKey: string) => boolean) {
	const t = useT();
	const summary = result?.subagent;
	// Only a running call looks its child up by call id: a stored one with no summary must not borrow a newer child (review 2679 N2).
	const live = useSubagentLive(projectId, taskId, state === "running" ? id : null, summary?.subagentId);
	const subagentId = summary?.subagentId ?? live?.subagentId;
	// One name for the card from its first render on: the parent's call id, known before the child starts (review 2684 W1).
	// It repeats only across messages, which the item scope tells apart (review 2684 delta W1).
	const cardKey = id || summary?.cardId || subagentId || "";
	const outcome = summary?.outcome ?? live?.end?.outcome;
	const verdict = verdictOf(outcome, state);
	const stored = useStoredSteps(projectId, taskId, subagentId, summary?.entryId, wantSteps(cardKey) && !live);
	const liveTools = live?.tools ?? null;
	const storedTools = stored?.status === "ready" ? stored.transcript.messages.flatMap((message) => (message.role === "assistant" ? message.blocks.filter((block) => block.kind === "tool") : [])) : null;
	return {
		summary,
		subagentId,
		/** The parent turn the child runs in, while its pushes are live: what its rows' Abort names. */
		runId: live && !live.end ? live.runId : null,
		cardKey,
		verdict,
		label: summary?.label ?? live?.label ?? (typeof args.label === "string" && args.label ? args.label : t("harnessSubagent.kind")),
		role: summary?.role ?? live?.role ?? (args.role === "scout" ? "scout" : "worker"),
		model: summary?.model ?? live?.model ?? null,
		modelName: subagentModelName(summary?.modelLabel ?? live?.modelLabel, summary?.model ?? live?.model),
		task: live?.task ?? (typeof args.task === "string" ? args.task : ""),
		usage: summary?.usage ?? live?.end?.usage,
		durationMs: summary?.durationMs ?? live?.end?.durationMs,
		stored,
		liveTools,
		tools: liveTools ?? storedTools,
		// The stored count when the host kept one; else what the live pushes or the loaded steps show.
		toolCount: summary?.toolCalls ?? liveTools?.length ?? storedTools?.length ?? null,
		answer: result?.text ? subagentAnswer(result.text) : "",
	};
}

type SubagentView = ReturnType<typeof useSubagentView>;

/** The child's facts at a glance: model · tools · time · tokens, each only when known. The cost is in its body. */
function SubagentMeta({ view }: { view: SubagentView }) {
	const t = useT();
	const [locale] = useLocale();
	const { usage, durationMs, toolCount, modelName } = view;
	const parts = [
		modelName,
		toolCount ? t.plural("harnessSubagent.toolCount", toolCount) : null,
		durationMs !== undefined ? formatSubagentDuration(durationMs, locale) : null,
		usage ? t("harnessSubagent.tokensTotal", { tokens: formatTokens(usage.input + usage.cacheRead + usage.cacheWrite + usage.output) }) : null,
	].filter((part): part is string => !!part);
	if (!parts.length) return null;
	return (
		<span className="min-w-0 truncate text-xs tabular-nums text-fg-3" title={parts.join(" · ")} data-testid="harness-subagent-meta">
			{parts.join(" · ")}
		</span>
	);
}

/** The kind, label, verdict, scout mark and facts: the card's one line, and its tab's heading. */
function SubagentHeadline({ view, trailing }: { view: SubagentView; trailing?: React.ReactNode }) {
	const t = useT();
	const { verdict, label, role } = view;
	const word =
		verdict === "running" ? t("harness.toolRunning") : verdict === "done" ? t("harnessSubagent.done") : verdict === "stopped" ? t("harnessSubagent.stopped") : verdict === "aborted" ? t("harness.toolAborted") : verdict === "failed" ? t("harnessSubagent.failed") : t("harness.toolNoResult");
	return (
		<>
			{/* One line, as the mockup: the label keeps its length up to 60% of the row, then the facts truncate first. */}
			<span className="flex min-w-0 max-w-[60%] flex-none items-center gap-2 max-sm:max-w-[45%]">
				<HarnessIcon name="bot" className="size-3.5 shrink-0 text-agent" />
				<span className="shrink-0 rounded-full bg-agent/15 px-2 py-px text-micro font-semibold text-agent">{t("harnessSubagent.kind")}</span>
				<span className="min-w-0 flex-1 truncate text-sm font-semibold text-fg" data-testid="harness-subagent-label">{label}</span>
			</span>
			{/* Verdict, facts and the open mark stay together at the end edge, whatever the facts hold. */}
			<span className="ms-auto flex min-w-0 items-center gap-2" data-testid="harness-subagent-trailing">
				<span className="flex shrink-0 items-center gap-1 text-xs text-fg-3" data-testid="harness-subagent-verdict">
					<VerdictMark verdict={verdict} />
					{word}
				</span>
				{role === "scout" && <span className="shrink-0 rounded-full bg-raised px-1.5 text-micro text-fg-3">{t("harnessSubagent.readOnly")}</span>}
				<SubagentMeta view={view} />
				{trailing}
			</span>
		</>
	);
}

/** What the child was asked, its model, its own tool calls and its answer. */
function SubagentBody({ view, projectId, taskId, fill = false }: { view: SubagentView; projectId: string; taskId: string; fill?: boolean }) {
	const t = useT();
	const { summary, cardKey, verdict, model, task, stored, liveTools, tools, answer, usage, durationMs, runId, subagentId } = view;
	const childRunning = verdict === "running";
	// A tab has the height for all of it; the card keeps each part short.
	const taskBox = fill ? "" : "max-h-40 overflow-auto";
	const answerBox = fill ? "" : "max-h-80 overflow-auto";
	return (
		<>
			{task && (
				<div className="min-w-0">
					<h4 className="text-xs font-medium text-fg-3">{t("harnessSubagent.task")}</h4>
					<p className={`mt-1 ${taskBox} whitespace-pre-wrap break-words text-xs leading-relaxed text-fg-2`} data-testid="harness-subagent-task">{task}</p>
				</div>
			)}
			{(model || (usage && durationMs !== undefined)) && (
				<p className="flex min-w-0 flex-wrap gap-x-3 text-xs text-fg-3">
					{model && <span>{t("harnessSubagent.model", { model })}</span>}
					{usage && durationMs !== undefined && <UsageLine usage={usage} durationMs={durationMs} />}
				</p>
			)}
			{summary && summary.notRun > 0 && <p className="text-xs text-warning-strong" data-testid="harness-subagent-not-run">{t.plural("harnessSubagent.notRun", summary.notRun)}</p>}
			<div className="flex min-w-0 flex-col gap-1.5">
				<h4 className="text-xs font-medium text-fg-3">{t("harnessSubagent.steps")}</h4>
				{!tools && stored?.status === "loading" && <p className="text-xs text-fg-muted">{t("harnessSubagent.loading")}</p>}
				{!tools && stored?.status === "failed" && <p className="text-xs text-danger">{t("harnessSubagent.loadFailed")}</p>}
				{stored?.status === "ready" && stored.transcript.truncated && !liveTools && <p className="text-xs text-fg-muted">{t("harnessSubagent.truncated")}</p>}
				{tools && tools.length === 0 && !childRunning && <p className="text-xs text-fg-muted">{t("harnessSubagent.noSteps")}</p>}
				{/* A step is the child's call, not the parent's: its Abort names the child, never the parent's own call id. */}
				<ToolAbortRunContext.Provider value={null}>
					{tools?.map((tool) => (
						<ToolCard
							key={tool.id}
							id={`${cardKey}/${tool.id}`}
							name={tool.name}
							args={tool.args}
							result={tool.result}
							tail={"tail" in tool ? tool.tail : undefined}
							state={childToolState(tool, childRunning)}
							projectId={projectId}
							taskId={taskId}
							abortTarget={runId && subagentId ? { runId, toolCallId: tool.id, subagentId } : undefined}
						/>
					))}
				</ToolAbortRunContext.Provider>
			</div>
			{answer && (
				<div className="min-w-0">
					<h4 className="text-xs font-medium text-fg-3">{t("harnessSubagent.answer")}</h4>
					<div className={`mt-1 min-w-0 ${answerBox}`} data-testid="harness-subagent-answer">
						<HarnessReplyMarkdown body={answer} projectId={projectId} taskId={taskId} compact="answer" />
					</div>
				</div>
			)}
		</>
	);
}

/** The Abort for the parent's `subagent` call itself, while the child runs: it stops that child and its own steps. */
function useSubagentAbort({ id, name, args, state, projectId, taskId }: ToolCardProps, view: SubagentView, returnFocusTo?: React.RefObject<HTMLElement | null>) {
	const turnRunId = useContext(ToolAbortRunContext);
	const runId = turnRunId ?? view.runId;
	if (state !== "running" || view.verdict !== "running" || !runId || !canAbortTool(name)) return null;
	return <AbortToolButton projectId={projectId} taskId={taskId} target={{ runId, toolCallId: id }} summary={view.label || toolSummary(name, args)} returnFocusTo={returnFocusTo} />;
}

/** A subagent's dock tab: the card's line as its heading, then all of it; its steps open in place, never as more tabs. */
export function SubagentDetail(props: ToolCardProps) {
	const view = useSubagentView(props, () => true);
	const abort = useSubagentAbort(props, view);
	return (
		<InlineToolsContext.Provider value={true}>
			<div className="flex min-w-0 items-center gap-2" data-testid="harness-subagent-detail" data-subagent-card={view.cardKey}>
				<SubagentHeadline view={view} />
				{abort}
			</div>
			<SubagentBody view={view} projectId={props.projectId} taskId={props.taskId} fill />
		</InlineToolsContext.Provider>
	);
}

/**
 * A `subagent` call as one collapsed card (H9 slice 4): what it was asked, how it went and what it cost. Open, it
 * lists the child's own tool calls, live from the pushes or read back from its session once the turn is stored.
 * Where the task shows a dock, the card opens as a dock tab instead, keyed by its message and card key, never by `subagentId`.
 */
export const SubagentCard = memo(function SubagentCard(props: ToolCardProps) {
	const { id, projectId, taskId } = props;
	const bodyId = useId();
	const shared = useContext(OpenToolsContext);
	const [ownOpen, setOwnOpen] = useState(false);
	const inTab = useContext(InlineToolsContext);
	const asTab = useItemTabsAvailable(taskId) && !inTab;
	const scope = useContext(ItemScopeContext);
	const isOpen = (key: string) => !asTab && (shared ? shared.open.has(scopedItemId(scope, key)) : ownOpen);
	// Steps are read for the inline body only; a tab reads its own.
	const view = useSubagentView(props, isOpen);
	const { cardKey, subagentId, verdict } = view;
	const rowRef = useRef<HTMLButtonElement>(null);
	const abort = useSubagentAbort(props, view, rowRef);
	const open = isOpen(cardKey);
	const itemId = subagentItemId(scopedItemId(scope, cardKey));
	const panelId = itemPanelId(taskId, itemId);
	const tabOpen = useItemTabOpen(taskId, panelId);
	const selected = useItemInFront(taskId, panelId) && asTab;
	// `detail` is 0 for a click from Enter or Space: the keyboard user is taken to the tab.
	const onClick = (event: React.MouseEvent<HTMLButtonElement>) => {
		if (asTab && openHarnessItem({ ...props, id: itemId, kind: "subagent", callId: id }, { from: event.currentTarget, keyboard: event.detail === 0 })) return;
		if (shared) shared.toggle(scopedItemId(scope, cardKey));
		else setOwnOpen((value) => !value);
	};
	// The open tab follows the stored result once the turn ends; the live part it reads itself.
	useEffect(() => {
		if (tabOpen) publishHarnessItem(panelId, { ...props, id: itemId, kind: "subagent", callId: id });
	}, [tabOpen, panelId, itemId, props, id]);

	const mark = asTab ? (
		// Opens in the dock beside the chat: the mockup's inspector mark.
		<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5 shrink-0 text-agent" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
			<rect x="2" y="3" width="12" height="10" rx="1.5" />
			<path d="M10 3v10" />
		</svg>
	) : (
		<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 shrink-0 text-fg-muted transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
			<path d="M6 4l4 4-4 4" />
		</svg>
	);
	return (
		<section
			className={`${HARNESS_FIT} rounded-xl text-sm ${selected ? "bg-accent/10 shadow-[0_0_0_1px_rgb(var(--accent)/0.5)]" : "bg-agent/5 shadow-[0_0_0_1px_rgb(var(--agent)/0.35)]"}`}
			data-testid="harness-subagent"
			data-subagent-id={subagentId}
			data-subagent-card={cardKey}
			data-tool-call-id={id}
			data-state={verdict}
			data-selected={selected || undefined}
		>
			<div className={`flex min-w-0 items-center gap-1 ${abort ? "pe-1.5" : ""}`}>
			<button
				ref={rowRef}
				type="button"
				aria-expanded={asTab ? undefined : open}
				aria-controls={asTab ? undefined : bodyId}
				aria-current={selected || undefined}
				onClick={onClick}
				className="flex min-h-10 w-full min-w-0 items-center gap-2 rounded-xl px-3 py-2 text-start transition-colors hover:bg-agent/10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
			>
				<SubagentHeadline view={view} trailing={mark} />
			</button>
			{abort}
			</div>
			{!asTab && (
				<div id={bodyId} hidden={!open} className={open ? "flex min-w-0 flex-col gap-3 px-3 pb-3" : undefined} data-testid="harness-subagent-body">
					{open && <SubagentBody view={view} projectId={projectId} taskId={taskId} />}
				</div>
			)}
		</section>
	);
});
