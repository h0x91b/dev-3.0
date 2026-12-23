import type { HarnessSubagentState } from "../../shared/harness-conversation";
import type { TranslationKey } from "../i18n";

export const SUBAGENT_STATE = {
	queued: "harnessSubagent.queued",
	running: "harness.toolRunning",
	approval: "harnessSubagent.needsApproval",
	stopping: "harnessSubagent.stopping",
} as const satisfies Record<HarnessSubagentState, TranslationKey>;

export const SUBAGENT_ROLE = { worker: "harnessSubagent.roleWorker", scout: "harnessSubagent.roleScout" } as const satisfies Record<string, TranslationKey>;
