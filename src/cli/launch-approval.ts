import { sendRequest } from "./socket-client";
import { LAUNCH_PREPARATION_REPORT_BUDGET_MS } from "../shared/launch-preparation";
import { DICTATION_HOLD_MIN_MS, LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS, LAUNCH_DIALOG_MAX_WAIT_MS, LAUNCH_DIALOG_SHORT_PAUSE_MS, UNSOLICITED_DIALOG_IDLE_MS } from "../shared/agent-approval";

export const BASE_TIMEOUT_MS = 10 * 60 * 1000;
const GRACE_MS = 2 * 60 * 1000;

export async function launchApprovalTimeoutMs(socketPath: string): Promise<number> {
	try {
		const resp = await sendRequest(socketPath, "approval.policy", {}, { timeoutMs: 5_000, connectAttempts: 1 });
		if (!resp.ok) return BASE_TIMEOUT_MS;
		const policy = resp.data as { autoApproveMs?: unknown };
		const deadline = typeof policy.autoApproveMs === "number" ? policy.autoApproveMs : 0;
		return Number.isFinite(deadline) && deadline > 0 ? Math.max(BASE_TIMEOUT_MS, deadline + GRACE_MS) : BASE_TIMEOUT_MS;
	} catch {
		return BASE_TIMEOUT_MS;
	}
}

/** A task launch also waits for the launched task's preparation to settle before the app answers. */
export async function launchAndPrepareTimeoutMs(socketPath: string): Promise<number> {
	return await launchApprovalTimeoutMs(socketPath) + LAUNCH_PREPARATION_REPORT_BUDGET_MS;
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
