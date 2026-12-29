import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveContractScenarios } from "../../../../test-workers";
import type { HarnessTurnResult, HarnessWorkerStats } from "../protocol";
import { currentShare, runAdaptivePool } from "./fixtures/adaptive-pool";
import { openLoopbackGate } from "./fixtures/loopback-gate";
import { TestPrograms } from "./test-programs";
import type { Turn } from "./fixtures/observed-turn";

const REPO = resolve(__dirname, "../../../..");
const DRIVER = resolve(__dirname, "fixtures/contract-driver.ts");

const SCENARIOS = [
	"one-turn",
	"abort-one-call",
	"stray-throw",
	"spin-terminate",
	"worker-env",
	"codemode",
	"image",
	"heartbeat",
	"slow-load",
	"recycle",
	"trusted-tier",
	"broken-extension",
	"host-in-worker",
	"memory",
] as const;
type Scenario = (typeof SCENARIOS)[number];

/** Started first: one of these started late runs alone at the end of the file. */
const SLOWEST: readonly Scenario[] = ["slow-load", "memory"];

let root = "";
let chunkDir = "";
const results = new Map<Scenario, unknown>();
const programs = new TestPrograms();
/** The other machines each scenario asked for, and was refused. */
const reachedOut: Partial<Record<Scenario, string[]>> = {};

function output<T>(scenario: Scenario): T {
	const value = results.get(scenario);
	if (!value) throw new Error(`scenario ${scenario} produced no result`);
	return value as T;
}

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "dev3-harness-contract-"));
	chunkDir = join(root, "harness");
	const build = await programs.run("bun", ["scripts/build-harness-chunk.ts", chunkDir], { cwd: REPO });
	if (build.code !== 0) throw new Error(`chunk build failed: ${build.stderr}`);
	// Each is a bun process of about 500 MB with workers of its own: too many at once starve the machine until turns fail.
	const slowest = new Set<Scenario>(SLOWEST);
	const order = [...SLOWEST, ...SCENARIOS.filter((scenario) => !slowest.has(scenario))];
	const runScenario = async (scenario: Scenario): Promise<void> => {
		const workDir = mkdtempSync(join(root, `${scenario}-`));
		// A Bun Worker takes HOME from the process's OS env, never from its `env` option, so the
		// scratch HOME that keeps the user's ~/.agents out of every turn has to be set here.
		// Bun caches a worker's transpiled code with `process.env.HOME` written into it, so a shared cache gives every
		// scenario the first one's HOME.
		const gate = await openLoopbackGate();
		const env = { ...process.env, ...gate.env, HOME: join(workDir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" };
		const outcome = await programs.run("bun", [DRIVER, scenario, join(chunkDir, "pi-sdk.js"), workDir], { cwd: REPO, env });
		gate.close();
		if (gate.tried.size) reachedOut[scenario] = [...gate.tried].sort();
		if (outcome.code !== 0) throw new Error(`scenario ${scenario} exited ${outcome.code}${gate.tried.size ? `, refused ${[...gate.tried].join(", ")}` : ""}: ${outcome.stderr}`);
		results.set(scenario, JSON.parse(readFileSync(join(workDir, "result.json"), "utf8")));
	};
	const limits = resolveContractScenarios();
	const fixed = limits.min === limits.max;
	try {
		await runAdaptivePool(order, runScenario, { start: limits.start, share: fixed ? async () => limits.max : () => currentShare(limits) });
	} catch (error) {
		await programs.stop();
		throw error;
	}
	// On a machine other agents swamp a run takes over 10 minutes: at load 300, 5 minutes covered 39 scenarios.
}, process.env.CI ? 300_000 : 1_800_000);

afterAll(async () => {
	// A beforeAll that ran out of time leaves its scenarios running.
	await programs.stop();
	if (root) rmSync(root, { recursive: true, force: true });
});

it("reaches no other machine from any scenario", () => {
	expect(reachedOut).toEqual({});
});

