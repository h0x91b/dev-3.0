// S0 spike probe: runs only when DEV3_HARNESS_SPIKE_OUT is set at launch (see index.ts), so a
// normal start never imports it. Drives the harness worker against a fake endpoint and writes
// what it measured to that file. Not product code: H2a replaces it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createLogger } from "../logger";
import { spawnSync } from "../spawn";
import type { HarnessTurnOptions, HarnessWorkerReply, HarnessWorkerRequest } from "./spike-protocol";

const log = createLogger("harness-spike");

interface Snapshot {
	label: string;
	atMs: number;
	rssMb: number;
	footprint: string | null;
	workerHeapMb?: number;
}

function footprint(): string | null {
	try {
		const r = spawnSync(["/usr/bin/footprint", "-p", String(process.pid)], { stdout: "pipe", stderr: "pipe" });
		const out = new TextDecoder().decode(r.stdout);
		return out.match(/Footprint:\s*([\d.]+ \w+)/)?.[1] ?? `unparsed(exit ${r.exitCode}): ${out.slice(0, 120)}${new TextDecoder().decode(r.stderr).slice(0, 200)}`;
	} catch (error) {
		return `error: ${String(error)}`;
	}
}

class WorkerClient {
	private seq = 0;
	private readonly pending = new Map<number, (r: HarnessWorkerReply) => void>();
	constructor(readonly worker: Worker) {
		worker.onmessage = (e: MessageEvent<HarnessWorkerReply>) => {
			this.pending.get(e.data.id)?.(e.data);
			this.pending.delete(e.data.id);
		};
	}
	async call<T>(req: Omit<HarnessWorkerRequest, "id"> & Record<string, unknown>): Promise<T> {
		const id = ++this.seq;
		const reply = await new Promise<HarnessWorkerReply>((res) => {
			this.pending.set(id, res);
			this.worker.postMessage({ ...req, id });
		});
		if (!reply.ok) throw new Error(reply.error);
		return reply.result as T;
	}
}

export async function runHarnessSpike(outFile: string, appRoot: string): Promise<void> {
	const dir = process.env.DEV3_HARNESS_SPIKE_DIR ?? "";
	const turns = Number(process.env.DEV3_HARNESS_SPIKE_TURNS ?? 200);
	const settleMs = Number(process.env.DEV3_HARNESS_SPIKE_SETTLE_MS ?? 20_000);
	const t0 = performance.now();
	const snaps: Snapshot[] = [];
	const results: Record<string, unknown> = {};
	let client: WorkerClient | null = null;
	const snap = async (label: string) => {
		const workerHeapMb = client ? (await client.call<{ heapUsedMb: number }>({ op: "mem" })).heapUsedMb : undefined;
		Bun.gc(true);
		const s = { label, atMs: Math.round(performance.now() - t0), rssMb: Math.round(process.memoryUsage().rss / 1048576), footprint: footprint(), workerHeapMb };
		snaps.push(s);
		log.info("snapshot", s);
	};
	const save = (status: string) =>
		writeFileSync(outFile, `${JSON.stringify({ status, pid: process.pid, appRoot, snaps, results }, null, 2)}\n`);

	try {
		await Bun.sleep(settleMs);
		await snap("idle-before-worker");
		const chunkPath = resolve(appRoot, "harness", "pi-sdk.js");
		const workerPath = resolve(appRoot, "workers", "harness-worker.js");
		const agentDir = join(dir, "agent");
		const env = {
			...process.env,
			PI_CODING_AGENT_DIR: agentDir,
			PI_OFFLINE: "1",
			PI_SKIP_VERSION_CHECK: "1",
			PI_TELEMETRY: "0",
		} as Record<string, string>;
		const live = new WorkerClient(new Worker(workerPath, { env }));
		client = live;
		await Bun.sleep(500);
		await snap("worker-spawned");
		results.load = await live.call({ op: "load", chunkPath });
		await snap("pi-loaded");

		const wt = join(dir, "wt");
		mkdirSync(wt, { recursive: true });
		const base = (o: Partial<HarnessTurnOptions>): HarnessTurnOptions => ({
			agentDir, cwd: wt, sessionDir: join(dir, "sessions"), sessionId: `s-${Date.now()}`, prompt: "go", modelId: "fake-1", ...o,
		});
		const turn = (o: Partial<HarnessTurnOptions>) => live.call({ op: "turn", options: base(o) });

		const resumeId = `resume-${Date.now()}`;
		results.resume = [];
		for (let i = 1; i <= 3; i++) (results.resume as unknown[]).push(await turn({ sessionId: resumeId, prompt: `turn ${i}` }));
		await snap("after-3-resume-turns");
		const skip = new Set((process.env.DEV3_HARNESS_SPIKE_SKIP ?? "").split(","));
		if (!skip.has("extension")) results.extension = await turn({ modelId: "fake-ext", extPaths: [join(dir, "ext", "spike-ext.ts")] });
		if (!skip.has("codemode")) results.codemode = await turn({ modelId: "fake-codemode", codemode: true });
		if (!skip.has("image")) results.image = await turn({ modelId: "fake-image" });
		if (!skip.has("abort")) results.abort = await turn({ modelId: "fake-slow", abortAfterMs: 800 });
		await snap("after-feature-turns");
		save("running");

		const tLoop = performance.now();
		for (let i = 1; i <= turns; i++) {
			await turn({ sessionId: `loop-${i}`, prompt: `loop ${i}` });
			if (i === 1 || i % 50 === 0) await snap(`after-${i}-turns`);
		}
		results.msPerTurn = Math.round((performance.now() - tLoop) / turns);
		live.worker.terminate();
		client = null;
		await Bun.sleep(1000);
		await snap("after-terminate");
		await Bun.sleep(5000);
		await snap("after-terminate-+5s");
		save("done");
	} catch (error) {
		results.error = String((error as Error)?.stack ?? error);
		save("failed");
		log.error("harness spike failed", { error: String(error) });
	}
}
