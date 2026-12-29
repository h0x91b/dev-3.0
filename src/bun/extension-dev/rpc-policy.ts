import type { AppRPCSchema } from "../../shared/types";

type Requests = AppRPCSchema["bun"]["requests"];

/**
 * What a page served by `dev3 extension dev` may ask the host for. A list of what is allowed, so a method added
 * to dev3 later is refused here until someone decides otherwise: nothing below starts a process, reaches the
 * network, or touches an account, a repository or a file outside the throwaway data root.
 */
export const EXTENSION_DEV_RPC_METHODS = [
	// The extension itself.
	"listExtensions", "getExtensionSource", "getExtensionFailures", "reportExtensionFailure", "reportExtensionLoaded", "reportExtensionRendered",
	// The synthetic board, readable and editable.
	"getProjects", "getTasks", "getTaskDetails", "getFinishedTaskDescriptions", "getAllProjectTasks", "getSpaces", "getEpics", "getBoardViewState", "setBoardViewState", "changeNamedBoardView",
	"getBoardFilterState", "setBoardFilterState", "getLastRoute", "saveLastRoute", "getGlobalSettings", "getAgents", "getAppVersion", "getEpicMembers",
	"createTask", "editTask", "renameTask", "setTaskPriority", "setTaskLabels", "createLabel", "updateLabel", "deleteLabel",
] as const satisfies ReadonlyArray<keyof Requests>;

/** Fixed answers to what dev3's UI asks before it shows a board; the real handlers probe the machine. */
export const EXTENSION_DEV_ANSWERS = {
	checkSystemRequirements: [],
	consumeRunningPeerNotice: [],
	getAgentLossNotice: null,
	getHarnessContext: null,
	getHarnessContextChoices: { chosen: { hiddenSkills: [], serversOff: [], serversOn: {}, skills: {}, toolsOff: [], extensionsOff: [] }, applied: { hiddenSkills: [], serversOff: [], serversOn: {}, skills: {}, toolsOff: [], extensionsOff: [] } },
	getHarnessUsage: { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0, freedTokens: 0, contextFreed: 0 },
	getPendingAgentLaunchRequests: [],
	getRosettaWarning: null,
	getTaskLineage: { nodes: [], edges: [] },
	getTipState: { snoozedUntil: Number.MAX_SAFE_INTEGER, seen: {}, rotationIndex: 0 },
	getTmuxServerNotice: { versionSkew: null },
	isProjectTerminalRunning: false,
	listHarnessMcpServers: { servers: [], baseEnv: [] },
	listHarnessModels: [],
	listHarnessSkills: { scope: "extension-dev", skills: [] },
	listPendingCancellationRequests: [],
	listPendingCompletionRequests: [],
	listPendingResetRequests: [],
	listRecalledHarnessSteers: [],
	listSecretRequests: [],
} satisfies { readonly [Method in keyof Requests]?: Requests[Method]["response"] };

const ALLOWED: ReadonlySet<string> = new Set(EXTENSION_DEV_RPC_METHODS);

export function isExtensionDevRpc(method: string): boolean {
	return ALLOWED.has(method);
}

export function extensionDevRefusal(method: string): Error {
	return new Error(`${method} is not available in dev3 extension dev`);
}
