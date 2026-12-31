import { StoredAccountName } from "./HarnessAccountName";
import { HarnessIcon } from "./HarnessIcon";
import { Fragment, memo, useCallback, useContext, useEffect, useId, useState } from "react";
import { ToolAbortRunContext } from "./AbortToolButton";
import { agentMessages, SUBAGENT_TOOL, withoutAgentMessages } from "../../shared/harness-conversation";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { plainRefs } from "../../shared/task-refs";
import { TaskRefText } from "../components/TaskRefText";
import { visibleApprovalText } from "../../shared/visible-text";
import type { HarnessActiveSubagent, HarnessBlock, HarnessSubagentPart, HarnessSubagentState, HarnessSubagentTranscript, HarnessSubagentUsage, HarnessTurnOutcome } from "../../shared/harness-conversation";
import { type TranslationKey, useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { HarnessReplyMarkdown } from "../components/pr-review/markdown";
import { HARNESS_FIT } from "./column";
import { formatTokens, formatUsd } from "./composer-commands";
import { OpenToolsContext, ToolCard, type ToolCardProps, type ToolState } from "./HarnessBlocks";
import { childItemId, InlineToolsContext, ItemScopeContext, itemPanelId, openHarnessItem, publishHarnessItem, scopedItemId, subagentItemId, useItemInFront, useItemTabOpen, useItemTabsAvailable } from "./item-tabs";
import { SMALL_ACTION, SMALL_ACTION_MARK } from "./small-action";
import { SubagentStateMark } from "./SubagentStateMark";
import { effortLabelKey } from "./effort-labels";
import { RestartSubagentButton } from "./RestartSubagentButton";
import { SubagentAwsSignIn } from "./AwsSignIn";
import { StopSubagentButton } from "./StopSubagentButton";
import { failureText, providerFailureHint } from "./provider-failure";
import { ACCESS_NAME, ROLE_ACCESS } from "./subagent-kinds";
import { ROLE_NAME, RouteProblemText } from "./subagent-roles";
import { REVIEWER_TOOL_ROLE, isSubagentRole, type OwnSubagentRef, type SubagentAsked, type SubagentRoute } from "../../shared/harness-subagent-roles";
import { useSubagentLive, type SubagentLiveTool } from "./subagent-live";
import { SUBAGENT_STATE } from "./subagent-words";

export interface SubagentCardProps extends ToolCardProps {
	/** A subagent that runs beside the turn: its own id, whose pushes and session its details follow. */
	subagentId?: string;
	/** What it is doing now, while it works. */
	phase?: HarnessSubagentState;
	/** Another dev3 runs it: it cannot be stopped from here. */
	elsewhere?: boolean;
	/** Who runs it, once that is settled. */
	route?: SubagentRoute;
	/** One of the user's own subagents, which it runs as. */
	own?: OwnSubagentRef;
	/** It started with a copy of the conversation. */
	fork?: boolean;
	/** From 2 on: it goes on with its earlier work. */
	run?: number;
	/** What its agent wrote to it while it works. */
	messages?: string[];
	/** Its result, as a message of its own. */
	part?: HarnessSubagentPart;
}

type Verdict = "running" | "done" | "stopped" | "stopped-by-agent" | "aborted" | "timed-out" | "interrupted" | "failed" | "no-result";

const VERDICT_TONE: Record<Verdict, string> = { running: "text-accent", done: "text-agent", stopped: "text-warning-strong", "stopped-by-agent": "text-fg-3", aborted: "text-fg-3", "timed-out": "text-danger", interrupted: "text-danger", failed: "text-danger", "no-result": "text-fg-muted" };

const VERDICT_ICON = { done: "check-check", failed: "triangle-alert", "timed-out": "triangle-alert", interrupted: "triangle-alert", stopped: "circle-stop", "stopped-by-agent": "circle-stop", aborted: "circle-minus", "no-result": "circle-minus" } as const;

const VERDICT_WORD = {
	running: "harness.toolRunning",
	done: "harnessSubagent.done",
	stopped: "harnessSubagent.stopped",
	"stopped-by-agent": "harnessSubagent.stoppedByAgent",
	aborted: "harness.toolAborted",
	"timed-out": "harnessSubagent.timedOut",
	interrupted: "harnessSubagent.interrupted",
	failed: "harnessSubagent.failed",
	"no-result": "harness.toolNoResult",
} as const satisfies Record<Verdict, TranslationKey>;

/** Ends the user may want done after all. One they stopped, or whose role they gave to nobody, is their own word. */
const RESTARTABLE: ReadonlySet<Verdict> = new Set(["failed", "timed-out", "interrupted"]);

/** How a finished child is named to a screen reader. */
export const subagentEndWord = (part: HarnessSubagentPart): TranslationKey => VERDICT_WORD[verdictOf(part.subagent.outcome, part.stopCause, "done", false)];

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

function verdictOf(outcome: HarnessTurnOutcome | undefined, stopCause: HarnessSubagentPart["stopCause"], state: ToolState, working: boolean): Verdict {
	if (state === "aborted") return "aborted";
	if (outcome === "settled") return "done";
	if (stopCause === "wall-deadline" || stopCause === "idle-deadline") return "timed-out";
	if (stopCause === "agent-stopped") return "stopped-by-agent";
	if (outcome === "aborted" || stopCause) return "stopped";
	if (outcome === "interrupted") return "interrupted";
	if (outcome) return "failed";
	return working ? "running" : "no-result";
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

type StoredTool = Extract<HarnessBlock, { kind: "tool" }>;
type Steps = { status: "loading" } | { status: "failed" } | { status: "ready"; transcript: HarnessSubagentTranscript };

/**
 * The child's tool calls from its own session file, read once when its card opens (the host finds the file).
 * `entryId` names the stored result itself: an old session may give two children the same subagent id.
 */
function useStoredSteps(projectId: string, taskId: string, subagentId: string | undefined, entryId: string | undefined, wanted: boolean): { steps: Steps | null; retry: () => void } {
	const [steps, setSteps] = useState<Steps | null>(null);
	const [attempt, setAttempt] = useState(0);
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
	}, [projectId, taskId, subagentId, entryId, wanted, attempt]);
	const retry = useCallback(() => setAttempt((count) => count + 1), []);
	return { steps, retry };
}

