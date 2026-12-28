import { useSyncExternalStore } from "react";
import type { HarnessMcpTestResult } from "../../shared/harness-mcp";
import { api } from "../rpc";

/** One try to reach an MCP server, made because the user loaded it, turned it on or pressed Retry. */
export interface McpCheck {
	at: number;
	/** Missing while it runs. */
	result?: HarnessMcpTestResult;
}

let checks: Readonly<Record<string, McpCheck>> = {};
const listeners = new Set<() => void>();

function put(name: string, check: McpCheck | null): void {
	const { [name]: _old, ...rest } = checks;
	checks = check ? { ...rest, [name]: check } : rest;
	for (const told of listeners) told();
}

/** Connects once beside the chats and lists the tools; no message waits for it. The server must be approved already. */
export async function checkMcpServer(name: string): Promise<void> {
	const check: McpCheck = { at: Date.now() };
	put(name, check);
	const result = await api.request.testHarnessMcpServer({ name }).catch((error): HarnessMcpTestResult => ({ ok: false, error: error instanceof Error ? error.message : String(error), durationMs: 0 }));
	// Unloaded or tried again meanwhile: this answer is about nothing on screen.
	if (checks[name] === check) put(name, { at: Date.now(), result });
}

export function forgetMcpCheck(name: string): void {
	if (checks[name]) put(name, null);
}

/** Every check by server name, the same in the chat's Context tab and in Settings. */
export function useMcpChecks(): Readonly<Record<string, McpCheck>> {
	return useSyncExternalStore(
		(told) => {
			listeners.add(told);
			return () => void listeners.delete(told);
		},
		() => checks,
	);
}
