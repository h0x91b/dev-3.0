import type { HarnessSubagentState } from "../../shared/harness-conversation";
import type { TranslationKey } from "../i18n";

export const SUBAGENT_STATE = {
	setup: "subagentRoles.stateSetup",
	choosing: "subagentRoles.stateChoosing",
	queued: "harnessSubagent.queued",
	running: "harness.toolRunning",
	approval: "harnessSubagent.needsApproval",
	"aws-sign-in": "harnessSubagent.awsSignIn",
	stopping: "harnessSubagent.stopping",
} as const satisfies Record<HarnessSubagentState, TranslationKey>;
