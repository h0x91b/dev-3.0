import type { HarnessModelRef } from "./harness-conversation";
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

/** The Launch dialog's Mode for a dev3 variant: its approval policy. */
export const DEV3_MODE_NEVER_ASK = "dev3-never-ask";
/** Ask before tool calls that change things (H4b-2a's parked calls). */
export const DEV3_MODE_ASK_CHANGES = "dev3-ask-changes";
export type Dev3Mode = typeof DEV3_MODE_NEVER_ASK | typeof DEV3_MODE_ASK_CHANGES;

const MODEL_MARKER = "|model=";

/**
 * A dev3 variant's `Task.configId`: its mode, plus `|model=<provider>/<id>` when a model was picked
 * (the live-model format of `agent-live-models.ts`). No model = the account's default model.
 */
export function dev3ConfigId(mode: Dev3Mode, model: HarnessModelRef | null): string {
	return model ? `${mode}${MODEL_MARKER}${model.provider}/${model.id}` : mode;
}

/** Null for an absent or unrecognised configId. A model id may contain "/": the provider ends at the first one. */
export function parseDev3ConfigId(configId: string | null | undefined): { mode: Dev3Mode; model: HarnessModelRef | null } | null {
	if (!configId) return null;
	const at = configId.indexOf(MODEL_MARKER);
	const mode = at === -1 ? configId : configId.slice(0, at);
	if (mode !== DEV3_MODE_NEVER_ASK && mode !== DEV3_MODE_ASK_CHANGES) return null;
	if (at === -1) return { mode, model: null };
	const selector = configId.slice(at + MODEL_MARKER.length);
	const slash = selector.indexOf("/");
	if (slash <= 0 || slash === selector.length - 1) return null;
	return { mode, model: { provider: selector.slice(0, slash), id: selector.slice(slash + 1) } };
}
