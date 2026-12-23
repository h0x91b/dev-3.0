import { parentPort } from "node:worker_threads";
import { HistorySearchEngine } from "../harness/history-search-engine";
import type { HistorySearchReply, HistorySearchRequest } from "../harness/history-search";

// Lives as long as its host keeps asking: the index makes the next keystroke cheap, and ending the worker gives
// its memory back. Bundled to dist/workers by scripts/build-cli.ts.
const engine = new HistorySearchEngine();

parentPort?.on("message", (request: HistorySearchRequest) => {
	if (request.kind === "cancel") return engine.cancel(request.view);
	const reply = (message: HistorySearchReply) => parentPort?.postMessage(message);
	engine.search(request.job).then(
		(result) => reply({ id: request.id, result }),
		(error) => reply({ id: request.id, error: String((error as Error)?.message ?? error) }),
	);
});