/** A run's length in the locale's own short units: seconds under a minute, whole minutes after. */
export function formatSubagentDuration(durationMs: number, locale: string): string {
	const seconds = Math.round(durationMs / 1000);
	const [value, unit] = seconds < 60 ? [seconds, "second"] : [Math.round(seconds / 60), "minute"];
	return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(value);
}

/** Marks a subagent that started with a copy of the conversation. `textClass` hides the words where the row has no room. */
export function ForkMark({ className = "", textClass }: { className?: string; textClass?: string }) {
	const t = useT();
	return (
		<span className={`flex shrink-0 items-center gap-1 rounded-full bg-raised px-1.5 text-micro text-fg-2 ${className}`} title={t("harnessSubagent.forkHint")} data-testid="harness-subagent-fork">
			<HarnessIcon name="messages-square" className="size-3 shrink-0" />
			<span className={textClass}>{t("harnessSubagent.fork")}</span>
		</span>
	);
}

/** What a run cost the user. A copy of the chat on a subscription also names its list price, as an estimate: it is no bill. */
function costWord(t: ReturnType<typeof useT>, usage: HarnessSubagentUsage, fork: boolean | undefined): string | null {
	const sum = usage.priced ? `$${formatUsd(usage.cost)}` : null;
	if (usage.billing !== "subscription") return sum;
	const plan = t("harnessSubagent.subscription");
	return fork && sum ? `${plan} · ${t("harnessSubagent.listPrice", { cost: sum })}` : plan;
}

function UsageLine({ usage, durationMs, fork }: { usage: HarnessSubagentUsage; durationMs: number; fork?: boolean }) {
	const t = useT();
	const [locale] = useLocale();
	const cost = costWord(t, usage, fork);
	const tokens = t("harnessSubagent.tokens", { input: formatTokens(usage.input + usage.cacheRead + usage.cacheWrite), output: formatTokens(usage.output) });
	const duration = formatSubagentDuration(durationMs, locale);
	return (
		<span className="tabular-nums" data-testid="harness-subagent-usage">
			{cost ? t("harnessSubagent.usageWithCost", { tokens, cost, duration }) : t("harnessSubagent.usage", { tokens, duration })}
		</span>
	);
}

