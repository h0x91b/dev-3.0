/**
 * What a preparation failure carries for a `WorkspaceReclaimRefusedError`, matched by name so it survives
 * module mocks and the detached-preparation boundary: its cleanup keeps the folder, and a live terminal it found.
 */
export function reclaimRefusalFlags(error: unknown): { preserveWorkspace?: true; preserveTerminal?: true } {
	if (!(error instanceof Error) || error.name !== "WorkspaceReclaimRefusedError") return {};
	return (error as { kind?: string }).kind === "live-session"
		? { preserveWorkspace: true, preserveTerminal: true }
		: { preserveWorkspace: true };
}
