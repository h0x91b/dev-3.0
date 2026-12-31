import type { CliContext } from "../context";
import type { PermissionDecision } from "../../shared/permission-requests";
import { codexAsksTheUser } from "../codex-rollout";
import { selfPaneId } from "../pane-env";
import { hasOtherPermissionHook } from "./codex-permission-sources";
import { toolInputDigest } from "./claude-tool-fields";
import { waitForPermission } from "./permission-wait";

/** Codex refuses `interrupt` in a denial, so the agent hears the no and works on. */
export function codexPermissionOutput(decision: PermissionDecision): string {
	return JSON.stringify({
		hookSpecificOutput: {
			hookEventName: "PermissionRequest",
			decision: decision === "allow" ? { behavior: "allow" } : { behavior: "deny", message: "The user denied this request." },
		},
	});
}

/** Names a call by its input. Codex puts its reason into the request only, not into the finished call. */
export function codexCallDigest(toolInput: object): string {
	const { description: _reason, ...call } = toolInput as Record<string, unknown>;
	return toolInputDigest(call);
}

/**
 * `dev3 hook codex-permission-wait`: waits for the user's click in a dev3 chat. Codex shows no menu until it ends, so it
 * waits only where the menu would have asked the user, and nobody else's `PermissionRequest` hook would be held up.
 */
export async function handleCodexPermissionWait(
	rawInput: string,
	socketPath: string | null,
	context: CliContext | null,
	env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
	if (!socketPath || !context?.taskId) return;
	let payload: Record<string, unknown>;
	try {
		payload = JSON.parse(rawInput) as Record<string, unknown>;
	} catch {
		return;
	}
	const { tool_input: toolInput, transcript_path: transcriptPath } = payload;
	if (!toolInput || typeof toolInput !== "object" || typeof transcriptPath !== "string" || !codexAsksTheUser(transcriptPath)) return;
	const fields: Record<string, string> = {};
	for (const [key, field] of [["session_id", "sessionId"], ["tool_name", "toolName"], ["agent_id", "agentId"]]) {
		const value = payload[key];
		if (typeof value === "string" && value) fields[field] = value;
	}
	const paneId = selfPaneId(env);
	if (paneId) fields.paneId = paneId;
	const otherHooks = await hasOtherPermissionHook(payload.cwd, env);
	await waitForPermission(socketPath, context, { harness: "codex", otherHooks, fields, toolInput, inputDigest: codexCallDigest(toolInput), menuHidden: true, output: codexPermissionOutput });
}