/** The child's calls as its session file has them, then those pushed since that are not in it. */
function joinedTools(stored: StoredTool[] | null, live: SubagentLiveTool[]): (StoredTool | SubagentLiveTool)[] {
	const byId = new Map(live.map((tool) => [tool.id, tool]));
	const known = new Set(stored?.map((tool) => tool.id));
	return [...(stored ?? []).map((tool) => (tool.result ? tool : (byId.get(tool.id) ?? tool))), ...live.filter((tool) => !known.has(tool.id))];
}

/** Everything the card and its details show about one child, live or stored; `wantSteps` reads its stored steps. */
function useSubagentView({ id, args, result, state, projectId, taskId, subagentId: childId, phase, elsewhere, route, own, fork, run, messages: sent, part }: SubagentCardProps, wantSteps: (cardKey: string) => boolean) {
	const t = useT();
	const [locale] = useLocale();
	const summary = part?.subagent ?? result?.subagent;
	const failure = summary?.failure;
	const subagentId = summary?.subagentId ?? childId;
	const live = useSubagentLive(projectId, taskId, subagentId);
	// One name for the card from its first render on. A call id repeats only across messages, which the item scope tells apart (review 2684 delta W1).
	const cardKey = childId ?? (id || summary?.cardId || subagentId || "");
	const working = !summary && (live ? !live.end : phase !== undefined);
	const verdict = verdictOf(summary?.outcome ?? live?.end?.outcome, part?.stopCause, state, working);
	const { steps: stored, retry } = useStoredSteps(projectId, taskId, phase === "queued" || phase === "setup" || phase === "choosing" ? undefined : subagentId, summary?.entryId, wantSteps(cardKey) && (!live || live.joined === true));
	const liveTools = live && !live.joined ? live.tools : null;
	const messages = stored?.status === "ready" ? stored.transcript.messages : null;
	const storedTools = messages?.flatMap((message) => (message.role === "assistant" ? message.blocks.filter((block): block is StoredTool => block.kind === "tool") : [])) ?? null;
	const tools = liveTools ?? (live && (storedTools || live.tools.length > 0) ? joinedTools(storedTools, live.tools) : storedTools);
	const asked = messages?.find((message) => message.role === "user");
	const started = asked?.role === "user" ? asked.text : "";
	const shownRun = summary?.run ?? run;
	const shownRoute = summary?.route ?? route;
	const model = summary?.model ?? live?.model ?? (shownRoute ? `${shownRoute.model.provider}/${shownRoute.model.id}` : null);
	return {
		summary,
		subagentId,
		/** The run its pushes name, while it works: what its rows' Abort names. */
		runId: live && !live.end ? live.runId : null,
		cardKey,
		verdict,
		phase: verdict === "running" ? phase : undefined,
		stoppable: verdict === "running" && phase !== undefined && !elsewhere,
		label: summary?.label ?? live?.label ?? (typeof args.label === "string" && args.label ? args.label : typeof args.to === "string" && args.to ? args.to : t("harnessSubagent.kind")),
		role: summary?.role ?? live?.role ?? (args.role === REVIEWER_TOOL_ROLE ? "reviewer" : isSubagentRole(args.role) ? args.role : "worker"),
		own: summary?.own ?? live?.own ?? own,
		fork: summary?.fork ?? fork,
		route: shownRoute,
		model,
		modelName: subagentModelName(summary?.modelLabel ?? live?.modelLabel ?? shownRoute?.modelLabel, model),
		task: live?.task || (typeof args.task === "string" ? args.task : "") || (shownRun ? agentMessages(started).join("\n\n") : withoutAgentMessages(started)),
		run: shownRun,
		sent: part?.messages ?? sent ?? [],
		goesOn: part?.goesOn === true,
		// Nobody ran it: there is no time or usage to show.
		usage: summary?.problem ? undefined : (summary?.usage ?? live?.end?.usage),
		durationMs: summary?.problem ? undefined : (summary?.durationMs ?? live?.end?.durationMs),
		stored,
		retry,
		liveTools,
		tools,
		// The stored count when the host kept one; else what the live pushes or the loaded steps show.
		toolCount: summary?.toolCalls ?? tools?.length ?? null,
		answer: part ? part.answer.trim() : result?.text ? subagentAnswer(result.text) : "",
		// What a stopped one says is for its agent.
		problem: verdict === "stopped" || verdict === "stopped-by-agent" ? undefined : summary?.problem,
		// The other hints speak of the chat's own message; when to try again holds for a subagent too.
		error: verdict === "stopped" || verdict === "stopped-by-agent" ? undefined : [failureText(t, { failure, error: part?.error }), failure?.retryAt && providerFailureHint(t, locale, failure)].filter(Boolean).join(". "),
	};
}

