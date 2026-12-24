import { workerData } from "node:worker_threads";
import { killTree } from "./process-tree";

setInterval(() => {
	if (process.ppid !== workerData) killTree(process.pid);
}, 500);
