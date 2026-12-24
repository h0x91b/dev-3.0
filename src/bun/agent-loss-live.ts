import { createAgentLossTracker } from "./agent-loss";
import { createLogger } from "./logger";
import { modelSidecarDiedAt } from "./model-sidecar";
import { getPushMessage } from "./rpc-handlers/shared-pure";

const log = createLogger("agent-loss");

/** The one tracker of this process: the exit probe feeds it, the RPC handlers answer from it. */
export const agentLoss = createAgentLossTracker({
	now: Date.now,
	proxyDiedAt: modelSidecarDiedAt,
	publish: (notice) => {
		if (notice && !notice.resuming) log.warn("Many agents ended at once", { cause: notice.cause, count: notice.agents.length, tasks: notice.agents.map((agent) => agent.taskId.slice(0, 8)) });
		getPushMessage()?.("agentLossNotice", { notice });
	},
});
