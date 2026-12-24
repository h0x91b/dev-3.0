import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentUsageScanJob } from "../agent-usage-scan";
import { configureAgentUsageWorker, runAgentUsageScan } from "../agent-usage-scan-runner";

// Plain-JS stand-ins for the bundled worker: the contract is one job in, one reply out.
let dir: string;
const job = (over: Partial<AgentUsageScanJob> = {}): AgentUsageScanJob => ({
	notBefore: -Infinity, dev3Home: join(dir, "dev3"), home: dir, claudeRoots: [], codexStores: [], copilotHome: join(dir, "copilot"),
	openCode: { databases: [], authFile: join(dir, "auth.json") }, piRoots: [], ompRoots: [],
	apiKeySessions: new Set(["s"]), catalog: { providers: [], models: [] }, rates: {}, ...over,
});
function worker(body: string): void {
	const path = join(dir, "worker.mjs");
	writeFileSync(path, `import { parentPort, workerData } from "node:worker_threads";\n${body}\n`);
	configureAgentUsageWorker(path);
}

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "usage-runner-")); });
afterEach(() => {
	configureAgentUsageWorker(null);
	rmSync(dir, { recursive: true, force: true });
});

describe("runAgentUsageScan", () => {
	it("hands the whole job to the worker and returns its result", async () => {
		worker(`parentPort.postMessage({ result: { window: workerData.notBefore, keys: workerData.apiKeySessions.has("s") } });`);
		expect(await runAgentUsageScan(job())).toEqual({ window: -Infinity, keys: true });
	});

	it("fails on a reported error or a dead worker, and still serves the next scan", async () => {
		worker(`if (workerData.home === "error") parentPort.postMessage({ error: "boom" });
			else if (workerData.home === "die") process.exit(3);
			else parentPort.postMessage({ result: "ok" });`);
		const scans = [runAgentUsageScan(job({ home: "error" })), runAgentUsageScan(job({ home: "die" })), runAgentUsageScan(job())];
		expect((await Promise.allSettled(scans)).map((scan) => scan.status === "fulfilled" ? scan.value : String(scan.reason))).toEqual([
			"Error: boom", expect.stringContaining("exited with code 3"), "ok",
		]);
	});

	it("runs scans one at a time", async () => {
		worker(`import { existsSync, rmSync, writeFileSync } from "node:fs";
			const busy = workerData.home + "/busy";
			const overlap = existsSync(busy);
			writeFileSync(busy, "");
			setImmediate(() => { rmSync(busy, { force: true }); parentPort.postMessage({ result: { overlap } }); });`);
		expect(await Promise.all([runAgentUsageScan(job()), runAgentUsageScan(job()), runAgentUsageScan(job())])).toEqual(Array(3).fill({ overlap: false }));
	});

	it("scans inline when the build ships no worker", async () => {
		configureAgentUsageWorker(join(dir, "missing.js"));
		expect((await runAgentUsageScan(job())).report.days).toEqual([]);
	});
});