type SubagentView = ReturnType<typeof useSubagentView>;

/** The child's facts at a glance: model · tools · time · tokens · cost, each only when known. The cost never truncates. */
function SubagentMeta({ view }: { view: SubagentView }) {
	const t = useT();
	const [locale] = useLocale();
	const { usage, durationMs, toolCount, modelName, fork } = view;
	const tokens = usage ? usage.input + usage.cacheRead + usage.cacheWrite + usage.output : 0;
	const parts = [
		modelName,
		toolCount ? t.plural("harnessSubagent.toolCount", toolCount) : null,
		durationMs !== undefined ? formatSubagentDuration(durationMs, locale) : null,
		usage ? t("harnessSubagent.tokensTotal", { tokens: formatTokens(tokens) }) : null,
	].filter((part): part is string => !!part);
	// Nothing for a run that spent nothing; on a subscription only a copy of the chat names it here.
	const cost = usage && tokens > 0 && (usage.billing === "api" || fork) ? costWord(t, usage, fork) : null;
	if (!parts.length && !cost) return null;
	// A narrow screen keeps only a sum of money; the rest is in the card's body.
	const narrow = cost && usage?.billing === "api" ? "" : "max-sm:hidden";
	return (
		<span className={`flex min-w-0 items-center gap-1 text-xs tabular-nums text-fg-3 ${narrow}`} title={[...parts, cost].filter(Boolean).join(" · ")}>
			{parts.length > 0 && <span className="min-w-0 truncate max-sm:hidden" data-testid="harness-subagent-meta">{parts.join(" · ")}</span>}
			{parts.length > 0 && cost && <span aria-hidden="true" className="max-sm:hidden">·</span>}
			{cost && <span className="shrink-0" data-testid="harness-subagent-cost">{cost}</span>}
		</span>
	);
}

/** The kind, label, verdict, scout mark and facts: the card's one line, and its tab's heading. */
function SubagentHeadline({ view, trailing, facts = true }: { view: SubagentView; trailing?: React.ReactNode; facts?: boolean }) {
	const t = useT();
	const { verdict, phase, label, role, own, fork, run } = view;
	const word = t(phase ? SUBAGENT_STATE[phase] : VERDICT_WORD[verdict]);
	return (
		<>
			{/* One line, as the mockup: the label keeps its length up to 60% of the row, then the facts truncate first. */}
			<span className={`flex min-w-0 items-center gap-2 ${facts ? "max-w-[60%] flex-none max-sm:max-w-none max-sm:flex-1" : "flex-1"}`}>
				<HarnessIcon name="bot" className="size-3.5 shrink-0 text-agent" />
				<span className={facts ? "shrink-0 rounded-full bg-agent/15 px-2 py-px text-micro font-semibold text-agent max-sm:sr-only" : "sr-only"}>{own?.name ?? (role === "reviewer" ? t("subagentRoles.builtInReviewer") : t("harnessSubagent.kind"))}</span>
				<span className="min-w-0 flex-1 truncate text-sm font-semibold text-fg" data-testid="harness-subagent-label">{plainRefs(label)}</span>
				{fork && <ForkMark textClass="max-sm:sr-only" />}
				{run && <span className="shrink-0 rounded-full bg-raised px-1.5 text-micro tabular-nums text-fg-3" data-testid="harness-subagent-run">{t("harnessSubagent.run", { number: String(run) })}</span>}
			</span>
			{/* Verdict, facts and the open mark stay together at the end edge, whatever the facts hold. */}
			<span className="ms-auto flex min-w-0 items-center gap-2 max-sm:shrink-0" data-testid="harness-subagent-trailing">
				<span className="flex shrink-0 items-center gap-1 text-xs text-fg-3" data-testid="harness-subagent-verdict">
					{phase ? <SubagentStateMark state={phase} /> : <VerdictMark verdict={verdict} />}
					{word}
				</span>
				{(role === "scout" || role === "vision") && <span className="shrink-0 rounded-full bg-raised px-1.5 text-micro text-fg-3 max-sm:sr-only">{t("harnessSubagent.readOnly")}</span>}
				{facts && <SubagentMeta view={view} />}
				{trailing}
			</span>
		</>
	);
}

