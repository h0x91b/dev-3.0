import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HarnessApproval, HarnessApprovalBinding, HarnessApprovalDecision, HarnessBlock } from "../../shared/harness-conversation";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { TaskRefText } from "../components/TaskRefText";
import { type TFunction, useLocale, useT } from "../i18n";
import { ApprovalFiles, plainApproval } from "./ApprovalFiles";
import { errorText } from "./error-text";
import { clockMinute } from "./StreamRow";
import { ToolCardChain } from "../harness-slots/tool-renderers";
import { APPROVAL_DECISION, DecisionIcon, DOCKED_ACTIONS, DOCKED_CARD, DOCKED_EYEBROW } from "./DecisionDock";

interface ApprovalCardProps {
	approval: HarnessApproval;
	onDecide: (binding: HarnessApprovalBinding, run: boolean) => Promise<void>;
	/** Shown in the decision dock: amber frame, its kind named, its buttons pinned. */
	docked?: boolean;
	projectId?: string;
	taskId?: string;
	/** Another task asks, named as text with its ref: this chat only shows the question. */
	from?: string;
}

const EXPIRED_KEY = { head: "harness.approvalExpiredHead", age: "harness.approvalExpiredAge" } as const;

/** One command for a task in the user's own folder: they may not know what a command is. */
const isPlainCommand = ({ folder, calls }: HarnessApproval): boolean => !!folder && calls.length === 1 && calls[0].name === "bash";

/** What is asked, as the card and the bar above it name it. */
export function approvalHeading(t: TFunction, approval: HarnessApproval): string {
	return plainApproval(t, approval)?.heading ?? t(isPlainCommand(approval) ? "approvalFile.command" : approval.calls.length === 1 ? "harness.approvalHeadingOne" : "harness.approvalHeading");
}

/**
 * The batch the agent parked (H4b-2a): the host decides, the card only asks. Run is secondary and Don't run a ghost:
 * neither is pre-focused; only a new file in a plain folder makes it the main button. There is no "always allow" (UX plan). Every call shows in full, as it would run
 * (review 2577 W5); a batch that cannot be shown, or that expired, offers no Run at all.
 */
export function ApprovalCard({ approval, onDecide, docked = false, projectId, taskId, from }: ApprovalCardProps) {
	const t = useT();
	const [locale] = useLocale();
	const [sending, setSending] = useState(false);
	const inFlight = useRef(false);
	const [error, setError] = useState<string | null>(null);
	const first = approval.calls[0]?.toolCallId ?? "";
	const headingId = `harness-approval-${first}`;
	const subagentId = `${headingId}-subagent`;
	const fromId = `${headingId}-from`;
	useEffect(() => setError(null), [first]);
	const decide = async (run: boolean) => {
		if (inFlight.current) return;
		inFlight.current = true;
		setSending(true);
		setError(null);
		try {
			await onDecide({ parkedAt: approval.parkedAt, argsHashes: approval.calls.map((call) => call.argsHash) }, run);
		} catch (err) {
			setError(t("harness.sendFailed", { error: errorText(t, err) }));
		} finally {
			inFlight.current = false;
			setSending(false);
		}
	};
	const plain = plainApproval(t, approval);
	const button = "min-h-9 text-sm max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]";
	const actions = (
		<div className={`flex flex-wrap items-center gap-2 ${docked ? DOCKED_ACTIONS : "mt-2.5"}`} data-testid="harness-approval-actions">
			{approval.reviewable ? (
				<button type="button" disabled={sending} onClick={() => void decide(true)} className={plain?.safe ? `primary ${button}` : button}>
					{plain?.yes ?? t("harness.approvalRun")}
				</button>
			) : (
				<p className="w-full text-xs text-fg-3 text-pretty" data-testid="harness-approval-too-large">
					{t("harness.approvalTooLarge")}
				</p>
			)}
			{/* Alone, a ghost button reads as text: it takes Run's shape when Run is gone. */}
			<button
				type="button"
				disabled={sending}
				onClick={() => void decide(false)}
				className={approval.reviewable ? `ghost ${button}` : button}
				data-testid="harness-approval-deny"
			>
				{plain?.no ?? t("harness.approvalDeny")}
			</button>
		</div>
	);
	// Docked, the note comes before the pinned buttons, so nothing sits under them.
	const note = (
		<p className="mt-2 text-xs text-fg-3 text-pretty" data-testid={approval.live ? "harness-approval-live" : "harness-approval-write"}>
			{approval.live
				? t(from ? "harness.approvalTaskLiveWaits" : approval.subagent ? "harness.approvalSubagentLiveWaits" : "harness.approvalLiveWaits", {
						time: clockMinute(approval.live.until, locale)?.minute ?? "",
					})
				: t(from ? "harness.approvalTaskWaits" : "harness.approvalWriteDeclines")}
		</p>
	);
	const failure = error && (
		<p role="alert" className="mt-2 text-xs text-danger">
			{error}
		</p>
	);
	return (
		<section className={`dev3-ui card ${docked ? DOCKED_CARD : ""}`} aria-labelledby={[from && fromId, approval.subagent && subagentId, headingId].filter(Boolean).join(" ")} data-testid="harness-approval">
			{docked && (
				<p className={`mb-1.5 flex items-center gap-1.5 ${DOCKED_EYEBROW}`}>
					<DecisionIcon decisionKey={APPROVAL_DECISION} />
					{t(approval.folder ? "approvalFile.kind" : "harness.dockApprovalKind")}
				</p>
			)}
			{from && (
				<p id={fromId} className="mb-1 text-xs text-fg-2 text-pretty" data-testid="harness-approval-from">
					<TaskRefText text={from} contextProjectId={projectId} taskId={taskId && harnessOwnerTaskId(taskId)} pathLinks={false} />
				</p>
			)}
			{approval.subagent && (
				<p id={subagentId} className="mb-1 text-xs text-fg-3 text-pretty" data-testid="harness-approval-subagent">
					<TaskRefText text={t("harness.approvalFromSubagent", { label: approval.subagent.label })} contextProjectId={projectId} taskId={taskId && harnessOwnerTaskId(taskId)} pathLinks={false} />
				</p>
			)}
			<h4 id={headingId} className={docked ? "text-sm font-semibold text-fg" : "text-xs font-semibold text-fg-3"}>
				{/* "this" or "these" follows exactly one call, not a CLDR category (Russian "one" also covers 21). */}
				{approvalHeading(t, approval)}
			</h4>
			{isPlainCommand(approval) && <p className="mt-1 text-sm text-fg-2 text-pretty">{t("approvalFile.commandBody")}</p>}
			{plain ? <ApprovalFiles files={plain.files} /> : <ul className="mt-1.5 flex flex-col gap-2" data-testid="harness-approval-calls">
				{approval.calls.map((call) => (
					<li key={call.toolCallId} className="flex min-w-0 flex-col gap-1">
						{call.detail !== null ? (
							<>
								<ApprovalDetail name={call.name} detail={call.detail} />
								{call.title && <p className="text-xs text-fg-3 text-pretty [overflow-wrap:anywhere]" data-testid="harness-approval-title">{t("harness.approvalTitle", { title: call.title })}</p>}
							</>
						) : (
							<>
							<span className="font-mono text-xs text-fg-3">{call.name}</span>
							<p className="text-xs text-fg-3 text-pretty" data-testid="harness-approval-unshown">
								{call.summary}
							</p>
						</>
						)}
					</li>
				))}
			</ul>}
			{approval.expired ? (
				<p className="mt-2 text-xs text-fg-3 text-pretty" data-testid="harness-approval-expired">
					{t(EXPIRED_KEY[approval.expired])}
				</p>
			) : docked ? (
				<>
					{note}
					{failure}
					{actions}
				</>
			) : (
				<>
					{actions}
					{note}
				</>
			)}
			{!docked && failure}
		</section>
	);
}

