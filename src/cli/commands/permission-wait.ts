import type { CliContext } from "../context";
import { resolveSocketPath } from "../context";
import { sendRequest } from "../socket-client";
import { HIDDEN_MENU_WAIT_MS, MAX_PERMISSION_INPUT_CHARS, PERMISSION_RECONNECT_MS, type PermissionDecision, type PermissionHarness, VISIBLE_MENU_RECONNECT_MS, VISIBLE_MENU_WAIT_MS } from "../../shared/permission-requests";

const RETRY_MS = 1_000;
const ORPHAN_CHECK_MS = 1_000;

export interface PermissionWait {
	harness: PermissionHarness;
	otherHooks: boolean;
	/** The session, tool, call, subagent and pane the hook payload names. */
	fields: Record<string, string>;
	toolInput: object;
	inputDigest: string;
	/** The terminal shows no menu until this hook ends. */
	menuHidden: boolean;
	/** The agent's own spelling of a decision. */
	output: (decision: PermissionDecision) => string;
}

/** A hook whose shell was killed lives on in some shells; its request is over then. */
function exitWithParent(): () => void {
	if (process.platform === "win32") return () => {};
	const parent = process.ppid;
	const timer = setInterval(() => {
		if (process.ppid !== parent) process.exit(0);
	}, ORPHAN_CHECK_MS);
	return () => clearInterval(timer);
}

/**
 * Holds one request open in dev3 until the user clicks in a chat. Prints a decision only then; in every other case it
 * ends silently and the terminal menu decides.
 */
export async function waitForPermission(socketPath: string, { taskId, projectId }: CliContext, wait: PermissionWait): Promise<void> {
	if (JSON.stringify(wait.toolInput).length > MAX_PERMISSION_INPUT_CHARS) return;
	const request = {
		id: crypto.randomUUID(),
		taskId,
		...(projectId ? { projectId } : {}),
		harness: wait.harness,
		...wait.fields,
		toolInput: wait.toolInput,
		inputDigest: wait.inputDigest,
		since: new Date().toISOString(),
	};
	// A separate, short request: an old or offline app must not accidentally hold another hook's decision.
	if (wait.otherHooks) {
		const check = await sendRequest(socketPath, "task.permissionWithHooks", request, { timeoutMs: 1000, connectAttempts: 1 }).catch(() => null);
		if (wait.harness !== "codex" || !check?.ok || (check.data as { wait?: unknown })?.wait !== true) return;
	}
	const stopWatching = exitWithParent();
	try {
		const decision = await waitForAnswer(socketPath, request, Date.now() + (wait.menuHidden ? HIDDEN_MENU_WAIT_MS : VISIBLE_MENU_WAIT_MS), wait.menuHidden ? PERMISSION_RECONNECT_MS : VISIBLE_MENU_RECONNECT_MS);
		if (decision) await new Promise<void>((resolve, reject) => process.stdout.write(wait.output(decision), (error) => (error ? reject(error) : resolve())));
	} catch (error) {
		process.stderr.write(`dev3 permission wait: ${error instanceof Error ? error.message : String(error)}\n`);
	} finally {
		stopWatching();
	}
}

/** Null: nobody answered here. The deadline is this process's own, so a dev3 that hangs cannot extend it. */
async function waitForAnswer(firstPath: string, request: Record<string, unknown>, deadline: number, reconnectMs: number): Promise<PermissionDecision | null> {
	let socketPath = firstPath;
	let lostAt: number | null = null;
	let reconnected = false;
	while (Date.now() < deadline) {
		const asked = Date.now();
		try {
			const response = await sendRequest(socketPath, "task.permissionWait", { ...request, ...(reconnected ? { reconnected } : {}) }, { timeoutMs: deadline - asked, connectAttempts: 1 });
			const { decision } = (response.data ?? {}) as { decision?: unknown };
			return response.ok && (decision === "allow" || decision === "deny") ? decision : null;
		} catch {
			const now = Date.now();
			// A connection that held for a while was a live dev3: the search for it starts now.
			if (lostAt === null || now - asked > RETRY_MS) lostAt = now;
			if (now - lostAt >= reconnectMs) return null;
			reconnected = true;
			await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
			socketPath = resolveSocketPath() ?? socketPath;
		}
	}
	return null;
}
