/**
 * dev3's own harness is one more agent a task can run on (`decisions/2026/12/12/dev3-harness-is-a-launch-variant.md`).
 * The id is never written to `agents.json`: an older build would run it in a terminal. It resolves nowhere, so an
 * older build that opens such a task fails with "Agent not found" before any terminal exists.
 */
export const DEV3_AGENT_ID = "builtin-dev3";

/** A task (one variant) that runs on dev3's own harness: a conversation instead of a terminal. */
export function isDev3Variant(task: { agentId?: string | null } | null | undefined): boolean {
	return task?.agentId === DEV3_AGENT_ID;
}