/** Who did the work: the role the agent asked for, and what the user chose for it. */
function SubagentFacts({ view }: { view: SubagentView }) {
	const t = useT();
	const { role, own, fork, route, model, modelName, usage, durationMs } = view;
	const asked = (what: SubagentAsked) => route?.asked?.includes(what) && <span className="text-fg-3"> · {t("subagentRoles.detailAsked")}</span>;
	const rows: [TranslationKey, React.ReactNode][] = [["subagentRoles.detailRole", own && role !== "reviewer" ? <>{own.name}<span className="text-fg-3"> · {t("subagentKinds.yours")} · {t(ACCESS_NAME[ROLE_ACCESS[role]])}</span></> : t(ROLE_NAME[role])]];
	if (fork) rows.push(["harnessSubagent.detailContext", t("harnessSubagent.forkHint")]);
	if (model) rows.push(["subagentRoles.detailModel", <>{modelName}{modelName !== model && <span className="text-fg-3"> ({model})</span>}{asked("model")}</>]);
	if (route) {
		rows.push(["subagentRoles.detailAccount", <><StoredAccountName accountId={route.accountId} stored={route.accountLabel} provider={route.model.provider} />{route.auto && ` · ${t("subagentRoles.auto")}`}{route.from === "attempt" && <span className="text-fg-3"> · {t("subagentRoles.detailAttempt")}</span>}</>]);
		rows.push(["harness.effort", <>{route.thinkingLevel ? t(effortLabelKey(route.thinkingLevel)) : t("harness.effortDefault")}{asked("effort")}</>]);
	}
	if (usage && durationMs !== undefined) rows.push(["subagentRoles.detailUsage", <UsageLine usage={usage} durationMs={durationMs} fork={fork} />]);
	return (
		<dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs" data-testid="harness-subagent-facts">
			{rows.map(([name, value]) => (
				<Fragment key={name}>
					<dt className="text-fg-3">{t(name)}</dt>
					<dd className="min-w-0 break-words text-fg-2">{value}</dd>
				</Fragment>
			))}
		</dl>
	);
}

/** Why it ended without its answer: in the user's language where dev3 knows, else the provider's own words. */
function SubagentFailure({ view: { problem, error } }: { view: SubagentView }) {
	if (!problem && !error) return null;
	return <p className="min-w-0 whitespace-pre-wrap break-words text-xs text-danger-strong" data-testid="harness-subagent-error">{problem ? <RouteProblemText problem={problem} /> : error}</p>;
}