describe("the built chunk", () => {
	it("is the pinned pi, with its own package.json and the @bun banner", () => {
		const pinned = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).dependencies[
			"@earendil-works/pi-coding-agent"
		];
		const pkg = JSON.parse(readFileSync(join(chunkDir, "package.json"), "utf8"));
		expect(pkg.version).toBe(pinned);
		expect(readFileSync(join(chunkDir, "pi-sdk.js"), "utf8").startsWith("// @bun\n")).toBe(true);
		expect(output<Turn>("one-turn").result.piVersion).toBe(pinned);
	});

	it("carries pi's Bedrock request code, which a bundle cannot load from pi-ai's own files", () => {
		expect(readFileSync(join(chunkDir, "pi-sdk.js"), "utf8")).toContain("ConverseStreamCommand");
	});

	it("carries no install telemetry reporter", () => {
		expect(readFileSync(join(chunkDir, "pi-sdk.js"), "utf8")).not.toContain("report-install");
	});
});

describe("§1: one turn, resume, handled input, park, cancel", () => {
	it("runs a turn to settle, with the task env reaching bash through the spawn hook", () => {
		const turn = output<Turn>("one-turn");
		expect(turn.result.outcome).toBe("settled");
		expect(turn.result.extensionErrors).toEqual([]);
		expect(turn.events.agent_settled).toBe(1);
		expect(turn.toolResults).toEqual(["bash: hello-from-tool task=task-contract\n"]);
		expect(turn.requests.map((r) => r.messages)).toEqual([2, 4]);
		expect(turn.result.sessionHeaderVersion).toBe(3);
	});
});

describe("the user's Abort of one running call", () => {
	type Part = {
		aliveBefore: Record<string, boolean>;
		aliveAfter: Record<string, boolean>;
		outcome: string;
		late: string;
		ends: { toolName: string; isError: boolean; userAborted: boolean; text: string }[];
		childEnds: { isError: boolean; userAborted: boolean }[];
		children: { outcome: string; stopCause?: string }[];
		models: string[];
		lastParentRaw: string;
		stored: { toolName: string; isError: boolean; userAborted: boolean }[];
		settledAfterAbortMs: number;
	};
	type Out = {
		parent: Part & { wrongRun: string; wrongCall: string; first: string; duplicate: string; launch: string; stopped: number };
		nested: Part & { inner: string; parentLongAliveAfterChild: boolean; long: string };
		otherChat: { outcome: string; toolResults: string[] };
		canaryAlive: boolean;
	};
	const out = () => output<Out>("abort-one-call");
	// Calls end in whatever order their work allows on a loaded box: compare what ended, not the order.
	const ended = (part: Part) => part.ends.map((end) => `${end.toolName} error=${end.isError} aborted=${end.userAborted}`).sort();

	it("kills the aborted bash's and the stopped subagent's whole process trees, and only theirs", () => {
		const { parent, nested, canaryAlive, otherChat } = out();
		for (const part of [parent, nested]) {
			expect(Object.values(part.aliveBefore)).toEqual([true, true, true, true]);
			expect(Object.values(part.aliveAfter)).toEqual([false, false, false, false]);
		}
		expect(canaryAlive).toBe(true);
		expect(otherChat).toEqual({ outcome: "settled", toolResults: ["bash: slept\n"] });
	});

	it("acts only on the live call it names: another run, an unknown id, a repeat and a late click abort nothing", () => {
		const { parent } = out();
		expect(parent).toMatchObject({ wrongRun: "not-running", wrongCall: "not-running", first: "aborting", late: "not-running" });
		// The launch itself is over at once: what the user stops is the subagent.
		expect(parent).toMatchObject({ launch: "not-running", stopped: 1, children: [{ outcome: "aborted", stopCause: "user-aborted" }] });
		// The first Abort settled the call before the second click arrived: nothing is left to abort.
		expect(["aborting", "not-running"]).toContain(parent.duplicate);
	});

	it("settles each aborted call once, with partial output and an explicit note; siblings finish; the parent goes on", () => {
		const { parent } = out();
		expect(parent.outcome).toBe("settled");
		expect(ended(parent)).toEqual(["bash error=false aborted=false", "bash error=false aborted=false", "bash error=true aborted=true", "subagent error=false aborted=false"]);
		const aborted = parent.ends.filter((end) => end.userAborted);
		expect(aborted.find((end) => end.toolName === "bash")?.text).toContain("long-started");
		expect(parent.ends.filter((end) => !end.isError && end.toolName === "bash").map((end) => end.text).sort()).toEqual(["sibling-a-ok\n", "sibling-b-ok\n"]);
		// The session file stores the calls in batch order: the long bash and the subagent first.
		expect(parent.stored.map((entry) => entry.userAborted)).toEqual([true, false, false, false]);
		// One more model call with every result and the note, and nothing run again.
		expect(parent.models.filter((model) => model === "fake-abort-batch")).toHaveLength(2);
		expect(parent.lastParentRaw.match(/The user aborted this tool call/g)).toHaveLength(1);
		expect(parent.lastParentRaw.match(/sleep 600 & echo/g)).toHaveLength(1);
	});

	it("aborts a call inside a subagent alone: the child answers, the parent's own long call keeps running until aborted", () => {
		const { nested } = out();
		expect(nested).toMatchObject({ inner: "aborting", parentLongAliveAfterChild: true, long: "aborting", children: [{ outcome: "settled" }], outcome: "settled" });
		expect(nested.childEnds).toEqual([{ isError: true, userAborted: true }]);
		expect(ended(nested)).toEqual(["bash error=false aborted=false", "bash error=false aborted=false", "bash error=true aborted=true", "subagent error=false aborted=false"]);
	});
});

