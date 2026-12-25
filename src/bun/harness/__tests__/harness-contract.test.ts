/**
 * Contract tests for the embedded pi (design `decisions/2026/12/09/own-harness-design.md`,
 * Investigation §1 and §5, the Appendix's containment table, and D1's trust rule).
 *
 * They run real turns: the chunk is built with `scripts/build-harness-chunk.ts` (the same
 * esbuild bundle the app ships), and each scenario runs under Bun through the real worker
 * (`fixtures/contract-driver.ts`) against a fake OpenAI endpoint on 127.0.0.1. A pi upgrade
 * that changes any of these behaviours fails here, not in a user's task.
 */
import { ANSWER_TOPICS_RULE } from "../../../shared/harness-answer-topics";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveContractScenarios } from "../../../../test-workers";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import type { HarnessTurnResult, HarnessWorkerStats } from "../protocol";
import { currentShare, runAdaptivePool } from "./fixtures/adaptive-pool";
import { openLoopbackGate } from "./fixtures/loopback-gate";
import { TestPrograms } from "./test-programs";
import type { Turn } from "./fixtures/observed-turn";

const REPO = resolve(__dirname, "../../../..");
const DRIVER = resolve(__dirname, "fixtures/contract-driver.ts");

const SCENARIOS = [
	"one-turn",
	"handoff-model",
	"resume",
	"extension-tool",
	"abort-one-call",
	"stray-throw",
	"spin-terminate",
	"account-env-spawn",
	"worker-env",
	"codemode",
	"image",
	"claude-files",
	"heartbeat",
	"slow-load",
	"recycle",
	"trusted-tier",
	"account-limits",
	"host-in-worker",
	"async-subagents",
	"subagent-roles",
	"subagent-restart",
	"memory",
	"memory-leak",
	"long-retry",
	"delegation-hint",
	"provider-auth-wire",
	"answer-topics",
	"steer-interrupt",
	"agent-steer",
] as const;
type Scenario = (typeof SCENARIOS)[number];

/** Started first: one of these started late runs alone at the end of the file. */
const SLOWEST: readonly Scenario[] = ["async-subagents", "slow-load", "agent-steer"];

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

