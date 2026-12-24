/** What an approval's card shows of the calls that wait: each in full, or none of the batch may run. */
import type { HarnessApproval, HarnessApprovalBinding, HarnessApprovalCall, HarnessParkedCall } from "../../shared/harness-conversation";
import { visibleApprovalText } from "../../shared/visible-text";
import { argsHash, visibleSummary } from "./approvals";
import type { HarnessConfirmMessage } from "./protocol";
import type { StoredToolCall } from "./transcript";

/** A parked call longer than this is not shown on its card, and the batch offers no Run (review 2577 W5). */
export const APPROVAL_DETAIL_LIMIT = 20_000;

/** A live confirm the user can answer once; it goes to the run that asked. */
export interface LiveApproval {
	confirmId: string;
	approval: HarnessApproval;
	answered: boolean;
	/** Its card is the one the user sees; another of the chat's holds it back, and its time to answer with it. */
	shown: boolean;
}

export function sameBatch(parked: { parkedAt: string; calls: readonly HarnessParkedCall[] }, binding: HarnessApprovalBinding): boolean {
	return (
		parked.parkedAt === binding.parkedAt &&
		parked.calls.length === binding.argsHashes.length &&
		parked.calls.every((call, index) => call.argsHash === binding.argsHashes[index])
	);
}

/** A bash command as is (it is what runs), any other call's arguments as JSON, made visible; null past the limit. */
export function approvalDetail(call: StoredToolCall): string | null {
	const args = call.arguments as Record<string, unknown> | null;
	const onlyCommand = call.name === "bash" && typeof args?.command === "string" && Object.keys(args).length === 1;
	const text = visibleApprovalText(onlyCommand ? (args.command as string) : JSON.stringify(call.arguments ?? {}, null, 2));
	return text.length > APPROVAL_DETAIL_LIMIT ? null : text;
}

/** The card of a confirm that just opened. What it shows is what the worker hashed: arguments that do not hash back offer no Run. */
export function liveApproval(message: Extract<HarnessConfirmMessage, { type: "confirm" }>, now: number, windowMs: number, subagent?: { id: string; label: string }): LiveApproval {
	const calls: HarnessApprovalCall[] = message.calls.map(({ arguments: args, ...call }) => ({
		...call,
		summary: visibleSummary(call.summary),
		detail: argsHash(args) === call.argsHash ? approvalDetail({ id: call.toolCallId, name: call.name, arguments: args }) : null,
	}));
	return {
		confirmId: message.confirmId,
		answered: false,
		shown: true,
		approval: {
			calls,
			parkedAt: new Date(now).toISOString(),
			expired: null,
			reviewable: calls.length > 0 && calls.every((call) => call.detail !== null),
			live: { until: new Date(now + windowMs).toISOString() },
			...(subagent ? { subagent } : {}),
		},
	};
}

/** Whether the user's answer names this confirm and may be given: a Run needs every call shown. */
export function answers(live: LiveApproval, binding: HarnessApprovalBinding, run: boolean): boolean {
	return !live.answered && sameBatch(live.approval, binding) && (!run || live.approval.reviewable);
}
