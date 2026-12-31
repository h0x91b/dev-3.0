import type { CliContext } from "../context";
import { misreadsClaudeSavedOutput } from "../../shared/claude-saved-output";
import type { PermissionDecision } from "../../shared/permission-requests";
import { claudeToolHookFields, toolInputDigest } from "./claude-tool-fields";
import { waitForPermission } from "./permission-wait";
import { claudeHasOtherPermissionHooks } from "./claude-permission-sources";

/** Claude answers these with more than a yes: a bare allow means nothing there. */
const NOT_A_PERMISSION = new Set(["AskUserQuestion", "ExitPlanMode"]);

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

/** `dev3 hook claude-permission-wait`: runs beside Claude's own permission menu and waits for the user's click in a dev3 chat. */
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
	if (!mayWait(payload, env) || !toolInput || typeof toolInput !== "object") return;
	const otherHooks = claudeHasOtherPermissionHooks(env, payload.cwd);
	const fields = claudeToolHookFields(rawInput, env);
	// A background subagent's menu shows only once its hooks are done, and the payload does not say which kind it is.
	await waitForPermission(socketPath, context, { harness: "claude", otherHooks, fields, toolInput, inputDigest: toolInputDigest(toolInput), menuHidden: Boolean(fields.agentId), output: permissionOutput });
}