describe("§5: containment", () => {
	it("survives an extension's stray throw outside pi, and keeps the worker for the next turn", () => {
		const out = output<{ first: Turn; second: Turn; alive: boolean; strayErrors: string[] }>("stray-throw");
		expect(out.first.result.outcome).toBe("settled");
		expect(out.second.result.outcome).toBe("settled");
		expect(out.alive).toBe(true);
		expect(out.strayErrors.join("\n")).toContain("stray timer throws");
	});

	it("keeps the host beating while a worker spins, and terminate() ends the spin", () => {
		const out = output<{ turn: Turn; beats: number; spinMs: number; alive: boolean }>("spin-terminate");
		expect(out.turn.result.outcome).toBe("interrupted");
		expect(out.turn.result.error).toBe("terminated by the contract test");
		expect(out.alive).toBe(false);
		// 50 ms beats over the 2 s the worker spins: a frozen host would show a handful.
		expect(out.beats).toBeGreaterThan(15);
		expect(out.spinMs).toBeLessThan(30_000);
	});

	it("gives the worker its own env: account dir, account vars, privacy flags; task vars reach bash only", () => {
		const out = output<{ turn: Turn; hostAgentDir: string | null; hostAccountOnly: string | null }>("worker-env");
		const line = out.turn.toolResults[0] ?? "";
		expect(line).toMatch(/PI_CODING_AGENT_DIR=\S+\/agent /);
		expect(line).toContain("ACCOUNT_ONLY=account-value");
		// The Bedrock AWS file is the SDK's alone: the agent's own `aws` keeps the user's ~/.aws.
		expect(line).toMatch(/AWS_CONFIG_FILE=(\s|$)/);
		expect(line).toContain("TASK_ONLY=task-value");
		expect(line).toContain("PI_OFFLINE=1");
		expect(line).toContain("PI_SKIP_VERSION_CHECK=1");
		expect(line).toContain("PI_TELEMETRY=0");
		expect(out.hostAgentDir).toBeNull();
		expect(out.hostAccountOnly).toBeNull();
	});
});