/**
 * One call's arguments in full. The line count is always in view and a box that scrolls says so, so nothing that runs
 * sits unseen below the fold (review 2577 D1); the host already made invisible characters and long gaps visible.
 */
function ApprovalDetail({ name, detail }: { name: string; detail: string }) {
	const t = useT();
	const box = useRef<HTMLPreElement>(null);
	const [overflows, setOverflows] = useState(false);
	const lines = detail.split("\n").length;
	useLayoutEffect(() => {
		const element = box.current;
		if (!element) return;
		const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [detail]);
	return (
		<>
			<span className="font-mono text-xs text-fg-3">
				{name}
				{lines > 1 && <span className="font-sans" data-testid="harness-approval-lines"> · {t.plural("harness.approvalLines", lines)}</span>}
			</span>
			<pre
				ref={box}
				tabIndex={0}
				role="region"
				aria-label={t("harness.approvalArgsLabel", { tool: name })}
				className="max-h-60 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md bg-base px-2.5 py-2 font-mono text-xs leading-relaxed text-fg-2"
				data-testid="harness-approval-detail"
			>
				{detail}
			</pre>
			{overflows && (
				<p className="text-xs text-fg-3 text-pretty" data-testid="harness-approval-more">
					{t("harness.approvalScrollMore")}
				</p>
			)}
		</>
	);
}

const DECISION_KEY = {
	run: "harness.approvalRan",
	deny: "harness.approvalDenied",
	replaced: "harness.approvalReplaced",
	expired: "harness.approvalExpired",
	changed: "harness.approvalChanged",
	unknown: "harness.approvalUnknown",
} as const satisfies Record<HarnessApprovalDecision, string>;

/** What came of a parked batch: the calls dev3 ran after the user's Run, or one line saying none ran. */
export function ApprovalRecord({ decision, blocks, projectId, taskId }: { decision: HarnessApprovalDecision; blocks: HarnessBlock[]; projectId: string; taskId: string }) {
	const t = useT();
	return (
		<article className="flex min-w-0 flex-col gap-2" data-testid="harness-approval-record" data-decision={decision}>
			<p className="text-xs text-fg-3">{t(DECISION_KEY[decision] ?? "harness.approvalChanged")}</p>
			{blocks.map((block) =>
				block.kind === "tool" ? (
					<ToolCardChain
						key={block.id}
						id={block.id}
						name={block.name}
						args={block.args}
						result={block.result}
						state={block.result ? (block.result.isError ? "failed" : "done") : "unfinished"}
						projectId={projectId}
						taskId={taskId}
					/>
				) : null,
			)}
		</article>
	);
}
