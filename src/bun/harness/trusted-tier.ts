/**
 * The harness trusted tier on the host: which agent parts of installed extensions a turn loads
 * (`decisions/2026/12/13/harness-trusted-tier-extensions.md`).
 */
import type { ActiveAgentExtension } from "../extensions";
import type { TrustedExtensionRef } from "./trusted-extensions";

export interface TurnAgentExtensions {
	extensions: readonly ActiveAgentExtension[];
	/** Names the code a worker loaded: turns with another set never share its module state. Empty for none. */
	set: string;
}

export const NO_AGENT_EXTENSIONS: TurnAgentExtensions = { extensions: [], set: "" };

const setOf = (extensions: readonly ActiveAgentExtension[]): string => extensions.map((ext) => `${ext.id}@${ext.agentSha256}`).join(",");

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
	return { extensions, set: setOf(extensions) };
}

/** Without what is paused in this chat: only the very code that failed, so an edited extension gets its chance at once. */
export function withoutPaused(all: TurnAgentExtensions, faults: ReadonlyMap<string, { sha256: string; last: { paused: boolean } }>): TurnAgentExtensions {
	const extensions = all.extensions.filter((ext) => !(faults.get(ext.id)?.last.paused && faults.get(ext.id)?.sha256 === ext.agentSha256));
	return extensions.length === all.extensions.length ? all : { extensions, set: setOf(extensions) };
}

/** The extensions as a turn's request names them. */
export function trustedRefs(all: TurnAgentExtensions, faults: ReadonlyMap<string, { sha256: string; count: number }> = new Map()): TrustedExtensionRef[] {
	return all.extensions.map((ext) => {
		const known = faults.get(ext.id);
		return { id: ext.id, name: ext.name, path: ext.path, sha256: ext.agentSha256, ...(known?.sha256 === ext.agentSha256 && known.count > 0 ? { faults: known.count } : {}) };
	});
}