describe("features the chunk must carry", () => {
	it("runs codemode from the shipped QuickJS wasm and worker file", () => {
		const turn = output<Turn>("codemode");
		expect(turn.result.activeTools).toContain("codemode");
		expect(turn.toolResults[0]).toMatch(/codemode: .*42/s);
	});

	it("resizes a large image with the shipped photon wasm", () => {
		const turn = output<Turn>("image");
		expect(turn.toolResults[0]).toContain("original 2600x2600, displayed at 2000x2000");
	});
});

describe("an extension that breaks a turn", () => {
	it("never costs the user the chat: a bad result, a chat it already damaged, a turn that cannot end", () => {
		expect(output<unknown>("broken-extension")).toEqual({
			hadDamage: true,
			keptFile: true,
			outcomes: { bad: "settled", next: "settled", reopened: "settled", noJson: "error", stopped: "aborted" },
		});
	});
});

describe("H5b-2 trusted tier: installed agent parts in a turn (review 2593 W3)", () => {
	type View = { outcome: string; extensionErrors: string[]; requests: number; tools: string[] };
	type Out = { paths: Record<"good" | "swapped" | "sibling" | "broken", string>; loaded: View; marker: boolean; jitiCache: string[]; tampered: View; siblingImport: View; throws: View; example: View };

	it("loads an agent part from its content-addressed copy on the user's own code (the control)", () => {
		const out = output<Out>("trusted-tier");
		expect(out.loaded).toMatchObject({ outcome: "settled", extensionErrors: [] });
		expect(out.loaded.tools).toContain("trusted_tool");
		expect(out.marker).toBe(true);
	});

	it("runs the bytes it hashed: no jiti transform cache is written that a later load would run instead (review 2594 W1)", () => {
		const out = output<Out>("trusted-tier");
		expect(out.loaded.outcome).toBe("settled");
		expect(out.jitiCache).toEqual([]);
	});

	it("fails the turn, before any request, when the copy is not the consented bytes", () => {
		const out = output<Out>("trusted-tier");
		expect(out.tampered).toMatchObject({ outcome: "error", requests: 0, extensionErrors: ["<inline:dev3-extension:swapped>: is not the code that was consented to"] });
	});

	it("refuses an import of a file the consent never covered", () => {
		const out = output<Out>("trusted-tier");
		expect(out.siblingImport).toMatchObject({
			outcome: "error",
			requests: 0,
			extensionErrors: ['<inline:dev3-extension:sibling>: imports "../lib.js": an agent part may import only node builtins and the pi packages dev3 bundles'],
		});
	});

	it("fails the turn naming the part when it throws while loading, so the host can name the extension", () => {
		const out = output<Out>("trusted-tier");
		expect(out.throws.outcome).toBe("error");
		expect(out.throws.requests).toBe(0);
		expect(out.throws.extensionErrors).toEqual([expect.stringMatching(/^<inline:dev3-extension:broken>: .*agent part broke/)]);
	});
});

