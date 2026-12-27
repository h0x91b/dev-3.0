import { sendRequest } from "./socket-client";
import { exitError } from "./output";
import type { PendingApprovalSummary } from "../shared/agent-approval";
import { LAUNCH_PREPARATION_REPORT_BUDGET_MS } from "../shared/launch-preparation";
import { DICTATION_HOLD_MIN_MS, LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS, LAUNCH_DIALOG_MAX_WAIT_MS, LAUNCH_DIALOG_SHORT_PAUSE_MS, UNSOLICITED_DIALOG_IDLE_MS } from "../shared/agent-approval";

export const BASE_TIMEOUT_MS = 10 * 60 * 1000;
/** What the wait must have left once the app has approved by itself, so the CLI reports the real outcome. */
const GRACE_MS = 2 * 60 * 1000;

export async function launchApprovalTimeoutMs(socketPath: string): Promise<number> {
	try {
		const resp = await sendRequest(socketPath, "approval.policy", {}, { timeoutMs: 5_000, connectAttempts: 1 });
		if (!resp.ok) return BASE_TIMEOUT_MS;
		const policy = resp.data as { autoApproveMs?: unknown; startWithinMs?: unknown };
		const deadline = Math.max(...[policy.autoApproveMs, policy.startWithinMs].map((ms) => (typeof ms === "number" && Number.isFinite(ms) ? ms : 0)));
		return deadline > 0 ? Math.max(BASE_TIMEOUT_MS, deadline + GRACE_MS) : BASE_TIMEOUT_MS;
	} catch {
		return BASE_TIMEOUT_MS;
	}
}

/** A task launch also waits for the launched task's preparation to settle before the app answers. */
export async function launchAndPrepareTimeoutMs(socketPath: string): Promise<number> {
	return await launchApprovalTimeoutMs(socketPath) + LAUNCH_PREPARATION_REPORT_BUDGET_MS;
}

export function isLaunchWaitTimeout(err: unknown): boolean {
	return err instanceof Error && err.message.startsWith("Socket timeout");
}

/** Why a launch request got no answer, asked of the app right after the wait ran out: it keeps the request for 10 s more. */
export async function whyLaunchUnanswered(socketPath: string, mine: (request: PendingApprovalSummary) => boolean): Promise<string> {
	let requests: PendingApprovalSummary[];
	try {
		const resp = await sendRequest(socketPath, "approvals.list", {}, { timeoutMs: 5_000, connectAttempts: 1 });
		if (!resp.ok) throw new Error(resp.error);
		requests = (resp.data as { requests: PendingApprovalSummary[] }).requests;
	} catch {
		return "The app did not say why. Check the task before you ask again.";
	}
	const request = requests.find((r) => r.kind === "launch" && mine(r));
	if (!request) return "The app has no unanswered request for it any more: it was answered and is still being carried out, or it was withdrawn. Check the task before you ask again.";
	if (request.heldByUser) return "The user has touched the dialog in dev3 and has not answered yet. It stays open, and a later answer still counts.";
	if (request.shown) return "The dialog is on screen in dev3 and nobody has answered it. It stays open, and a later answer still counts.";
	return "Its dialog never reached the screen: the user was busy in dev3, or another dialog or a full-screen viewer was open. dev3 withdraws the request now and starts nothing. Ask again later; Settings has a time limit after which a launch starts by itself.";
}

/** The wait ran out: say in plain words what the request is waiting for. */
export async function exitLaunchTimeout(socketPath: string, taskId: string, what: string): Promise<never> {
	return exitError(`No answer to the ${what} request in time`, await whyLaunchUnanswered(socketPath, (request) => request.taskId.startsWith(taskId)));
}

export const WAIT_HEARTBEAT_MS = 60_000;
/** A wait still running after this is a dialog the user has to answer. */
export const IDLE_HINT_AFTER_MS = 3_000;

/**
 * Prints a line every minute while an approval wait runs. Gemini CLI kills a shell
 * command after 300 s without output, which would drop a ten-minute wait mid-way.
 *
 * Says once, early, why no dialog may be up yet: a person who typed the command in
 * a task's own terminal would otherwise watch nothing happen for 15 s.
 */
export async function withWaitHeartbeat<T>(wait: Promise<T>): Promise<T> {
	const started = Date.now();
	const hint = setTimeout(() => {
		process.stderr.write(
			`The app shows the dialog once nobody has typed, clicked or held a key in it for ${UNSOLICITED_DIALOG_IDLE_MS / 1000} seconds`
			+ ` (a launch: a ${LAUNCH_DIALOG_SHORT_PAUSE_MS / 1000}-second pause once it has waited that long, and at ${LAUNCH_DIALOG_MAX_WAIT_MS / 1000} seconds regardless unless you hold Option; it waits ${UNSOLICITED_DIALOG_IDLE_MS / 1000} seconds after you let go of Option held for ${DICTATION_HOLD_MIN_MS / 1000} seconds or more, and a launch at the head of the queue opens by ${LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS / 60_000} minutes)`
			+ " and no full-screen image or artifact viewer is open.\n",
		);
	}, IDLE_HINT_AFTER_MS);
	const timer = setInterval(() => {
		const minutes = Math.round((Date.now() - started) / 60_000);
		process.stderr.write(`Still waiting for the user's answer in the dev-3.0 app (${minutes} min)...\n`);
	}, WAIT_HEARTBEAT_MS);
	try {
		return await wait;
	} finally {
		clearTimeout(hint);
		clearInterval(timer);
	}
}
