/** The real harness worker on a clock the test sets. */
import { workerData } from "node:worker_threads";
import "./loopback-worker";
import type { HarnessWorkerData } from "../../protocol";
import { clockIn } from "./test-clock";

Date.now = clockIn((workerData as HarnessWorkerData).agentDir);
