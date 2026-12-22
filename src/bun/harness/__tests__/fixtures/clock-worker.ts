/**
 * The real harness worker on a clock the test sets: `test-clock` in the agent dir holds what `Date.now()` answers. Each
 * read adds a microsecond, so two messages never share a timestamp, as they never do on a running clock.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { workerData } from "node:worker_threads";
import "../../../workers/harness-worker";
import type { HarnessWorkerData } from "../../protocol";

const file = join((workerData as HarnessWorkerData).agentDir, "test-clock");
const real = Date.now;
let reads = 0;
Date.now = () => (existsSync(file) ? Number(readFileSync(file, "utf8")) + ++reads / 1_000 : real());
