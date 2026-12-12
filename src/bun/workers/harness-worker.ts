/**
 * One account's harness worker: runs that account's turns with the bundled pi SDK.
 *
 * The pi chunk is imported by path on the first turn, so this bundle stays small and the main
 * thread never loads pi. Its env (PI_CODING_AGENT_DIR, privacy flags) is set by the host at
 * spawn. Design: `decisions/2026/12/09/own-harness-design.md`, D1.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import type { HarnessTurnResult, HarnessWorkerData, HostToWorker, WorkerToHost } from "../harness/protocol";
import { type HarnessTurnHandle, type PiModule, startHarnessTurn } from "../harness/turn";
import { inheritWorkerEnvInSpawns } from "../harness/worker-spawn-env";

const config = workerData as HarnessWorkerData;
const live = new Map<string, HarnessTurnHandle>();
/** Turns waiting for pi to load. An abort that arrives meanwhile is kept, not dropped. */
const loading = new Set<string>();
const abortedWhileLoading = new Set<string>();
let piModule: Promise<PiModule> | null = null;

// Before pi loads: every spawn pi makes without an env must see this account's env.
inheritWorkerEnvInSpawns({
	childProcess: createRequire(import.meta.url)("node:child_process"),
	bun: typeof Bun === "undefined" ? undefined : Bun,
});

function post(message: WorkerToHost): void {
	parentPort?.postMessage(message);
}

function loadPi(): Promise<PiModule> {
	// A file URL, not a raw path: a Windows drive path is not a valid import specifier.
	piModule ??= import(pathToFileURL(config.chunkPath).href).then((pi: PiModule) => {
		// Without node_modules, `quickjs-wasi/quickjs.wasm` cannot be resolved; the chunk ships a copy.
		if (config.quickjsWasmPath) pi.setEmbeddedQuickJSWasmPath(config.quickjsWasmPath);
		return pi;
	});
	return piModule;
}

function unstartedResult(runId: string, outcome: HarnessTurnResult["outcome"], piVersion: string, error?: string) {
	return {
		runId,
		outcome,
		error,
		extensionErrors: [],
		piVersion,
		contextMessages: 0,
		lastText: "",
		activeTools: [],
		durationMs: 0,
	} satisfies HarnessTurnResult;
}

// An extension's stray timer or rejected promise must not end the worker, nor every turn in it.
process.on("uncaughtException", (error) => post({ type: "stray-error", error: String(error?.stack ?? error) }));
process.on("unhandledRejection", (reason) =>
	post({ type: "stray-error", error: String((reason as Error)?.stack ?? reason) }),
);

parentPort?.on("message", async (request: HostToWorker) => {
	if (request.op === "abort") {
		const handle = live.get(request.runId);
		if (handle) await handle.abort(request.graceMs);
		else if (loading.has(request.runId)) abortedWhileLoading.add(request.runId);
		return;
	}
	const { runId } = request.request;
	let pi: PiModule;
	loading.add(runId);
	try {
		pi = await loadPi();
	} catch (error) {
		piModule = null;
		abortedWhileLoading.delete(runId);
		post({
			type: "result",
			runId,
			result: unstartedResult(runId, "error", "", `pi did not load: ${String((error as Error)?.stack ?? error)}`),
		});
		return;
	} finally {
		loading.delete(runId);
	}
	if (abortedWhileLoading.delete(runId)) {
		post({ type: "result", runId, result: unstartedResult(runId, "aborted", pi.VERSION) });
		return;
	}
	const handle = startHarnessTurn(pi, config.agentDir, request.request, (event) => post({ type: "event", runId, event }));
	live.set(runId, handle);
	const result = await handle.done;
	live.delete(runId);
	post({ type: "result", runId, result });
});