/** What the child was asked, who did it, its own tool calls and its answer. */
function SubagentBody({ view, projectId, taskId, fill = false, showFailure = true }: { view: SubagentView; projectId: string; taskId: string; fill?: boolean; showFailure?: boolean }) {
	const t = useT();
	const { summary, cardKey, verdict, task, stored, retry, liveTools, tools, answer, runId, subagentId, run, sent, goesOn } = view;
	const childRunning = verdict === "running";
	// A tab has the height for all of it; the card keeps each part short.
	const taskBox = fill ? "" : "max-h-40 overflow-auto";
	const answerBox = fill ? "" : "max-h-80 overflow-auto";
	return (
		<>
			{task && (
				<div className="min-w-0">
					<h4 className="text-xs font-medium text-fg-3">{t(run ? "harnessSubagent.fromAgent" : "harnessSubagent.task")}</h4>
					<p className={`mt-1 ${taskBox} whitespace-pre-wrap break-words text-xs leading-relaxed text-fg-2`} data-testid="harness-subagent-task"><TaskRefText text={task} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></p>
				</div>
			)}
			{sent.length > 0 && (
				<div className="min-w-0">
					<h4 className="text-xs font-medium text-fg-3">{t.plural("harnessSubagent.messages", sent.length)}</h4>
					<ul className={`mt-1 flex min-w-0 flex-col gap-1.5 ${taskBox}`} data-testid="harness-subagent-messages">
						{sent.map((text, index) => (
							<li key={index} className="min-w-0 whitespace-pre-wrap break-words text-xs leading-relaxed text-fg-2"><TaskRefText text={text} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></li>
						))}
					</ul>
				</div>
			)}
			{goesOn && <p className="text-xs text-fg-3" data-testid="harness-subagent-goes-on">{t("harnessSubagent.goesOn")}</p>}
			<SubagentFacts view={view} />
			{summary && summary.notRun > 0 && <p className="text-xs text-warning-strong" data-testid="harness-subagent-not-run">{t.plural("harnessSubagent.notRun", summary.notRun)}</p>}
			{showFailure && <SubagentFailure view={view} />}
			<div className="flex min-w-0 flex-col gap-1.5">
				<h4 className="text-xs font-medium text-fg-3">{t("harnessSubagent.steps")}</h4>
				{!tools && stored?.status === "loading" && <p className="text-xs text-fg-muted">{t("harnessSubagent.loading")}</p>}
				{!tools && stored?.status === "failed" && (
					<p className="flex flex-wrap items-center gap-2 text-xs text-danger">
						{t("harnessSubagent.loadFailed")}
						<button type="button" className={SMALL_ACTION} onClick={retry} data-testid="harness-subagent-retry">{t("harness.retry")}</button>
					</p>
				)}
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
							abortTarget={runId !== null && subagentId ? { runId, toolCallId: tool.id, subagentId } : undefined}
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

/** A subagent's dock tab: the card's line as its heading, then all of it; its steps open in place, never as more tabs. */
export function SubagentDetail({ fill = true, ...props }: SubagentCardProps & { fill?: boolean }) {
	const view = useSubagentView(props, () => true);
	const { projectId, taskId } = props;
	return (
		<InlineToolsContext.Provider value={true}>
			{fill && (
				<div className="flex min-w-0 items-center gap-2" data-testid="harness-subagent-detail" data-subagent-card={view.cardKey} data-state={view.verdict}>
					<SubagentHeadline view={view} facts={false} />
					{view.stoppable && view.subagentId && <StopSubagentButton projectId={projectId} taskId={taskId} subagentId={view.subagentId} label={view.label} stopping={view.phase === "stopping"} />}
				</div>
			)}
			<SubagentBody view={view} projectId={projectId} taskId={taskId} fill={fill} />
		</InlineToolsContext.Provider>
	);
}

/**
 * What a `subagent` call did: started a child, wrote to one or stopped it. A line, not a card: the child shows above the
 * message box, then as its result. Its agent's words to it stand under the line.
 */
export function SubagentLaunch({ result, args, state, projectId, taskId }: Pick<ToolCardProps, "result" | "args" | "state" | "projectId" | "taskId">) {
	const t = useT();
	const started = result?.subagentStarted;
	const to = typeof args.to === "string" ? args.to : "";
	const label = started?.label ?? (typeof args.label === "string" && args.label ? args.label : to);
	const did: TranslationKey = !started ? (to ? (args.stop === true ? "harnessSubagent.stopping" : "harnessSubagent.writing") : "harnessSubagent.starting")
		: started.act === "stop" ? "harnessSubagent.didStop" : started.act === "message" ? "harnessSubagent.didWrite" : started.run ? "harnessSubagent.didContinue" : started.choosing ? "harnessSubagent.requested" : "harnessSubagent.started";
	const words = to && typeof args.task === "string" ? args.task.trim() : "";
	const line = (
		<p className="flex min-h-5 min-w-0 items-center gap-2 text-xs text-fg-3" data-testid="harness-subagent-launch" data-subagent-id={started?.subagentId} data-act={started?.act ?? (started?.run ? "continue" : undefined)} data-state={state}>
			<HarnessIcon name="bot" className="size-3.5 shrink-0 text-agent" />
			<span className="shrink-0">{t(did)}</span>
			<span className="min-w-0 truncate font-medium text-fg-2" title={plainRefs(label) || undefined}><TaskRefText text={visibleApprovalText(label)} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></span>
		</p>
	);
	if (!words) return line;
	return (
		<div className={`${HARNESS_FIT} flex min-w-0 flex-col gap-0.5`}>
			{line}
			<p className="line-clamp-3 min-w-0 whitespace-pre-wrap break-words ps-[1.375rem] text-xs leading-relaxed text-fg-2" title={plainRefs(words)} data-testid="harness-subagent-words"><TaskRefText text={words} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></p>
		</div>
	);
}

/** A finished subagent's result, where the agent got it or will. */
export const SubagentResultCard = memo(function SubagentResultCard({ part, projectId, taskId }: { part: HarnessSubagentPart; projectId: string; taskId: string }) {
	return <SubagentCard {...subagentResultItem(part, projectId, taskId)} />;
});

/** A finished subagent as its card and its dock tab show it. */
export function subagentResultItem(part: HarnessSubagentPart, projectId: string, taskId: string): SubagentCardProps {
	const { subagentId, label, role, outcome } = part.subagent;
	return { id: part.toolCallId, name: SUBAGENT_TOOL, args: { label, role }, state: outcome === "settled" ? "done" : "failed", projectId, taskId, subagentId, part };
}

/** A subagent at work, as its details show it. */
export function activeSubagentItem(child: HarnessActiveSubagent, projectId: string, taskId: string): SubagentCardProps {
	const { subagentId, toolCallId, label, role, own, fork, run, messages, task, state, elsewhere, route } = child;
	return { id: toolCallId, name: SUBAGENT_TOOL, args: { label, role, task }, state: "running", projectId, taskId, subagentId, phase: state, ...(elsewhere ? { elsewhere } : {}), ...(own ? { own } : {}), ...(fork ? { fork } : {}), ...(run ? { run } : {}), ...(messages ? { messages } : {}), ...(route ? { route } : {}) };
}

/**
 * One subagent's result as a collapsed card: what it was asked, how it went and what it cost. Open, it lists the
 * child's own tool calls. Where the task shows a dock, it opens as a dock tab instead. A `subagent` call an older dev3
 * ran inside the turn keeps its result in the call: its tab is keyed by its message and card key, as its id may repeat.
 */
export const SubagentCard = memo(function SubagentCard(props: SubagentCardProps) {
	const { id, projectId, taskId, part } = props;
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
	const open = isOpen(cardKey);
	const itemId = part ? childItemId(cardKey) : subagentItemId(scopedItemId(scope, cardKey));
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

	const glyph = asTab ? (
		// Opens in the dock beside the chat: the mockup's inspector mark.
		<svg viewBox="0 0 16 16" aria-hidden="true" className="size-3.5 shrink-0 text-agent" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
			<rect x="2" y="3" width="12" height="10" rx="1.5" />
			<path d="M10 3v10" />
		</svg>
	) : (
		<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
			<path d="M6 4l4 4-4 4" />
		</svg>
	);
	const mark = <span className={SMALL_ACTION_MARK}>{glyph}</span>;
	const restartable = part && subagentId && RESTARTABLE.has(verdict);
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
			<button
				type="button"
				aria-expanded={asTab ? undefined : open}
				aria-controls={asTab ? undefined : bodyId}
				aria-current={selected || undefined}
				onClick={onClick}
				className="flex min-h-10 w-full min-w-0 items-center gap-2 rounded-xl px-3 py-2 text-start transition-colors hover:bg-agent/10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]"
			>
				<SubagentHeadline view={view} trailing={mark} />
			</button>
			{restartable && (
				<div className="flex min-w-0 flex-wrap items-center justify-end gap-2 px-3 pb-2.5 max-sm:gap-[12px]" data-testid="harness-subagent-failure">
					<div className={`min-w-0 flex-1 basis-48 ${view.problem ? "" : "line-clamp-3"}`}><SubagentFailure view={view} /></div>
					{view.summary?.failure?.session === "aws-sso" && <SubagentAwsSignIn projectId={projectId} taskId={taskId} runId={subagentId} />}
					<RestartSubagentButton projectId={projectId} taskId={taskId} subagentId={subagentId} label={view.label} />
				</div>
			)}
			{!asTab && (
				<div id={bodyId} hidden={!open} className={open ? "flex min-w-0 flex-col gap-3 px-3 pb-3" : undefined} data-testid="harness-subagent-body">
					{open && <SubagentBody view={view} projectId={projectId} taskId={taskId} showFailure={!restartable} />}
				</div>
			)}
		</section>
	);
});
