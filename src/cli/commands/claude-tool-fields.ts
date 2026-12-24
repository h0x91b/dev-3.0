import { createHash } from "node:crypto";
import { claudeHookPaneId } from "./claude-prompt";

function sorted(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sorted);
	if (!value || typeof value !== "object") return value;
	return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, entry]) => [key, sorted(entry)]));
}

/** Names a call by its input: a PermissionRequest carries no call id to match its PostToolUse with. */
export function toolInputDigest(input: unknown): string {
	return createHash("sha256").update(JSON.stringify(sorted(input)) ?? "").digest("hex").slice(0, 32);
}

/** The digest field of a finished call's hook, or nothing when the payload has no input. */
export function finishedCallDigest(rawInput: string): { inputDigest?: string } {
	try {
		const { tool_input: input } = JSON.parse(rawInput) as { tool_input?: unknown };
		return input && typeof input === "object" ? { inputDigest: toolInputDigest(input) } : {};
	} catch {
		return {};
	}
}

/**
 * What the prompt ledger needs from a Claude tool hook payload: the session, the tool,
 * the call id (absent on PermissionRequest), the subagent that raised it, and the pane
 * the prompt shows in. Empty when the payload is unreadable.
 */
export function claudeToolHookFields(rawInput: string, env: NodeJS.ProcessEnv): Record<string, string> {
	let payload: Record<string, unknown>;
	try {
		payload = JSON.parse(rawInput) as Record<string, unknown>;
	} catch {
		return {};
	}
	const fields: Record<string, string> = {};
	const pick = (key: string, field: string) => {
		const value = payload[key];
		if (typeof value === "string" && value) fields[field] = value;
	};
	pick("session_id", "sessionId");
	pick("tool_name", "toolName");
	pick("tool_use_id", "toolUseId");
	pick("agent_id", "agentId");
	const paneId = claudeHookPaneId(env);
	if (paneId) fields.paneId = paneId;
	return fields;
}