describe("the account limits a turn passes on", () => {
	type Reported = { outcome: string; asked: boolean; windows: unknown[] };
	const out = () => output<Record<"without" | "subscription" | "custom" | "refused", Reported> & { subagent: { outcome: string; windows: unknown[] } }>("account-limits");
	const windows = [
		{ id: "five_hour", usedPercent: 42, resetsAt: 1_900_000_000_000, windowMinutes: 300 },
		{ id: "seven_day", usedPercent: 18, resetsAt: 1_900_500_000_000, windowMinutes: 10_080 },
	];

	it("are those of Claude's reply headers, also on a refused request", () => {
		expect(out().subscription).toEqual({ outcome: "settled", asked: true, windows: [windows] });
		expect(out().refused).toMatchObject({ asked: true, windows: [windows] });
	});

	it("are also those of a subagent's replies", () => {
		expect(out().subagent).toEqual({ outcome: "settled", windows: [windows] });
	});

	it("are none without the headers, or from a custom provider, whose account is not this one", () => {
		expect(out().without).toEqual({ outcome: "settled", asked: true, windows: [] });
		expect(out().custom).toEqual({ outcome: "settled", asked: true, windows: [] });
	});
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

	it("retells a handoff on the default Opus or the picked model, and on none where the account lists neither Opus", () => {
		const ready = (model: string) => ({ result: { state: "ready", summary: "answered" }, sent: [model] });
		expect(output("handoff-model")).toEqual({
			with56: ready("claude-opus-5-6"),
			without56: ready("claude-opus-5-5"),
			denied: ready("claude-opus-5-5"),
			neither: { result: { state: "failed", error: "model" }, sent: [] },
			picked: ready("claude-fable-5-2"),
			pickedOlder: ready("claude-opus-5-5"),
			pickedOnly: ready("claude-fable-5-2"),
			// Picked on a subscription, and only a key is left: the conversation never reaches it.
			onKeyNow: { result: { state: "failed", error: "payment" }, sent: [] },
			onItsKey: ready("claude-opus-5-6"),
		});
	});

	it("runs a turn to settle, with the task env reaching bash through the spawn hook", () => {
		const turn = output<Turn>("one-turn");
		expect(turn.result.outcome).toBe("settled");
		expect(turn.result.extensionErrors).toEqual([]);
		expect(turn.events.agent_settled).toBe(1);
		expect(turn.toolResults).toEqual(["bash: hello-from-tool task=task-contract\n"]);
		expect(turn.requests.map((r) => r.messages)).toEqual([2, 4]);
		expect(turn.result.sessionHeaderVersion).toBe(3);
	});

	it("resumes one session file across turns: the model sees 2 → 6 → 10 messages", () => {
		const { turns, sessionFiles } = output<{ turns: Turn[]; sessionFiles: string[] }>("resume");
		expect(turns.map((t) => t.requests[0]?.messages)).toEqual([2, 6, 10]);
		expect(sessionFiles).toHaveLength(1);
		expect(sessionFiles[0]).toMatch(/_resumed\.jsonl$/);
	});

	it("shows the model a meter on every call, never stored: the fresh one last, its message and call counted", () => {
		const one = output<Turn>("one-turn");
		const fresh = one.requests.map((r) => r.meters[r.meters.length - 1]);
		expect(fresh[0]).toBe("[dev3 meter] message 1 · call 1 · context unknown of 128k tokens");
		// The second call reads the first reply's usage (the fake reports 15 tokens).
		expect(fresh[1]).toBe("[dev3 meter] message 1 · call 2 · context 15 of 128k tokens (0%)");
		for (const r of one.requests) expect(r.raw[r.raw.length - 1]).toContain("[dev3 meter]");
		const { turns } = output<{ turns: Turn[] }>("resume");
		expect(turns.map((t) => t.requests[0]?.meters[t.requests[0].meters.length - 1])).toEqual([
			expect.stringMatching(/^\[dev3 meter\] message 1 · call 1 /),
			expect.stringMatching(/^\[dev3 meter\] message 2 · call 1 /),
			expect.stringMatching(/^\[dev3 meter\] message 3 · call 1 /),
		]);
	});

	it("sends an append-only message list: each call extends the one before, within a run and across resumed turns (review 2662 W4)", () => {
		const extendsPrevious = (calls: string[][]) =>
			calls.slice(1).map((call, index) => call.length > calls[index].length && calls[index].every((message, at) => call[at] === message));
		const one = output<Turn>("one-turn");
		expect(extendsPrevious(one.requests.map((r) => r.raw))).toEqual([true]);
		const { turns } = output<{ turns: Turn[] }>("resume");
		const calls = turns.flatMap((t) => t.requests.map((r) => r.raw));
		expect(calls.length).toBeGreaterThanOrEqual(6);
		expect(extendsPrevious(calls).every(Boolean)).toBe(true);
	});

	it("goes on by itself once the service is back, before a turn's first step and after three tools, running none again", () => {
		const out = output<Record<"before" | "after", object> & { steps: string[] }>("long-retry");
		const common = { waits: { action: "retry", offline: true }, recovered: true, requests: 1, asked: 1, runs: 3 };
		expect(out.before).toEqual({ ...common, roles: ["user", "assistant"], notes: ["Continue answering"] });
		expect(out.after).toEqual({ ...common, roles: ["user", "assistant", "assistant", "assistant", "assistant"], notes: ["Every tool call above finished"] });
		expect(out.steps).toEqual(["step-0", "step-1", "step-2"]);
	});

	it("shows no word of the hidden topic line, records the known topics of an answer, and tells a changed level beside the next message once", () => {
		const out = output<{ first: string; steered: string; topics: string[]; view: HarnessConversation; markdown: string; pushed: string; stored: boolean; requests: { system: string; talk: string[] }[] }>("answer-topics");
		expect(out.requests[0].system).toContain(ANSWER_TOPICS_RULE);
		expect(out.stored).toBe(true);
		for (const shown of [JSON.stringify(out.view), out.markdown, out.pushed]) expect(shown).not.toMatch(/dev3-topics:|<!--/);
		expect(out.markdown).toMatch(/Done\.$/);
		// Backend twice and an unknown name: two topics, the main one first, at the level the answer was written for.
		expect(out.view.runTopics?.[out.first]).toEqual([{ id: out.topics[0], level: "working" }, { id: out.topics[1], level: "expert" }]);
		expect(Object.values(out.view.runTopics ?? {}).map((topics) => topics[0].level)).toEqual(["working", "expert", "expert", "expert"]);
		const notes = out.requests.map(({ talk }) => talk.filter((text) => text.startsWith("[dev3] Under one of your answers")));
		expect(notes.map((each) => each.length)).toEqual([0, 1, 1, 1, 2]);
		const second = out.requests[1].talk;
		expect(second.slice(-2)).toEqual(["again", expect.stringContaining("- Backend: now expert (that answer was written for working).")]);
		// The steer and its note land together, in one more request.
		expect(out.steered).toBe("steered");
		expect(out.requests).toHaveLength(5);
		expect(out.requests[4].talk.slice(-2)).toEqual([expect.stringContaining("- Backend: the change is undone, the level is working again."), "steer: and this"]);
		expect(out.view.messages.flatMap((message) => (message.role === "user" ? [message.text] : []))).toEqual(["explain", "again", "once more", "work on it", "steer: and this"]);
	});

	describe("handing the digging to a subagent", () => {
		type Turn = { outcome: string; left: number; lines: string[]; raw: string[][]; system: string; schema: string };
		const out = () => output<{ turns: Record<string, Turn[]>; compaction: string[]; shown: string }>("delegation-hint");
		/** Per call of a turn: whether its own line carries the hint. */
		const hinted = (chat: string, turn = 0) => out().turns[chat][turn].lines.map((line) => /searches and reads put ~\d\d\.\dk tokens here this turn: .*hand the rest to a subagent/.test(line));
		const START = "this chat is large and all of it is sent again with every call: searches, log digging and audits go to a subagent before you start";
		const opened = (chat: string, turn = 0) => out().turns[chat][turn].lines.map((line) => line.includes(START));

		it("hints once a turn, on the first call past the threshold, and again in the next turn", () => {
			expect(hinted("digs")).toEqual([false, false, false, true, false]);
			expect(hinted("digs", 1)).toEqual([false, false, false, true]);
		});

		it("does not hint below the threshold, over output that is no search, once a subagent was started, or in a subagent, which has no such tool", () => {
			for (const chat of ["below", "builds", "delegated", "child"]) expect([chat, ...new Set(hinted(chat))]).toEqual([chat, false]);
			expect(out().turns.child[0].schema).not.toContain('"name":"subagent"');
			expect(out().turns.digs[0].schema).toContain('"name":"subagent"');
		});

		it("starts each turn of a large chat with one phrase, on its first answered call, and hints there after half as much", () => {
			expect(opened("large")).toEqual([true]);
			expect(opened("large", 1)).toEqual([true, false, false, false]);
			expect(hinted("large", 1)).toEqual([false, false, true, false]);
			expect(opened("large", 2)).toEqual([false]);
			expect(opened("retried-large")).toEqual([true, true, false]);
			expect(opened("large-delegated")).toEqual([true, false, false, false, false]);
			expect(hinted("large-delegated")).toEqual([false, false, false, false, false]);
		});

		it("has no such phrase in a small chat, a large subagent or a compaction", () => {
			for (const chat of ["digs", "below", "retried", "large-child"]) expect([chat, ...new Set(opened(chat))]).toEqual([chat, false]);
			expect(hinted("large-child")).toEqual([false, false, false]);
			expect(out().compaction.length).toBeGreaterThan(0);
			for (const sent of out().compaction) expect(sent).not.toContain("this chat is large");
		});

		it("says it again to a retried call, whose failed line is gone", () => {
			expect(hinted("retried")).toEqual([false, false, false, true, true, false]);
		});

		it("sends every past line again byte for byte, asks for no extra call and shows the user nothing", () => {
			for (const [chat, turns] of Object.entries(out().turns)) {
				for (const turn of turns) expect([chat, turn.outcome, turn.left]).toEqual([chat, "settled", 0]);
				const calls = turns.flatMap((turn) => turn.raw);
				calls.slice(1).forEach((raw, index) => {
					const before = chat.startsWith("retried") ? calls[index].slice(0, -1) : calls[index];
					expect(raw.slice(0, before.length)).toEqual(before);
				});
			}
			expect(out().shown).not.toContain("hand the rest to a subagent");
		});

		it("tells the agent when to delegate and that a scout has no shell, and a subagent neither", () => {
			const [{ system, schema }] = out().turns.digs;
			expect(system).toContain("When you need only the conclusion and the output on the way to it will probably pass about 10k tokens, give the work to a subagent before your first search: an audit or inventory of many files, digging in logs or transcripts, tracing something across a codebase, reading several long reports, checking many PRs or tasks.");
			expect(system).toContain("Do it yourself when one command answers it, or when you will edit those files.");
			expect(system).toContain("it sees none of this conversation");
			expect(schema).toContain("A scout has no shell: it only reads and searches files.");
			expect(out().turns.child[0].system).not.toContain("give the work to a subagent");
		});
	});

	it("loads TypeScript extensions importing Type (typebox and pi-ai's compat re-export) from a dir with no node_modules", () => {
		const turn = output<Turn>("extension-tool");
		expect(turn.result.extensionErrors).toEqual([]);
		expect(turn.result.activeTools).toEqual(expect.arrayContaining(["contract_echo", "legacy_echo"]));
		expect(turn.toolResults).toEqual(["contract_echo: contract-echo:hi"]);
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

	it("runs an extension's sync spawns with the account env", () => {
		const out = output<{ turn: Turn; spawned: unknown; hostAccountOnly: string | null }>("account-env-spawn");
		expect(out.turn.result.outcome).toBe("settled");
		expect(out.spawned).toEqual({ execSync: "from-account", spawnSync: "from-account" });
		expect(out.hostAccountOnly).toBeNull();
	});

	it("refuses an API key the account's models.json resolves by a helper command (review 2591 W1)", () => {
		const out = output<{ helper: { outcome: string; error: string | null; requests: number } }>("account-env-spawn");
		expect(out.helper).toEqual({ outcome: "refused", error: expect.stringMatching(/models\.json runs a shell command to resolve "providers\.fake\.apiKey"/), requests: 0 });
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
describe("Claude Code's files in a turn, as Claude Code reads them", () => {
	type ClaudeTurn = { outcome: string; system: string; claudeMd: string[] };
	const out = () => output<Record<"own" | "foreign" | "pinned" | "hostPinned" | "foreignPinned" | "foreignRelativePin" | "claudeOnly", ClaudeTurn>>("claude-files");
	const count = (text: string, needle: string) => text.split(needle).length - 1;

	it("carries ~/.claude/CLAUDE.md and every rule once, in the user's block before the project's files", () => {
		const { system, outcome } = out().own;
		expect(outcome).toBe("settled");
		for (const marker of ["CONTRACT-CLAUDE-USER-MD", "CONTRACT-CLAUDE-USER-RULE", "CONTRACT-CLAUDE-SCOPED-RULE"]) expect(count(system, marker)).toBe(1);
		expect(system).toMatch(/<user_global_instructions path="[^"]*nested\/ts\.md" applies_to="src\/\*\*\/\*\.ts">/);
		expect(system.indexOf("CONTRACT-CLAUDE-USER-RULE")).toBeLessThan(system.indexOf("CONTRACT-PROJECT-AGENTS-MD"));
	});

	it("adds the checkout's CLAUDE.md, CLAUDE.local.md and .claude/rules beside pi's AGENTS.md, never a host file", () => {
		const { system } = out().own;
		for (const marker of ["CONTRACT-PROJECT-AGENTS-MD", "CONTRACT-PROJECT-CLAUDE-MD", "CONTRACT-PROJECT-DOT-CLAUDE-MD", "CONTRACT-PROJECT-CLAUDE-LOCAL", "CONTRACT-PROJECT-RULE"]) expect(count(system, marker)).toBe(1);
		expect(system).not.toContain("CONTRACT-HOST-SECRET");
	});

	it("loads and lists a project's CLAUDE.md once, with an AGENTS.md beside it or without", () => {
		for (const { system, claudeMd } of [out().own, out().claudeOnly]) {
			expect(count(system, "CONTRACT-PROJECT-CLAUDE-MD")).toBe(1);
			expect(claudeMd).toEqual(["loaded"]);
		}
	});

	it("offers ~/.claude/skills beside the checkout's .claude/skills", () => {
		const { system } = out().own;
		expect(system).toContain("claude-user-skill");
		expect(system).toContain("claude-project-skill");
	});

	it.each(["pinned", "hostPinned"] as const)("reads a pinned CLAUDE_CONFIG_DIR's CLAUDE.md, rules and skills instead of ~/.claude's, never both (%s)", (which) => {
		const { system, outcome } = out()[which];
		expect(outcome).toBe("settled");
		for (const marker of ["CONTRACT-CLAUDE-PINNED-MD", "CONTRACT-CLAUDE-PINNED-RULE", "claude-pinned-skill"]) expect(count(system, marker)).toBeGreaterThan(0);
		for (const marker of ["CONTRACT-CLAUDE-USER-MD", "CONTRACT-CLAUDE-USER-RULE", "CONTRACT-CLAUDE-SCOPED-RULE", "claude-user-skill"]) expect(system).not.toContain(marker);
		expect(system).toContain("CONTRACT-PROJECT-CLAUDE-MD");
	});

	it("keeps the user's files on someone else's branch and drops every file and skill of the checkout", () => {
		const { system, outcome } = out().foreign;
		expect(outcome).toBe("settled");
		expect(system).toContain("CONTRACT-CLAUDE-USER-RULE");
		expect(system).toContain("claude-user-skill");
		for (const marker of ["CONTRACT-PROJECT-AGENTS-MD", "CONTRACT-PROJECT-CLAUDE-MD", "CONTRACT-PROJECT-CLAUDE-LOCAL", "CONTRACT-PROJECT-RULE", "claude-project-skill"]) {
			expect(system).not.toContain(marker);
		}
	});

	it("never takes someone else's branch for the user's pinned folder, and still reads one outside the checkout", () => {
		const { foreignPinned, foreignRelativePin } = out();
		for (const { outcome, system } of [foreignPinned, foreignRelativePin]) {
			expect(outcome).toBe("settled");
			for (const marker of ["CONTRACT-PROJECT-DOT-CLAUDE-MD", "CONTRACT-PROJECT-RULE", "CONTRACT-HOST-SECRET", "claude-project-skill"]) expect(system).not.toContain(marker);
		}
		for (const marker of ["CONTRACT-CLAUDE-PINNED-MD", "CONTRACT-CLAUDE-PINNED-RULE", "claude-pinned-skill"]) expect(foreignPinned.system).toContain(marker);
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

	it("loads the documented example, examples/agent-extension, and gives the agent its tool", () => {
		const out = output<Out>("trusted-tier");
		expect(out.example).toMatchObject({ outcome: "settled", extensionErrors: [] });
		expect(out.example.tools).toContain("count_todos");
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

describe("subagents across an app update (issue 2918)", () => {
	interface Phase {
		outcome: string;
		next: string | null;
		results: { id: string; outcome?: string; error: string | null; file: string | null; told: number }[];
		started: string[];
		runs: number;
		digests: Record<string, string>;
		childRequests: number;
		liveSessions: number;
	}
	interface Out {
		"same-build": Phase;
		work: Phase;
		"first-update": Phase;
		"second-update": Phase;
		taken: { first: string; duplicate: { outcome: string; error: string; requests: number }; untouched: boolean; files: number };
		storage: { outcome: string; error: string; requests: number };
	}
	const out = () => output<Out>("subagent-restart");

	it("starts every child of a reply that two updates interrupt, and brings each result exactly once, as an unbroken reply does", () => {
		// 14 children, an update, 4 + 4 + 1 + 1, another update, 4 + 4, then 4 for the next message.
		const updated = [out().work, out()["first-update"], out()["second-update"]];
		expect([...updated, out()["same-build"]].map((phase) => phase.results.length)).toEqual([14, 24, 36, 36]);
		// One launched after the update was asked for, and not begun yet, runs in the next dev3: once in all.
		expect(updated.map((phase) => phase.childRequests).reduce((sum, requests) => sum + requests)).toBe(36);
		expect(out()["same-build"].childRequests).toBe(36);
		for (const phase of [out()["second-update"], out()["same-build"]]) {
			expect(phase).toMatchObject({ outcome: "settled", next: "settled" });
			expect(phase.results.filter((result) => result.outcome !== "settled" || result.told !== 1)).toEqual([]);
		}
	});

	it("gives each child an id and a session file of its own, and leaves the earlier ones as they were", () => {
		const last = out()["second-update"];
		expect(new Set(last.results.map((result) => result.id)).size).toBe(36);
		expect(new Set(last.results.map((result) => result.file)).size).toBe(36);
		expect(Object.keys(last.digests)).toHaveLength(36);
		expect(last.digests).toMatchObject(out().work.digests);
		expect(last.digests).toMatchObject(out()["first-update"].digests);
	});

	it("keeps no child session alive in the worker", () => {
		// The conservative GC may still hold one, as in the memory scenario.
		expect(out()["second-update"].liveSessions).toBeLessThanOrEqual(2);
		expect(out()["same-build"].liveSessions).toBeLessThanOrEqual(2);
	});

	it("still refuses a session id that is taken, before any model request and without touching the stored session", () => {
		expect(out().taken).toEqual({
			first: "settled",
			duplicate: { outcome: "error", error: "subagent session taken-sub-1 already exists; it was left as it is and nothing ran", requests: 0 },
			untouched: true,
			files: 1,
		});
	});

	it("names a storage failure as one, without the user's paths", () => {
		expect(out().storage).toEqual({ outcome: "error", error: "could not create the subagent's session file: ENOTDIR (mkdir)", requests: 0 });
	});
});

describe("subagents by role, each on the account the user chose (H13b)", () => {
	type Ran = Record<string, string>;
	interface Out {
		team: {
			sheet: { role: string; jobs: string[] }[]; waiting: { states: string[]; card: object; requests: number };
			afterCancel: { ended: string[]; waiting: string[]; sheets: number }; told: string; problems: object[]; queued: string[]; ranOn: Ran; scouts: number; leaks: number; parentOn: string[]; routes: string[]; toldAccount: boolean;
		};
		directions: { own: Ran; other: Ran; from: string[] };
		unavailable: { gone: Record<string, { outcome: string; problem: object | null }>; goneOn: Ran; spent: Record<string, string>; spentOn: string[]; wasRefused: string[]; spentFailure: string[] };
		vision: { on: Ran; seen: boolean; hidden: boolean; leaks: boolean; tools: Record<string, string[]>; wrote: string[]; ended: Record<string, string> };
		asks: { first: string; second: string; decided: boolean; ran: string; notRun: string[]; on: Ran };
		restart: { clicks: boolean[]; sheet: object[]; work: string; on: Ran; routes: string[]; defaults: (string | null)[]; stale: boolean; second: boolean; started: number; restarted: number; rows: string[] };
		called: { on: Ran; routes: Ran; answers: string[]; unchanged: boolean };
		carried: { sheet: object[]; before: number; on: Ran; olderBuildReads: Ran };
		spare: { asked: object; on: Ran; chosen: string };
		hold: { ended: number; requests: number };
		back: { on: Ran; routes: string[] };
		steered: { outcome: string; ms: number; between: { states: string[]; ended: number; setup: string[] }; first: string[]; last: string[]; on: Ran; childRequests: number; ended: string[]; outcomes: string[] };
	}
	const out = () => output<Out>("subagent-roles");

	it("leaves a subagent on another account, and one waiting for its role, alone when the user's Escape sends a steer", () => {
		const { steered } = out();
		expect(steered.outcome).toBe("interrupting");
		expect(steered.ms).toBeLessThan(2_200);
		expect(steered.between).toEqual({ states: expect.arrayContaining(["job dig:running", "job fix:setup"]), ended: 0, setup: ["worker"] });
		expect(steered.first).toEqual(["STEER now"]);
		// Each result reaches the parent once, on the account its own route was fixed to.
		expect([...steered.last].sort()).toEqual(["STEER now", "dig:settled", "fix:settled"]);
		expect(steered.on).toEqual({ dig: "blue blue-hand medium Bearer key-of-blue", fix: "blue blue-hand high Bearer key-of-blue" });
		expect(steered.childRequests).toBe(2);
		expect(steered.ended).toEqual(["job dig:settled:blue", "job fix:settled:blue"]);
		expect(new Set(steered.outcomes)).toEqual(new Set(["settled"]));
	});

	it("asks once for each missing role, however many jobs wait on it, and calls no provider meanwhile", () => {
		const { sheet, waiting } = out().team;
		expect(sheet).toEqual([{ role: "worker", jobs: ["job w1", "job w2", "job w3"] }, { role: "scout", jobs: ["job s1", "job s2"] }]);
		expect(waiting.states).toHaveLength(5);
		expect(waiting.states.every((state) => state.endsWith(":setup"))).toBe(true);
		expect(waiting).toMatchObject({ requests: 0, card: { kind: "ended", waits: true } });
	});

	it("cancels one role's jobs only, tells the parent, and does not ask again when it starts another", () => {
		const { afterCancel, told, scouts, ranOn } = out().team;
		expect(afterCancel).toEqual({ ended: ["job s1:aborted", "job s2:aborted", "job s3:aborted"], waiting: ["worker"], sheets: 0 });
		expect(told).toContain("The user cancelled the scout setup");
		expect(scouts).toBe(0);
		expect(Object.keys(ranOn).sort()).toEqual(["w1", "w2", "w3", "w4"]);
	});

	it("runs each job on the chosen account's own provider and key, with its effort, while the parent stays where it was", () => {
		const { ranOn, parentOn, leaks, problems } = out().team;
		for (const name of ["w1", "w2"]) expect(ranOn[name]).toBe("blue blue-hand high Bearer key-of-blue");
		expect(parentOn).toEqual(["red red-lead"]);
		expect(problems).toEqual([{}, {}]);
		expect(leaks).toBe(0);
	});

	it("keeps a queued job on the choice it was started with, and gives new work the changed one, on its model's own effort", () => {
		const { queued, ranOn, routes } = out().team;
		expect(queued).toEqual(["job w1:running", "job w2:running", "job w3:queued"]);
		expect(ranOn.w3).toBe("blue blue-hand high Bearer key-of-blue");
		expect(ranOn.w4).toBe("red red-hand medium Bearer key-of-red");
		expect(routes).toEqual(["blue high shared", "blue high shared", "blue high shared", "red null shared"]);
	});

	it("never tells an agent the name of an account", () => {
		expect(out().team.toldAccount).toBe(false);
	});

	it("works in the other direction too, by a chat's own choice, without touching another chat", () => {
		expect(out().directions).toEqual({ own: { w: "red red-hand medium Bearer key-of-red" }, other: { w: "blue blue-hand medium Bearer key-of-blue" }, from: ["chat", "shared"] });
	});

	it("ends only the job whose account signed out while it waited, frees its slot, and moves nothing to the other account", () => {
		const { gone, goneOn } = out().unavailable;
		expect(gone).toEqual({
			"job first": { outcome: "settled", problem: null }, "job third": { outcome: "settled", problem: null },
			"job second": { outcome: "error", problem: { code: "signed-out", account: "me@example.com", accountId: "blue", provider: "fake-blue" } },
		});
		expect(goneOn).not.toHaveProperty("second");
	});

	it("reports a spent quota as that job's own failure, with no try on another account", () => {
		expect(out().unavailable).toMatchObject({ spent: { "job broke": "error", "job fine": "settled" }, spentOn: ["blue"], wasRefused: ["blue"], spentFailure: ["job broke: usage-limit 402 before-reply"] });
	});

	it("gives vision on another account the image its parent named, and nothing else of the chat", () => {
		const { on, seen, hidden, leaks, ended } = out().vision;
		expect(on.look).toMatch(/^blue /);
		expect({ seen, hidden, leaks }).toEqual({ seen: true, hidden: false, leaks: false });
		expect(ended["job alien"]).toBe("error: img-000000000000 is not in this chat");
	});

	it("lets scout and vision read, and write nothing even when they try", () => {
		const { tools, wrote } = out().vision;
		expect(tools).toEqual({ look: ["find", "grep", "ls", "read"], dig: ["find", "grep", "ls", "read"] });
		expect(wrote).toEqual([]);
	});

	it("shows one question at a time across accounts, and a hidden one does not run out of time", () => {
		expect(out().asks).toMatchObject({ first: "job one", second: "job two", decided: true, ran: "two\n", notRun: ["job one:1", "job two:0"], on: { one: expect.stringMatching(/^blue /), two: expect.stringMatching(/^red /) } });
	});

	it("restarts through the parent, once for two clicks, and does only what is left on a one-time replacement", () => {
		const { clicks, sheet, work, on, routes, defaults, stale } = out().restart;
		expect([...clicks].sort()).toEqual([false, true]);
		expect(sheet).toEqual([{ role: "worker", replaces: true, jobs: ["job rest"] }]);
		expect(work).toBe("part-one\npart-two\n");
		expect(on.rest).toMatch(/^red /);
		expect(routes).toEqual(["job half blue shared", "job rest red attempt"]);
		expect(defaults).toEqual(["blue", null]);
		expect(stale).toBe(false);
	});

	it("runs one call on the model and effort it names, also when it is restarted, and changes no role", () => {
		const { on, routes, unchanged } = out().called;
		const named = "red red-hand high Bearer key-of-red";
		expect(on).toEqual({ named, rest: named, plain: "blue blue-hand medium Bearer key-of-blue" });
		expect(routes).toEqual({ "job named": "call model effort", "job rest": "call model effort", "job plain": "shared -" });
		expect(unchanged).toBe(true);
	});

	it("starts nothing for a name or an effort nobody has, and tells the agent what there is", () => {
		const { answers } = out().called;
		expect(answers[0]).toContain("It runs on red hand, as asked.");
		expect(answers[1]).not.toContain("as asked");
		expect(answers[2]).toMatch(/no model "red-foot".*red hand \(fake-red\/red-hand\)/);
		expect(answers[3]).toContain('has no effort "xhigh". It has: low, medium, high.');
	});

	it("keeps a named model over dev3's own restart, for a subagent that had not begun", () => {
		expect(out().hold).toEqual({ ended: 0, requests: 0 });
		expect(out().back).toEqual({ on: { later: "red red-hand high Bearer key-of-red" }, routes: ["settled call model effort"] });
	});

	it("asks once where an older dev3 saved two accounts of one provider, and leaves it a file it can run on", () => {
		expect(out().carried).toEqual({
			sheet: [{ key: "account:fake-blue", why: "choose", suggested: "green", options: ["blue", "green"] }], before: 0,
			on: { w: "green blue-hand medium Bearer key-of-green", s: "green blue-hand medium Bearer key-of-green" }, olderBuildReads: { worker: "green api", scout: "green api" },
		});
	});

	it("holds only the subagent whose account ran out, and one answer moves it to another account of the provider", () => {
		expect(out().spare).toEqual({
			asked: { why: "limit", ended: ["job first", "job third"], requests: 0 }, chosen: "green",
			on: { first: "blue blue-hand medium Bearer key-of-blue", second: "green blue-hand medium Bearer key-of-green", third: "red red-hand medium Bearer key-of-red" },
		});
	});

	it("starts nothing when the parent finds the work already done, and shows both requests in the chat", () => {
		expect(out().restart).toMatchObject({ second: true, started: 2, restarted: 2, rows: ["job half", "job rest"] });
	});
});

describe("another agent's messages and the agent's own reminders steer a running turn", () => {
	// The scenario sends 0, 2, 4, 6 and 7 as reminders the agent set, the others as peers.
	const sender = (n: number) => ([0, 2, 4, 6, 7].includes(n) ? "Own reminder" : `<seq:90${n}>`);
	interface Trace {
		runs: number;
		requestsPerRun: number[];
		firstSeenInRun: Record<string, number>;
		inLastRequest: Record<string, number>;
		lastTexts: string[];
	}
	interface Burst extends Trace {
		pending: { kind: string; steering: boolean; from: string | null }[];
		steerRecords: number;
		undelivered: number;
		queueAfter: number;
		delivered: string[];
		stored: { text: string; steered: boolean; parts: string[] }[];
	}
	interface AgentSteerOut {
		approval: { whileParked: { waitsFor: string | null; items: [string, boolean][]; approval: boolean; told: number; runs: number }; denied: boolean; stored: number };
		shared: Trace & { exitCode: number; stderr: string; steers: string[]; queueAfter: number };
		together: Burst;
		oneByOne: Burst;
		ask: Trace & { undelivered: number; questions: string[]; waitsFor: string | null; items: number };
		beside: Trace & { items: { kind: string; steering: boolean }[]; questions: string[]; waitsFor: string | null };
		answer: Trace & { answered: boolean; open: number; queue: number; steers: number; stored: { text: string; steered: boolean; parts: string[] }[] };
		stop: { held: Trace & { held: boolean; items: string[] }; after: Trace; stored: { text: string; parts: string[] }[] };
	}
	const out = () => output<AgentSteerOut>("agent-steer");
	const ALL_IN_RUN_ONE = { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 };
	const ONCE_EACH = { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 };

	it.each(["together", "oneByOne"] as const)("lands a burst of five beside a queued Tab at the run's next step, never after it (%s)", (mode) => {
		const burst = out()[mode];
		expect(burst.pending).toEqual([
			{ kind: "you", steering: false, from: null },
			...[1, 2, 3, 4, 5].map((n) => ({ kind: "agent", steering: true, from: sender(n) })),
		]);
		// The run's second request, after its bash call, carries all five; the Tab alone is the turn after it.
		expect(burst.requestsPerRun).toEqual([2, 1]);
		expect(burst.firstSeenInRun).toEqual(ALL_IN_RUN_ONE);
		expect(burst.lastTexts[2]).toBe("after: tab one");
		expect(burst.inLastRequest).toEqual(ONCE_EACH);
		expect(burst.steerRecords).toBe(5);
		expect(burst.undelivered).toBe(0);
		expect(burst.queueAfter).toBe(0);
		expect(burst.delivered).toEqual(Array(5).fill("agent-message"));
	});

	it("stores each in order with its sender, steered, the long file-backed one included", () => {
		const stored = out().together.stored;
		expect(stored.map((message) => message.parts)).toEqual([[], ...[1, 2, 3, 4, 5].map((n) => [`agent:${sender(n)}`]), ["text"]]);
		expect(stored.map((message) => message.steered)).toEqual([false, true, true, true, true, true, false]);
	});

	it("steers one into the very turn that asked the user, and the question stays open", () => {
		const { ask } = out();
		expect(ask.undelivered).toBe(0);
		expect(ask.firstSeenInRun).toEqual({ 6: 1 });
		expect(ask).toMatchObject({ questions: ["Which database should I set up?"], waitsFor: null, items: 0 });
	});

	it("steers a burst into the user's turn beside the question, keeps the question, and the card's answer finds each once", () => {
		const { beside, answer } = out();
		// Run 2 is the user's message beside the question: the peers' messages steer it.
		expect(beside.items).toEqual([
			{ kind: "agent", steering: true },
			{ kind: "agent", steering: true },
		]);
		expect(beside.firstSeenInRun).toEqual({ 6: 1, 8: 2, 9: 2 });
		expect(beside).toMatchObject({ questions: ["Which database should I set up?"], waitsFor: null });
		// The card's answer is run 3: nothing waits for it, and the model saw each peer exactly once.
		expect(answer.answered).toBe(true);
		expect(answer.open).toBe(0);
		expect(answer.queue).toBe(0);
		expect(answer.runs).toBe(3);
		expect(answer.inLastRequest).toEqual({ 6: 1, 8: 1, 9: 1 });
		expect(answer.steers).toBe(3);
		expect(answer.stored.map((message) => [message.text.slice(0, 12), message.parts])).toEqual([
			["ask me somet", []],
			[expect.any(String), [`agent:${sender(6)}`]],
			["unrelated: l", []],
			...[8, 9].map((n) => [expect.any(String), [`agent:${sender(n)}`]]),
			["[dev3] The u", ["question"]],
		]);
	});

	it("hands one pi never took back to the queue on Stop, and Send now delivers it exactly once", () => {
		const { stop } = out();
		expect(stop.held.held).toBe(true);
		expect(stop.held.items).toEqual(["agent"]);
		expect(stop.held.firstSeenInRun).toEqual({ 7: 0 });
		expect(stop.after.firstSeenInRun).toEqual({ 7: 2 });
		expect(stop.after.inLastRequest).toEqual({ 7: 1 });
		expect(stop.stored.map((message) => message.parts)).toEqual([[], [`agent:${sender(7)}`]]);
	});

	it("keeps a reminder behind a parked approval: the model never sees it first, and it decides nothing", () => {
		const { approval } = out();
		expect(approval.whileParked).toEqual({ waitsFor: "approval", items: [["agent", false]], approval: true, told: 0, runs: 1 });
		expect(approval.denied).toBe(true);
		expect(approval.stored).toBe(1);
	});

	it("steers what another dev3 process delivered into this one's run, a repeated delivery once", () => {
		const { shared } = out();
		expect(shared.stderr).toBe("");
		expect(shared.exitCode).toBe(0);
		expect(shared.steers).toEqual(["scheduled-2", "scheduled-1"]);
		expect(shared.firstSeenInRun).toEqual({ 1: 1, 2: 1 });
		expect(shared.inLastRequest).toEqual({ 1: 1, 2: 1 });
		expect(shared.runs).toBe(1);
		expect(shared.queueAfter).toBe(0);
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

	it("trips on its negative control: an extension that keeps every session", () => {
		const { samples } = output<{ samples: ({ turn: number } & HarnessWorkerStats)[] }>("memory-leak");
		const [first, last] = [samples[0], samples[samples.length - 1]];
		expect(last.liveSessions).toBeGreaterThanOrEqual(25);
		expect((last.liveObjects - first.liveObjects) / first.liveObjects).toBeGreaterThan(LEAK_GROWTH);
	});
});

describe("the user's Escape with a steer pending", () => {
	interface Escape { outcome: string; requestMs: number; shown: string[] }
	interface Summary { runs: number; outcomes: string[]; delivered: string[]; requests: number }
	interface Out {
		streaming: Summary & { before: string[]; escape: Escape; repeated: string; users: string[][]; images: number[]; after: string[]; story: string[] };
		batch: Summary & { escape: Escape; alive: boolean[]; results: string[]; last: { role: string; text: string }; story: string[] };
		tray: Summary & { steered: number[]; escape: Escape; lateFlush: string[]; oldRun: string; nextRuns: boolean; users: string[]; left: string[] };
		stale: Summary & { twice: string[]; late: string; otherRun: string; queueOnly: string; stillRunning: boolean };
		approval: Summary & { escape: string; undecided: { open: boolean; ran: boolean; requests: number; delivered: number }; decided: boolean; ran: string; users: string[] };
		question: Summary & { escape: string; stillOpen: number };
		backoff: Summary & { escape: Escape };
		deaf: Summary & { escape: Escape; overlap: boolean };
		stop: { outcome: string; whileHeld: Summary & { held: boolean; items: string[] }; users: string[]; after: Summary };
		races: { outcome: string; delivered: number; answered: boolean; outcomes: string[] }[];
		children: Record<"beside" | "asking", { outcome: string; childStillAsks: boolean; survived: boolean; results: number; steers: number; runs: number; outcomes: string[]; ended: string[] }>;
		early: Summary & { outcome: string; last: string[] };
		crash: Summary & { outcome: string; items: string[] };
	}
	const out = () => output<Out>("steer-interrupt");

	it("cuts in for a queued message steered from the tray, once, and leaves the turn that follows alone", () => {
		const { tray } = out();
		expect(tray).toMatchObject({ steered: [0], lateFlush: [], oldRun: "not-running", nextRuns: true, left: [], runs: 2, requests: 4, outcomes: ["settled", "settled"], delivered: ["TAB one"] });
		expect(tray.escape.outcome).toBe("interrupting");
		expect(tray.escape.requestMs).toBeLessThan(2_200);
		expect(tray.users).toEqual(["work", "TAB one", "TAB two"]);
	});

	it("cuts a streaming reply short and answers every steer of the user's in the same run, in order, once", () => {
		const { streaming } = out();
		expect(streaming.before).toEqual(["you:TAB words", "agent:PEER words~", "steer:STEER one", "steer:STEER two"]);
		expect(streaming.escape).toMatchObject({ outcome: "interrupting", shown: ["you:TAB words", "agent:PEER words~", "steer:STEER one!", "steer:STEER two!"] });
		expect(streaming.repeated).toBe("taken");
		const [first, second, third, fourth] = streaming.users;
		expect(first).toEqual(["first"]);
		expect(second).toEqual(["first", "STEER one", expect.stringMatching(/^STEER two\n\nPasted text[\s\S]*pasted text/)]);
		// The peer's message takes the next natural step, the Tab row the next run: neither was let in early.
		expect(third).toEqual([...second, "PEER words"]);
		expect(fourth).toEqual([...third, "TAB words"]);
		expect(streaming).toMatchObject({ requests: 4, runs: 2, outcomes: ["settled", "settled"], images: [0, 1, 0], after: [] });
		expect(streaming.story.slice(0, 5)).toEqual(["user:first", "agent:half a reply!", "user:STEER one~", "user:STEER two~", "agent:tool"]);
	});

	it("kills a long command with its children, keeps finished results, and gives every call one", () => {
		const { batch } = out();
		expect(batch.escape.outcome).toBe("interrupting");
		expect(batch.alive).toEqual([false, false]);
		expect(batch.results).toEqual(["quick\n", expect.stringContaining("Command aborted"), expect.stringContaining("Command aborted")]);
		expect(batch.last).toEqual({ role: "user", text: "STEER bash" });
		expect(batch).toMatchObject({ requests: 2, runs: 1, outcomes: ["settled"], delivered: ["STEER bash"] });
	});

	it("never stops the answer: a repeated, late, foreign or queue-only Escape does nothing", () => {
		const { stale } = out();
		expect(stale.twice[0]).toBe("interrupting");
		expect(["interrupting", "taken"]).toContain(stale.twice[1]);
		expect(stale).toMatchObject({ late: "taken", otherRun: "not-running", queueOnly: "taken", stillRunning: true, runs: 2, outcomes: ["settled", "settled"], delivered: ["STEER stale"] });
	});

	it("leaves an approval and a blocking question to the user, and is neither", () => {
		const { approval, question } = out();
		expect(approval).toMatchObject({ escape: "waits-for-user", undecided: { open: true, ran: false, requests: 1, delivered: 0 }, decided: true, ran: "ran\n", users: ["work", "STEER gated"], runs: 1, outcomes: ["settled"] });
		expect(question).toMatchObject({ escape: "waits-for-user", stillOpen: 1, requests: 2, runs: 1, outcomes: ["settled"], delivered: ["STEER asking"] });
	});

	it("cuts a retry's backoff short, and waits for a tool that takes no notice", () => {
		const { backoff, deaf } = out();
		expect(backoff).toMatchObject({ escape: { outcome: "interrupting" }, requests: 2, runs: 1, outcomes: ["settled"], delivered: ["STEER backoff"] });
		expect(deaf).toMatchObject({ escape: { outcome: "interrupting" }, overlap: false, requests: 2, runs: 1, outcomes: ["settled"], delivered: ["STEER deaf"] });
	});

	it("yields to the Stop button, which hands the steer back to the held queue", () => {
		const { stop } = out();
		expect(stop.outcome).toBe("interrupting");
		expect(stop.whileHeld).toMatchObject({ held: true, items: ["you:STEER stopped"], requests: 1, outcomes: ["aborted"], delivered: [] });
		expect(stop.users).toEqual(["work", "STEER stopped"]);
		expect(stop.after.outcomes).toEqual(["aborted", "settled"]);
	});

	it("delivers once and gets an answer whatever step boundary it races", () => {
		const { races } = out();
		expect(races).toHaveLength(36);
		for (const race of races) expect(race).toMatchObject({ delivered: 1, answered: true });
		expect(races.flatMap((race) => race.outcomes).filter((outcome) => outcome !== "settled")).toEqual([]);
	});

	it("leaves subagents at work, one that asks the user included", () => {
		const { beside, asking } = out().children;
		for (const child of [beside, asking]) expect(child).toMatchObject({ outcome: "interrupting", survived: true, results: 1, steers: 1, runs: 2, outcomes: ["settled", "settled"], ended: ["settled"] });
		expect(asking.childStillAsks).toBe(true);
	});

	it("goes with the first request of a run still starting, and back to the queue once when the worker dies", () => {
		const { early, crash } = out();
		expect(early).toMatchObject({ last: ["work", "STEER early"], runs: 1, outcomes: ["settled"], delivered: ["STEER early"] });
		expect(crash).toMatchObject({ outcome: "interrupting", items: ["you:STEER crashed"], requests: 1, outcomes: ["interrupted"], delivered: [] });
	});
});



describe("a sign-in the provider rejects, on real sockets", () => {
	it("falls back from the refused WebSocket, renews once and is back on the WebSocket", () => {
		const { early } = output<{ early: { first: { outcome: string }; calls: string[]; after: string[] } }>("provider-auth-wire");
		expect(early.first.outcome).toBe("settled");
		expect(early.calls).toEqual(["websocket 401 stale", "sse 401 stale", "token 200 refresh-1", "websocket 200 fresh"]);
		expect(early.after).toEqual(["websocket 200 fresh"]);
	});
});

describe("subagents beside their parent, on a dev3 that dies and in the worker's memory", () => {
	interface Out {
		crash: { stored: string[] };
		afterCrash: { recovered: boolean; stored: string[]; childCalls: number; active: number };
		liveSessions: number;
	}
	const out = () => output<Out>("async-subagents");

	it("reports a child its dev3 died with as interrupted, once, and never runs it again", () => {
		expect(out().crash.stored).toEqual(["quick:settled"]);
		expect(out().afterCrash).toEqual({ recovered: false, stored: ["quick:settled", "slow:interrupted"], childCalls: 0, active: 0 });
	});

	it("keeps no child session alive in the worker", () => {
		// The conservative GC may still hold one, as in the memory scenario.
		expect(out().liveSessions).toBeLessThanOrEqual(2);
	});
});
