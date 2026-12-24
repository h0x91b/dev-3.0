import type { CliContext } from "../context";
import { resolveSocketPath } from "../context";
import { sendRequest } from "../socket-client";
import { misreadsClaudeSavedOutput } from "../../shared/claude-saved-output";
import { HIDDEN_MENU_WAIT_MS, MAX_PERMISSION_INPUT_CHARS, PERMISSION_RECONNECT_MS, type PermissionDecision, VISIBLE_MENU_RECONNECT_MS, VISIBLE_MENU_WAIT_MS } from "../../shared/permission-requests";
import { claudeToolHookFields, toolInputDigest } from "./claude-tool-fields";

/** Claude answers these with more than a yes: a bare allow means nothing there. */
const NOT_A_PERMISSION = new Set(["AskUserQuestion", "ExitPlanMode"]);
const RETRY_MS = 1_000;
const ORPHAN_CHECK_MS = 1_000;

/**
 * Only a session someone sits at waits: a waiting hook hangs `claude -p`. Claude versions that do not say so are left
 * alone, as is Cursor, which imports these hooks.
 */
function mayWait(payload: Record<string, unknown>, env: NodeJS.ProcessEnv): boolean {
	return env.CLAUDE_CODE_ENTRYPOINT === "cli" && env.CLAUDE_CODE_SESSION_ATTENDED === "1" && typeof payload.cursor_version !== "string"
		&& typeof payload.tool_name === "string" && !NOT_A_PERMISSION.has(payload.tool_name);
}

/** `interrupt` makes a denial what "No" is in the terminal: the agent stops instead of trying another way. */
export function permissionOutput(decision: PermissionDecision): string {
	return JSON.stringify({
		hookSpecificOutput: {
			hookEventName: "PermissionRequest",
			decision: decision === "allow" ? { behavior: "allow" } : { behavior: "deny", message: "The user denied this request.", interrupt: true },
		},
	});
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
 * `dev3 hook claude-permission-wait`: runs beside Claude's own permission menu and waits for the user's click in a dev3
 * chat. Prints a decision only when they clicked; in every other case it ends silently and the terminal menu decides.
 */
export async function handleClaudePermissionWait(
	rawInput: string,
	socketPath: string | null,
	context: CliContext | null,
	env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
	// The status hook beside this one already refused it.
	if (!socketPath || !context?.taskId || misreadsClaudeSavedOutput(rawInput)) return;
	let payload: Record<string, unknown>;
	try {
		payload = JSON.parse(rawInput) as Record<string, unknown>;
	} catch {
		return;
	}
	const { tool_input: toolInput } = payload;
	if (!mayWait(payload, env) || !toolInput || typeof toolInput !== "object" || JSON.stringify(toolInput).length > MAX_PERMISSION_INPUT_CHARS) return;
	const fields = claudeToolHookFields(rawInput, env);
	const request = {
		id: crypto.randomUUID(),
		taskId: context.taskId,
		...(context.projectId ? { projectId: context.projectId } : {}),
		...fields,
		toolInput,
		inputDigest: toolInputDigest(toolInput),
		since: new Date().toISOString(),
	};
	const stopWatching = exitWithParent();
	try {
		const decision = await waitForAnswer(socketPath, request, Date.now() + (fields.agentId ? HIDDEN_MENU_WAIT_MS : VISIBLE_MENU_WAIT_MS), fields.agentId ? PERMISSION_RECONNECT_MS : VISIBLE_MENU_RECONNECT_MS);
		if (decision) await new Promise<void>((resolve, reject) => process.stdout.write(permissionOutput(decision), (error) => (error ? reject(error) : resolve())));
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
			const response = await sendRequest(socketPath, "task.claudePermissionWait", { ...request, ...(reconnected ? { reconnected } : {}) }, { timeoutMs: deadline - asked, connectAttempts: 1 });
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
