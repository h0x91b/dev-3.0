import { useEffect, useRef, useState } from "react";
import type { HarnessApproval, HarnessApprovalDecision, HarnessBlock } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { ToolCard } from "./HarnessBlocks";

interface ApprovalCardProps {
	approval: HarnessApproval;
	onDecide: (toolCallId: string, run: boolean) => Promise<void>;
}

/**
 * The batch the agent parked (H4b-2a): the host decides, the card only asks. Run is secondary and Don't run a ghost:
 * neither is pre-focused, and there is no "always allow" (UX plan). An expired batch offers no Run at all.
 */
export function ApprovalCard({ approval, onDecide }: ApprovalCardProps) {
	const t = useT();
	const [sending, setSending] = useState(false);
	const inFlight = useRef(false);
	const [error, setError] = useState<string | null>(null);
	const first = approval.calls[0]?.toolCallId ?? "";
	const headingId = `harness-approval-${first}`;
	useEffect(() => setError(null), [first]);
	const decide = async (run: boolean) => {
		if (inFlight.current) return;
		inFlight.current = true;
		setSending(true);
		setError(null);
		try {
			await onDecide(first, run);
		} catch (err) {
			setError(t("harness.sendFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			inFlight.current = false;
			setSending(false);
		}
	};
	const button = "min-h-9 rounded-lg px-3 py-1.5 text-sm active:scale-[0.96] transition-transform disabled:cursor-not-allowed disabled:opacity-60 max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]";
	return (
		<section className="rounded-xl bg-raised px-3.5 py-3 shadow-[0_0_0_1px_rgb(var(--border-default))]" aria-labelledby={headingId} data-testid="harness-approval">
			<h4 id={headingId} className="text-xs font-semibold text-fg-3">
				{t("harness.approvalHeading")}
			</h4>
			<ul className="mt-1.5 flex flex-col gap-1" data-testid="harness-approval-calls">
				{approval.calls.map((call) => (
					<li key={call.toolCallId} className="break-words font-mono text-xs text-fg-2">
						{call.summary}
					</li>
				))}
			</ul>
			{approval.expired ? (
				<p className="mt-2 text-xs text-fg-muted text-pretty" data-testid="harness-approval-expired">
					{t(approval.expired === "age" ? "harness.approvalExpiredAge" : "harness.approvalExpiredHead")}
				</p>
			) : (
				<div className="mt-2.5 flex flex-wrap gap-2">
					<button
						type="button"
						disabled={sending}
						onClick={() => void decide(true)}
						className={`${button} bg-elevated text-fg shadow-[0_0_0_1px_rgb(var(--border-default))] hover:bg-elevated-hover`}
					>
						{t("harness.approvalRun")}
					</button>
					<button type="button" disabled={sending} onClick={() => void decide(false)} className={`${button} text-fg-2 hover:bg-raised-hover hover:text-fg`}>
						{t("harness.approvalDeny")}
					</button>
				</div>
			)}
			{error && (
				<p role="alert" className="mt-2 text-xs text-danger">
					{error}
				</p>
			)}
		</section>
	);
}

const DECISION_KEY = {
	run: "harness.approvalRan",
	deny: "harness.approvalDenied",
	replaced: "harness.approvalReplaced",
	expired: "harness.approvalExpired",
	changed: "harness.approvalChanged",
} as const satisfies Record<HarnessApprovalDecision, string>;

/** What came of a parked batch: the calls dev3 ran after the user's Run, or one line saying none ran. */
export function ApprovalRecord({ decision, blocks, projectId, taskId }: { decision: HarnessApprovalDecision; blocks: HarnessBlock[]; projectId: string; taskId: string }) {
	const t = useT();
	return (
		<article className="flex min-w-0 flex-col gap-2" data-testid="harness-approval-record" data-decision={decision}>
			<p className="text-xs text-fg-muted">{t(DECISION_KEY[decision] ?? "harness.approvalChanged")}</p>
			{blocks.map((block) =>
				block.kind === "tool" ? (
					<ToolCard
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
