import { APPROVAL_REASON_MAX_LENGTH, normalizeApprovalReason, USER_WORDS_MAX_LENGTH } from "../shared/approval-reason";
import type { ParsedArgs } from "./args";
import { exitUsage } from "./output";

/**
 * `--reason "<text>"`: why the agent asks, shown in the approval dialog.
 * Refused rather than trimmed when too long, so the agent learns its text was cut.
 */
export function readReasonFlag(args: ParsedArgs): { reason?: string } {
	const reason = readTextFlag(args, "reason", "why you ask", APPROVAL_REASON_MAX_LENGTH);
	return reason === undefined ? {} : { reason };
}

/** `--user-asked "<their words>"`: the user's own words that closed the task. */
export function readUserAskedFlag(args: ParsedArgs): { userAsked?: string } {
	const userAsked = readTextFlag(args, "user-asked", "their words", USER_WORDS_MAX_LENGTH);
	return userAsked === undefined ? {} : { userAsked };
}

function readTextFlag(args: ParsedArgs, flag: string, what: string, max: number): string | undefined {
	const raw = args.flags[flag];
	if (raw === undefined) return undefined;
	if (raw === "true") exitUsage(`--${flag} needs the text as its value: --${flag} "${what}".`);
	const length = [...raw.trim()].length;
	if (length > max) {
		exitUsage(`--${flag} is ${length} characters; the limit is ${max}. A sentence or two is enough.`);
	}
	const text = normalizeApprovalReason(raw);
	if (!text) exitUsage(`--${flag} must not be empty.`);
	return text;
}
