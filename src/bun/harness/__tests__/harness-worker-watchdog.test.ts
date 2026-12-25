/**
 * A silent account worker, for real: the built chunk, the real worker, two chats in it and a fake provider on 127.0.0.1.
 * Every time of the product's policy is divided by SCALE, so a 45 s block meets its 60 s limit in seconds.
 * decisions/2026/12/24/harness-worker-silence-limit.md
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openLoopbackGate } from "./fixtures/loopback-gate";
import { DEFAULT_WORKER_POLICY } from "../account-worker";
import type { HarnessTurnResult } from "../protocol";
import { TestPrograms } from "./test-programs";

const REPO = resolve(__dirname, "../../../..");
const DRIVER = resolve(__dirname, "fixtures/watchdog-driver.ts");
const SCALE = 4;
const LIMIT_MS = DEFAULT_WORKER_POLICY.silenceLimitMs / SCALE;

type Ended = Pick<HarnessTurnResult, "outcome" | "stopCause" | "error" | "promptSent"> & { endedAt: number };
interface Report {
	neighbour: Ended;
	blocker: Ended;
	stop: { result: Ended; tookMs: number; commandRunning: boolean; neighbours: number };
	endedAfterBlockMs: number;
	commandRunning: boolean;
	/** `child` and `shell`, once the neighbour's own command ran to its end. */
	commandEnd: string[];
	serverRunning: boolean;
	sessionGrew: boolean;
	answersAgain: boolean;
	alive: boolean;
}

const SCENARIOS = ["hang", "stop"];
const reports = new Map<string, Report>();
/** The other machines each scenario asked for, and was refused. */
const reachedOut: Record<string, string[]> = {};
let root = "";

const programs = new TestPrograms();

async function run(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
	const { code, stderr } = await programs.run("bun", args, { cwd: REPO, env });
	if (code !== 0) {
		await programs.stop();
		throw new Error(`${args.join(" ")} exited ${code}: ${stderr}`);
	}
}

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "dev3-harness-watchdog-"));
	const chunk = join(root, "harness");
	await run(["scripts/build-harness-chunk.ts", chunk]);
	await Promise.all(SCENARIOS.map(async (scenario) => {
		const dir = join(root, scenario);
		const [home, tmp] = ["home", "tmp"].map((name) => join(dir, name));
		for (const path of [home, tmp]) mkdirSync(path, { recursive: true });
		const gate = await openLoopbackGate();
		await run([DRIVER, scenario, join(chunk, "pi-sdk.js"), dir, String(SCALE)], { ...process.env, ...gate.env, HOME: home, TMPDIR: tmp, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" });
		gate.close();
		if (gate.tried.size) reachedOut[scenario] = [...gate.tried].sort();
		reports.set(scenario, JSON.parse(readFileSync(join(dir, "result.json"), "utf8")));
	}));
}, 240_000);

afterAll(async () => {
	await programs.stop();
	if (root) rmSync(root, { recursive: true, force: true });
});

it("reaches no other machine from any scenario", () => {
	expect(reachedOut).toEqual({});
});

describe("a worker that never comes back", () => {
	it("is ended with both chats and the commands they ran", () => {
		const report = reports.get("hang")!;
		for (const chat of [report.neighbour, report.blocker]) expect(chat).toMatchObject({ outcome: "interrupted", stopCause: "unresponsive-worker" });
		expect(report.alive).toBe(false);
		expect(report.endedAfterBlockMs).toBeGreaterThan(LIMIT_MS * 0.8);
		expect(report.commandRunning).toBe(false);
		// The driver let the command go after the kill: neither its child nor the rest of its line ever ran.
		expect(report.commandEnd).toEqual([]);
	});

	it("leaves a server the agent had started in the background alone", () => {
		expect(reports.get("hang")!.serverRunning).toBe(true);
	});
});

it("stops one chat of a silent worker at once, with its command, and leaves the other", () => {
	const { stop, blocker, sessionGrew, answersAgain, commandEnd } = reports.get("stop")!;
	expect(stop.result.outcome).toBe("aborted");
	expect(stop.commandRunning).toBe(false);
	expect(stop.neighbours).toBe(1);
	expect(blocker.outcome).toBe("settled");
	expect(answersAgain).toBe(true);
	// Awake again, the thread still holds the stopped turn: it must not write to a chat that may have moved on.
	expect(sessionGrew).toBe(false);
	expect(commandEnd).toEqual([]);
});