describe("H2a lifecycle: deadlines, heartbeat, recycling (design D1 Containment, n2, n4, DW5)", () => {
	it("survives the chunk load, then ends a frozen worker after two silent heartbeat checks", () => {
		const out = output<{ warm: Turn; spin: Turn; convictedAfterMs: number; alive: boolean }>("heartbeat");
		expect(out.warm.result.outcome).toBe("settled");
		expect(out.spin.result.outcome).toBe("interrupted");
		expect(out.spin.result.stopCause).toBe("unresponsive-worker");
		// -1: the worker was convicted before it reached the spin, i.e. while still healthy.
		expect(out.convictedAfterMs).toBeGreaterThanOrEqual(2_000);
		expect(out.convictedAfterMs).toBeLessThan(20_000);
		expect(out.alive).toBe(false);
	});

	it("does not convict a worker that blocks while loading an extension, within the load window", () => {
		const out = output<{ healthy: Turn; healthyAlive: boolean; silentChecksSurvived: number }>("slow-load");
		// The stop cause and error too: toMatchObject's diff shows only the keys it was given.
		const { outcome, stopCause, error } = out.healthy.result;
		expect({ outcome, stopCause, error }).toEqual({ outcome: "settled", stopCause: undefined, error: undefined });
		expect(out.healthyAlive).toBe(true);
		// Released only after three silent checks: one past the two that convict a worker outside a load.
		expect(out.silentChecksSurvived).toBeGreaterThanOrEqual(3);
	});

	it("still convicts a worker frozen in an extension's load, once the load window passes", () => {
		const out = output<{ frozen: Turn; frozenAfterMs: number; frozenAlive: boolean }>("slow-load");
		expect(out.frozen.result.outcome).toBe("interrupted");
		expect(out.frozen.result.stopCause).toBe("unresponsive-worker");
		expect(out.frozen.result.error).toMatch(/silent for \d+ ms while loading code/);
		expect(out.frozenAfterMs).toBeGreaterThanOrEqual(12_000);
		expect(out.frozenAfterMs).toBeLessThan(40_000);
		expect(out.frozenAlive).toBe(false);
	});

	it("recycles a worker after maxTurns and after its idle timeout", () => {
		const out = output<{
			first: Turn;
			aliveAfterFirst: boolean;
			afterRecycle: HarnessTurnResult;
			aliveRightAfter: boolean;
			idleStopMs: number;
		}>("recycle");
		expect(out.first.result.outcome).toBe("settled");
		expect(out.aliveAfterFirst).toBe(true);
		expect(out.afterRecycle.outcome).toBe("interrupted");
		expect(out.afterRecycle.error).toBe("recycled after 2 turns");
		expect(out.aliveRightAfter).toBe(true);
		expect(out.idleStopMs).toBeLessThan(10_000);
	});
});

describe("the host inside a Worker, as the Electrobun desktop app runs it", () => {
	type Host = { isMainThread: boolean; error?: string; messages: { role: string; text: string }[]; pushes: string[] };

	it("sends a message once configureHarnessRuntime marked the host at boot", () => {
		const { booted } = output<{ booted: Host }>("host-in-worker");
		expect(booted.isMainThread).toBe(false);
		expect(booted.error).toBeUndefined();
		expect(booted.pushes).toContain("turn-ended:settled");
		expect(booted.messages).toEqual([
			{ role: "user", text: "from the host worker" },
			{ role: "assistant", text: expect.stringMatching(/^done after \d+ messages$/) },
		]);
	});

	it("refuses the run lock to a module instance nothing marked, such as a harness worker's", () => {
		const { unbooted } = output<{ unbooted: Host }>("host-in-worker");
		expect(unbooted.error).toMatch(/run\.lock is taken only by the dev3 host/);
		expect(unbooted.messages).toEqual([]);
		expect(unbooted.pushes).toEqual([]);
	});
});

describe("memory regression (design Investigation §4)", () => {
	// Heap MB swings by tens of MB with JIT code, so it is reported, not asserted. Retention shows in these two.
	// Live objects drift up to ~4 % on a loaded box without a leak; the leak control grows ~50 % in 20 turns.
	const LEAK_GROWTH = 0.1;
	it("collects every turn's session, and keeps the live object count flat over 150 turns", () => {
		const out = output<{ samples: ({ turn: number } & HarnessWorkerStats)[]; outcomes: Record<string, number> }>(
			"memory",
		);
		expect(out.outcomes).toEqual({ settled: 150 });
		const first = out.samples[0];
		const last = out.samples[out.samples.length - 1];
		expect(last.turn).toBe(150);
		expect(last.liveSessions).toBeLessThanOrEqual(2);
		expect((last.liveObjects - first.liveObjects) / first.liveObjects).toBeLessThan(LEAK_GROWTH);
	});
});

