import { memo, useContext, useEffect, useId, useState } from "react";
import type { HarnessSubagentTranscript, HarnessSubagentUsage, HarnessTurnOutcome } from "../../shared/harness-conversation";
import { useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { formatTokens, formatUsd } from "./composer-commands";
import { OpenToolsContext, ToolCard, type ToolCardProps, type ToolState } from "./HarnessBlocks";
import { useSubagentLive, type SubagentLiveTool } from "./subagent-live";

type Verdict = "running" | "done" | "stopped" | "failed" | "no-result";

const VERDICT_PILL: Record<Verdict, string> = { running: "accent", done: "success", stopped: "warning", failed: "danger", "no-result": "warning" };

function verdictOf(outcome: HarnessTurnOutcome | undefined, state: ToolState): Verdict {
	if (outcome === "settled") return "done";
	if (outcome === "aborted") return "stopped";
	if (outcome) return "failed";
	return state === "running" ? "running" : "no-result";
}

function childToolState(tool: { result?: SubagentLiveTool["result"] }, childRunning: boolean): ToolState {
	if (!tool.result) return childRunning ? "running" : "unfinished";
	if (tool.result.notRun) return "not-run";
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
		<span className="shrink-0 text-xs tabular-nums text-fg-3" data-testid="harness-subagent-usage">
			{cost ? t("harnessSubagent.usageWithCost", { tokens, cost, duration }) : t("harnessSubagent.usage", { tokens, duration })}
		</span>
	);
}

/**
 * A `subagent` call as one collapsed card (H9 slice 4): what it was asked, how it went and what it cost. Open, it
 * lists the child's own tool calls, live from the pushes or read back from its session once the turn is stored.
 */
export const SubagentCard = memo(function SubagentCard({ id, args, result, state, projectId, taskId }: ToolCardProps) {
	const t = useT();
	const bodyId = useId();
	const shared = useContext(OpenToolsContext);
	const [ownOpen, setOwnOpen] = useState(false);
	const summary = result?.subagent;
	// Only a running call looks its child up by call id: a stored one with no summary must not borrow a newer child (review 2679 N2).
	const live = useSubagentLive(projectId, taskId, state === "running" ? id : null, summary?.subagentId);
	const subagentId = summary?.subagentId ?? live?.subagentId;
	// One name for the card across the live and the stored render, unique even where an old session repeats ids (review 2679 W1).
	const cardKey = summary?.cardId ?? subagentId ?? id;
	const open = shared ? shared.open.has(cardKey) : ownOpen;
	const toggle = () => (shared ? shared.toggle(cardKey) : setOwnOpen((value) => !value));
	const outcome = summary?.outcome ?? live?.end?.outcome;
	const verdict = verdictOf(outcome, state);
	const label = summary?.label ?? live?.label ?? (typeof args.label === "string" && args.label ? args.label : t("harnessSubagent.kind"));
	const role = summary?.role ?? live?.role ?? (args.role === "scout" ? "scout" : "worker");
	const model = summary?.model ?? live?.model ?? null;
	const task = live?.task ?? (typeof args.task === "string" ? args.task : "");
	const usage = summary?.usage ?? live?.end?.usage;
	const durationMs = summary?.durationMs ?? live?.end?.durationMs;
	const stored = useStoredSteps(projectId, taskId, subagentId, summary?.entryId, open && !live);
	const word =
		verdict === "running" ? t("harness.toolRunning") : verdict === "done" ? t("harnessSubagent.done") : verdict === "stopped" ? t("harnessSubagent.stopped") : verdict === "failed" ? t("harnessSubagent.failed") : t("harness.toolNoResult");
	const childRunning = verdict === "running";
	const liveTools = live?.tools ?? null;
	const storedTools = stored?.status === "ready" ? stored.transcript.messages.flatMap((message) => (message.role === "assistant" ? message.blocks.filter((block) => block.kind === "tool") : [])) : null;
	const tools = liveTools ?? storedTools;
	const answer = result?.text ? subagentAnswer(result.text) : "";

	return (
		<section className="min-w-0 rounded-lg bg-base text-sm shadow-[0_0_0_1px_rgb(var(--border-default))]" data-testid="harness-subagent" data-subagent-id={subagentId} data-tool-call-id={id} data-state={verdict}>
			<button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={toggle}
				className="flex min-h-10 w-full min-w-0 items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-raised-hover focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
			>
				<span className="dev3-ui shrink-0"><span className={`pill ${VERDICT_PILL[verdict]}`}>{word}</span></span>
				<span className="shrink-0 text-xs text-fg-3">{t("harnessSubagent.kind")}</span>
				<span className="min-w-0 flex-1 truncate text-sm font-medium text-fg" data-testid="harness-subagent-label">{label}</span>
				{role === "scout" && <span className="shrink-0 text-xs text-fg-3">{t("harnessSubagent.readOnly")}</span>}
				{usage && durationMs !== undefined ? (
					<UsageLine usage={usage} durationMs={durationMs} />
				) : (
					liveTools && liveTools.length > 0 && <span className="shrink-0 text-xs tabular-nums text-fg-3">{t.plural("harnessSubagent.calls", liveTools.length)}</span>
				)}
				<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 shrink-0 text-fg-muted transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
					<path d="M6 4l4 4-4 4" />
				</svg>
			</button>
			<div id={bodyId} hidden={!open} className={open ? "flex min-w-0 flex-col gap-3 px-3 pb-3" : undefined} data-testid="harness-subagent-body">
				{open && (
					<>
						{task && (
							<div className="min-w-0">
								<h4 className="text-xs font-medium text-fg-3">{t("harnessSubagent.task")}</h4>
								<p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-fg-2" data-testid="harness-subagent-task">{task}</p>
							</div>
						)}
						{model && <p className="text-xs text-fg-3">{t("harnessSubagent.model", { model })}</p>}
						{summary && summary.notRun > 0 && <p className="text-xs text-warning-strong" data-testid="harness-subagent-not-run">{t.plural("harnessSubagent.notRun", summary.notRun)}</p>}
						<div className="flex min-w-0 flex-col gap-1.5">
							<h4 className="text-xs font-medium text-fg-3">{t("harnessSubagent.steps")}</h4>
							{!tools && stored?.status === "loading" && <p className="text-xs text-fg-muted">{t("harnessSubagent.loading")}</p>}
							{!tools && stored?.status === "failed" && <p className="text-xs text-danger">{t("harnessSubagent.loadFailed")}</p>}
							{stored?.status === "ready" && stored.transcript.truncated && !liveTools && <p className="text-xs text-fg-muted">{t("harnessSubagent.truncated")}</p>}
							{tools && tools.length === 0 && !childRunning && <p className="text-xs text-fg-muted">{t("harnessSubagent.noSteps")}</p>}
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
								/>
							))}
						</div>
						{answer && (
							<div className="min-w-0">
								<h4 className="text-xs font-medium text-fg-3">{t("harnessSubagent.answer")}</h4>
								<p className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-fg-2" data-testid="harness-subagent-answer">{answer}</p>
							</div>
						)}
					</>
				)}
			</div>
		</section>
	);
});
