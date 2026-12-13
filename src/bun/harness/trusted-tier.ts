/**
 * The harness trusted tier on the host: which agent parts of installed extensions a turn loads
 * (`decisions/2026/12/13/harness-trusted-tier-extensions.md`).
 */
import type { FailedAgentExtension } from "../../shared/harness-conversation";
import type { ActiveAgentExtension } from "../extensions";
import { trustedExtensionLabel } from "./trusted-extensions";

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

/** The agent extension a turn's load errors (`<inline:dev3-extension:<id>>: <error>`, as pi reports them) name first. */
export function failedAgentExtension(
	loadErrors: readonly string[] | undefined,
	extensions: readonly { id: string; name: string }[],
): FailedAgentExtension | null {
	for (const line of loadErrors ?? []) {
		for (const ext of extensions) {
			const label = `${trustedExtensionLabel(ext.id)}: `;
			if (line.startsWith(label)) return { id: ext.id, name: ext.name, error: line.slice(label.length) };
		}
	}
	return null;
}

/** The board's attention line for it, in the host's English like every other reason; the view words its own. */
export function agentExtensionFailure(failed: FailedAgentExtension): string {
	return `The extension "${failed.name}" failed to load its agent part: ${failed.error}`;
}
