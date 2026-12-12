/**
 * The harness trusted tier on the host: which agent parts of installed extensions a turn loads
 * (`decisions/2026/12/13/harness-trusted-tier-extensions.md`).
 */
import type { ActiveAgentExtension } from "../extensions";

export interface TurnAgentExtensions {
	extensions: readonly ActiveAgentExtension[];
	/** Names the code a worker loaded: turns with another set never share its module state. Empty for none. */
	set: string;
}

export const NO_AGENT_EXTENSIONS: TurnAgentExtensions = { extensions: [], set: "" };

/**
 * The one place on the host a turn's agent extensions are chosen. A turn on someone else's code (a PR review, a
 * foreign branch) gets none, whatever is installed and enabled; no setting lifts that.
 */
export async function turnAgentExtensions(
	task: { foreignCode?: boolean },
	active: (turn: { foreignCode: boolean }) => Promise<ActiveAgentExtension[]>,
): Promise<TurnAgentExtensions> {
	// The worker drops them on a foreign turn too (`verifyTrustedExtensions`): the last hop before pi.
	if (task.foreignCode) return NO_AGENT_EXTENSIONS;
	const extensions = [...(await active({ foreignCode: false }))].sort((a, b) => a.id.localeCompare(b.id));
	return { extensions, set: extensions.map((ext) => `${ext.id}@${ext.agentSha256}`).join(",") };
}

/** The agent extension a turn's load errors (`<path>: <error>`, as the worker reports them) name first, if any. */
export function failedAgentExtension(
	loadErrors: readonly string[] | undefined,
	turn: TurnAgentExtensions,
): { id: string; name: string; error: string } | null {
	for (const line of loadErrors ?? []) {
		for (const ext of turn.extensions) {
			if (line.startsWith(`${ext.path}: `)) return { id: ext.id, name: ext.name, error: line.slice(ext.path.length + 2) };
		}
	}
	return null;
}

/** The turn's error for a failed agent extension: names it, and says turns stay off until it is fixed or disabled. */
export function agentExtensionFailure(failed: { name: string; error: string }): string {
	return `The extension "${failed.name}" failed to load its agent part, so this turn did not run: ${failed.error}. Disable it, or fix it and try again.`;
}
