/**
 * Import this first in a program a test starts: it ends with everything it started once its parent is gone. A killed
 * test run cannot stop its children, and one that spins would burn a core for good. A thread of its own watches,
 * because such a loop never lets a timer of the main thread run.
 */
import { Worker } from "node:worker_threads";

// Read here: a parent that dies while the thread starts would leave it nothing to compare with.
new Worker(new URL("./exit-with-parent-worker.ts", import.meta.url), { workerData: process.ppid }).unref();
