/**
 * One account's harness worker: runs that account's turns with the bundled pi SDK.
 *
 * The pi chunk is imported by path on the first turn, so this bundle stays small and the main
 * thread never loads pi. Its env (PI_CODING_AGENT_DIR, privacy flags) is set by the host at
 * spawn. Design: `decisions/2026/12/09/own-harness-design.md`, D1.
 */
import { parentPort, workerData } from "node:worker_threads";
import type { HarnessWorkerData, HostToWorker, WorkerToHost } from "../harness/protocol";
import { type HarnessTurnHandle, type PiModule, startHarnessTurn } from "../harness/turn";

const config = workerData as HarnessWorkerData;
const live = new Map<string, HarnessTurnHandle>();
let piModule: Promise<PiModule> | null = null;

function post(message: WorkerToHost): void {
	parentPort?.postMessage(message);
}

function loadPi(): Promise<PiModule> {
	piModule ??= import(config.chunkPath).then((pi: PiModule) => {
		// Without node_modules, `quickjs-wasi/quickjs.wasm` cannot be resolved; the chunk ships a copy.
		if (config.quickjsWasmPath) pi.setEmbeddedQuickJSWasmPath(config.quickjsWasmPath);
		return pi;
	});
	return piModule;
}

// An extension's stray timer or rejected promise must not end the worker, nor every turn in it.
process.on("uncaughtException", (error) => post({ type: "stray-error", error: String(error?.stack ?? error) }));
process.on("unhandledRejection", (reason) =>
	post({ type: "stray-error", error: String((reason as Error)?.stack ?? reason) }),
);

parentPort?.on("message", async (request: HostToWorker) => {
	if (request.op === "abort") {
		await live.get(request.runId)?.abort(request.graceMs);
		return;
	}
	const { runId } = request.request;
	let pi: PiModule;
	try {
		pi = await loadPi();
	} catch (error) {
		piModule = null;
		post({
			type: "result",
			runId,
			result: {
				runId,
				outcome: "error",
				error: `pi did not load: ${String((error as Error)?.stack ?? error)}`,
				extensionErrors: [],
				piVersion: "",
				contextMessages: 0,
				lastText: "",
				activeTools: [],
				durationMs: 0,
			},
		});
		return;
	}
	const handle = startHarnessTurn(pi, config.agentDir, request.request, (event) => post({ type: "event", runId, event }));
	live.set(runId, handle);
	const result = await handle.done;
	live.delete(runId);
	post({ type: "result", runId, result });
});
