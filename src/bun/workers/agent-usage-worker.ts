import { parentPort, workerData } from "node:worker_threads";
import { executeAgentUsageScan, type AgentUsageScanJob } from "../agent-usage-scan";
import type { AgentUsageWorkerReply } from "../agent-usage-scan-runner";

// One scan per worker, so its memory goes back when it ends. Bundled to dist/workers by scripts/build-cli.ts.
const reply = (message: AgentUsageWorkerReply) => parentPort?.postMessage(message);
executeAgentUsageScan(workerData as AgentUsageScanJob).then(
	(result) => reply({ result }),
	(error) => reply({ error: String(error) }),
);
