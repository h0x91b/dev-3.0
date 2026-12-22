import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cancelHistorySearch, configureHistorySearchWorker, searchHistory } from "../history-search";

/** A stand-in worker: what the host does with its answers, its errors and its death. */
function worker(body: string): void {
	const path = join(mkdtempSync(join(tmpdir(), "history-search-worker-")), "worker.cjs");
	writeFileSync(path, `const { parentPort } = require("node:worker_threads"); parentPort.on("message", (request) => { ${body} });`);
	configureHistorySearchWorker(path);
}
const job = (query: string) => ({ view: "v", dir: "/nowhere", sessionId: "s", query });
const ok = `{ status: "ok", sessionId: "s", total: 1, start: 0, hits: [] }`;

afterEach(() => configureHistorySearchWorker(null));

describe("the chat search worker", () => {
	it("matches answers to queries by id, whatever their order", async () => {
		worker(`globalThis.held ??= []; held.push(request); if (held.length === 2) for (const { id, job } of held.reverse()) parentPort.postMessage({ id, result: { ...${ok}, sessionId: job.query } });`);
		const answers = await Promise.all([searchHistory(job("one")), searchHistory(job("two"))]);
		expect(answers.map((answer) => answer.status === "ok" && answer.sessionId)).toEqual(["one", "two"]);
	});

	it("fails the query the worker could not answer", async () => {
		worker(`parentPort.postMessage({ id: request.id, error: "broken file" });`);
		await expect(searchHistory(job("x"))).rejects.toThrow("broken file");
	});

	it("fails what waits when the worker dies, and starts another for the next query", async () => {
		worker(`if (request.job.query === "die") process.exit(1); parentPort.postMessage({ id: request.id, result: ${ok} });`);
		await expect(searchHistory(job("die"))).rejects.toThrow(/stopped/);
		await expect(searchHistory(job("x"))).resolves.toMatchObject({ status: "ok" });
	});

	it("passes a cancel on to the worker", async () => {
		worker(`if (request.kind === "search") globalThis.id = request.id; else parentPort.postMessage({ id, result: { status: "superseded" } });`);
		const waiting = searchHistory(job("x"));
		cancelHistorySearch("v");
		await expect(waiting).resolves.toEqual({ status: "superseded" });
	});
});
