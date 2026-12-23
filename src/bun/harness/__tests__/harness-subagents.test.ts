import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmQueue, isGatedTool, SUBAGENT_EXTENSION } from "../approvals";
import { type HarnessEvent, type HarnessTurnRequest, type HarnessTurnResult, SUBAGENT_CONFIRM_WAIT, SUBAGENT_EVENT_TASK_CHARS } from "../protocol";
import {
	DEFAULT_SUBAGENT_LIMITS,
	MAX_LIVE_SUBAGENTS,
	MAX_TASK_CHARS,
	NO_USAGE,
	resolveSubagentModel,
	runSubagent,
	SUBAGENT_PREAMBLE,
	SUBAGENT_RESULT_LIMIT,
	SubagentPool,
	type SubagentDetails,
	type SubagentToolHost,
	subagentRequest,
	subagentSessionId,
	subagentThinkingLevelError,
	subagentToolResult,
	subagentWallMs,
} from "../subagents";
import type { HarnessTurnHandle } from "../turn";
import { USER_ABORT_REASON } from "../tool-abort";

const PARENT: HarnessTurnRequest = {
	runId: "run-1",
	taskId: "task-1",
	cwd: "/work/tree",
	sessionDir: "/data/harness/task-1",
	sessionId: "dev3-task-1",
	prompt: "the parent's own prompt",
	images: [{ data: "aGk=", mimeType: "image/png" }],
	model: { provider: "fake", id: "parent-model" },
	thinkingLevel: "high",
	dropReplayBefore: 1_700_000_000_000,
	foreignCode: true,
	projectTrusted: true,
	taskEnv: { DEV3_TASK_ID: "task-1" },
	extensionPaths: ["/dev3/ext.ts"],
	skillPaths: ["/dev3/harness-skills"],
	contextChoices: { hiddenSkills: ["secret-sauce"], serversOff: ["docs"], skills: { release: { id: "c1", text: "loaded" } }, tools: { mcp__docs__search: { id: "c2", loaded: false, server: "docs" } } },
	trustedExtensions: [{ id: "ext", name: "Ext", entry: "/x/agent.ts", hash: "h" } as never],
	appendSystemPrompt: [{ part: "protocol", text: "the dev3 task protocol" }],
	responseStyle: "rich",
	questionNote: { open: [{ id: "q-1", question: "Which?" }], dismissed: [] },
	defaultTools: ["+codemode"],
	contextLimits: { soft: 0.5, hard: 0.8 },
	newestLedgerPiVersion: "1.7.0",
	approvals: true,
	liveConfirmMs: 120_000,
	decision: { decision: "run", calls: [] },
	taskWatch: { digest: true },
	messageOffers: true,
};

/** A child turn the test settles by hand; a stop settles it as aborted, like a real turn. */
class FakeChild {
	readonly aborts: number[] = [];
	private settle!: (result: HarnessTurnResult) => void;
	readonly handle: HarnessTurnHandle;
	readonly toolAborts: string[] = [];

	constructor(
		readonly request: HarnessTurnRequest,
		readonly onEvent: (event: HarnessEvent) => void,
	) {
		const done = new Promise<HarnessTurnResult>((resolve) => {
			this.settle = resolve;
		});
		this.handle = {
			done,
			steer: () => false,
			nextStep: () => {},
			cancelSteer: () => "cancelled",
			abort: async (graceMs) => {
				this.aborts.push(graceMs);
				this.finish({ outcome: "aborted" });
				return "aborted";
			},
			answerConfirm: () => false,
			abortToolCall: (toolCallId) => {
				this.toolAborts.push(toolCallId);
				return "aborting";
			},
		};
	}

	finish(result: Partial<HarnessTurnResult>): void {
		this.settle({ runId: this.request.runId, outcome: "settled", extensionErrors: [], piVersion: "1.7.0", contextMessages: 0, lastText: "", activeTools: [], durationMs: 0, ...result });
	}
}

function hostWith(children: FakeChild[], overrides: Partial<SubagentToolHost> = {}): SubagentToolHost {
	return {
		parent: PARENT,
		pool: new SubagentPool(),
		parentSessionFile: () => "/data/harness/task-1/2026-12-18T00-00-00-000Z_dev3-task-1.jsonl",
		startChild: (request, onEvent) => {
			const child = new FakeChild(request, onEvent);
			children.push(child);
			return child.handle;
		},
		...overrides,
	};
}

describe("subagentRequest", () => {
	const request = subagentRequest(PARENT, "3", { task: "find the bug", role: "scout" }, { provider: "fake", id: "child-model" }, "/data/harness/task-1/2026-12-18T00-00-00-000Z_dev3-task-1.jsonl");

	it("keeps the parent's account, worktree, trust, extensions and approvals", () => {
		expect(request).toMatchObject({
			taskId: "task-1",
			cwd: "/work/tree",
			foreignCode: true,
			projectTrusted: true,
			extensionPaths: ["/dev3/ext.ts"],
			trustedExtensions: PARENT.trustedExtensions,
			defaultTools: ["+codemode"],
			approvals: true,
		});
	});

	it("starts clean: only the task, the helper preamble instead of the task protocol, no parked decision", () => {
		expect(request.prompt).toBe("find the bug");
		expect(request.appendSystemPrompt).toEqual([{ part: "subagent-preamble", text: SUBAGENT_PREAMBLE }]);
		expect(request.decision).toBeUndefined();
		expect(request.newestLedgerPiVersion).toBeUndefined();
	});

	it("runs in its own session under subagents/, pointing back at the parent's file", () => {
		expect(request.sessionDir).toBe("/data/harness/task-1/subagents");
		expect(request.sessionId).toBe(subagentSessionId("dev3-task-1", "run-1", "3"));
		expect(request.subagent).toEqual({ role: "scout", parentSession: "../2026-12-18T00-00-00-000Z_dev3-task-1.jsonl" });
		expect(request.runId).toBe("run-1:sub:3");
	});

	// Every field of a turn request, decided once: a new field fails to compile here until someone says what a child gets (review 2665 N7).
	const FIELDS: Record<keyof HarnessTurnRequest, "copied" | "own" | "excluded"> = {
		runId: "own",
		taskId: "copied",
		cwd: "copied",
		sessionDir: "own",
		sessionId: "own",
		prompt: "own",
		summarizeHandoff: "excluded",
		retries: "excluded",
		resumeEntryId: "excluded",
		continuation: "excluded",
		planned: "excluded",
		worktreeIdentity: "excluded",
		retrySince: "excluded",
		checkpoint: "excluded",
		// The user's images go with the parent's prompt; a child gets its task in words.
		images: "excluded",
		// A child runs its task; a compaction is the parent's own turn (H8 item 6).
		compact: "excluded",
		// Editing a message is the parent's own turn too (H8 item 8).
		edit: "excluded",
		model: "own",
		thinkingLevel: "copied",
		// A child starts a fresh session: no earlier reply of another account is in it.
		dropReplayBefore: "excluded",
		foreignCode: "copied",
		projectTrusted: "copied",
		taskEnv: "own",
		taskEnvUnset: "copied",
		extensionPaths: "copied",
		// A child's answer goes to its parent, never on screen: it has no use for the inline UI block catalog.
		skillPaths: "excluded",
		// Only what the user took off the agent's list: loaded texts and tools are the conversation's own.
		contextChoices: "own",
		trustedExtensions: "copied",
		// A child spawns no MCP server of its own: every one would start another process (MCP v1 ruling).
		mcpServers: "excluded",
		mcpSecrets: "excluded",
		appendSystemPrompt: "own",
		// The style shapes what the user sees; a child answers its parent.
		responseStyle: "excluded",
		// So do working updates: nobody watches a child write.
		progress: "excluded",
		progressReminders: "excluded",
		// The note is about the parent's own questions to the user; a child has neither.
		questionNote: "excluded",
		handoffSummary: "excluded",
		defaultTools: "copied",
		contextLimits: "copied",
		contextBudget: "copied",
		newestLedgerPiVersion: "excluded",
		approvals: "copied",
		liveConfirmMs: "copied",
		decision: "excluded",
		// Watching delegated tasks is the coordinator's own job: a child gets neither the tool nor the digest.
		taskWatch: "excluded",
		messageOffers: "excluded",
		subagent: "own",
	};

	it.each(Object.entries(FIELDS))("%s is %s", (field, kind) => {
		const key = field as keyof HarnessTurnRequest;
		if (kind === "copied") expect(request[key]).toEqual(PARENT[key]);
		else if (kind === "excluded") expect(request[key]).toBeUndefined();
		else expect(request[key]).not.toEqual(PARENT[key]);
	});

	it("hides from a child only the skills the user took off the parent's list", () => {
		expect(request.contextChoices).toEqual({ hiddenSkills: ["secret-sauce"], serversOff: [], skills: {}, tools: {} });
		expect(subagentRequest({ ...PARENT, contextChoices: undefined }, "1", { task: "t" }, undefined, undefined)).not.toHaveProperty("contextChoices");
	});

	it("shares a live policy with children already started and those launched after a change", () => {
		const approvals = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
		const parent = { ...PARENT, approvals };
		const child = subagentRequest(parent, "1", { task: "t" }, undefined, undefined);
		Atomics.store(approvals, 0, 1);
		expect(child.approvals).toBe(approvals);
		expect(subagentRequest(parent, "2", { task: "t" }, undefined, undefined).approvals).toBe(approvals);
	});

	it("asks live for as long as the parent does, and not at all when approvals are off", () => {
		expect(request.liveConfirmMs).toBe(120_000);
		const off = subagentRequest({ ...PARENT, approvals: false }, "1", { task: "t" }, undefined, undefined);
		expect(off.approvals).toBeUndefined();
		expect(off.liveConfirmMs).toBeUndefined();
	});

	it("adds DEV3_SUBAGENT to the task env, and uses the model it was given", () => {
		expect(request.taskEnv).toEqual({ DEV3_TASK_ID: "task-1", DEV3_SUBAGENT: "1" });
		expect(request.model).toEqual({ provider: "fake", id: "child-model" });
	});

	it("runs at the effort the call asked for, else at the task's", () => {
		expect(subagentRequest(PARENT, "1", { task: "t", thinkingLevel: "low" }, undefined, undefined).thinkingLevel).toBe("low");
		expect(subagentRequest(PARENT, "1", { task: "t" }, undefined, undefined).thinkingLevel).toBe("high");
		expect(subagentRequest({ ...PARENT, thinkingLevel: undefined }, "1", { task: "t" }, undefined, undefined)).not.toHaveProperty("thinkingLevel");
	});
});

describe("subagentThinkingLevelError", () => {
	const levelsOf = (model: { provider: string; id: string }) => (model.id === "reasoner" ? ["off", "minimal", "low", "medium", "high"] : model.id === "plain" ? ["off"] : undefined);
	const reasoner = { provider: "fake", id: "reasoner" };

	it("accepts no level, and a level the child's model takes", () => {
		expect(subagentThinkingLevelError(undefined, reasoner, levelsOf)).toBeNull();
		expect(subagentThinkingLevelError("low", reasoner, levelsOf)).toBeNull();
	});

	it("refuses a level the child's model does not take, naming the ones it does", () => {
		expect(subagentThinkingLevelError("max", reasoner, levelsOf)).toBe('thinkingLevel "max" is not available on fake/reasoner; supported levels: off, minimal, low, medium, high');
		expect(subagentThinkingLevelError("high", { provider: "fake", id: "plain" }, levelsOf)).toBe('thinkingLevel "high" is not available on fake/plain; supported levels: off');
	});

	it("refuses a word that is no effort at all, even with no model to check against", () => {
		expect(subagentThinkingLevelError("extreme", undefined, levelsOf)).toBe("thinkingLevel must be one of off, minimal, low, medium, high, xhigh, max");
	});

	it("leaves a model the account does not know to the child's turn", () => {
		expect(subagentThinkingLevelError("max", { provider: "fake", id: "unknown" }, levelsOf)).toBeNull();
		expect(subagentThinkingLevelError("max", undefined, levelsOf)).toBeNull();
	});
});

describe("subagentSessionId", () => {
	it("is a valid pi session id, distinct per spawn and per parent run, whatever the tool call ids were (review 2665 W1)", () => {
		const id = subagentSessionId("dev3-task-1-2", "run|weird/../x", "1");
		expect(id).toMatch(/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/);
		expect(id).toBe(subagentSessionId("dev3-task-1-2", "run|weird/../x", "1"));
		expect(id).not.toBe(subagentSessionId("dev3-task-1-2", "run|weird/../x", "2"));
		expect(id).not.toBe(subagentSessionId("dev3-task-1-2", "run-2", "1"));
	});

	it("never reads as one of the task's own conversations (`-<generation>` after the task id)", () => {
		expect(subagentSessionId("dev3-task-1", "run-1", "1")).toMatch(/^dev3-task-1-sub-[0-9a-f]{16}$/);
	});
});

describe("resolveSubagentModel", () => {
	const parent = { provider: "openai", id: "gpt" };
	it("defaults to the parent's model", () => expect(resolveSubagentModel(undefined, parent)).toEqual(parent));
	it("reads provider/id", () => expect(resolveSubagentModel("fake/fast", parent)).toEqual({ provider: "fake", id: "fast" }));
	it("puts a bare id on the parent's provider", () => expect(resolveSubagentModel("mini", parent)).toEqual({ provider: "openai", id: "mini" }));
	it("leaves the choice to pi when neither says", () => expect(resolveSubagentModel(undefined, undefined)).toBeUndefined());
});

describe("subagentWallMs", () => {
	it("defaults, honours the call and caps it at the maximum", () => {
		expect(subagentWallMs(undefined, DEFAULT_SUBAGENT_LIMITS)).toBe(DEFAULT_SUBAGENT_LIMITS.wallMs);
		expect(subagentWallMs(5, DEFAULT_SUBAGENT_LIMITS)).toBe(5 * 60_000);
		expect(subagentWallMs(600, DEFAULT_SUBAGENT_LIMITS)).toBe(DEFAULT_SUBAGENT_LIMITS.maxWallMs);
		expect(subagentWallMs(-1, DEFAULT_SUBAGENT_LIMITS)).toBe(DEFAULT_SUBAGENT_LIMITS.wallMs);
	});
});

describe("SubagentPool", () => {
	it(`runs ${MAX_LIVE_SUBAGENTS} at once; the next waits for a free slot`, async () => {
		const pool = new SubagentPool();
		for (let i = 0; i < MAX_LIVE_SUBAGENTS; i++) expect(await pool.acquire()).toBe(true);
		let fifth: boolean | null = null;
		void pool.acquire().then((ok) => (fifth = ok));
		await Promise.resolve();
		expect(fifth).toBeNull();
		pool.release();
		await Promise.resolve();
		expect(fifth).toBe(true);
	});

	it("never names a spawn after a planned restart like one from before it, or from another restart (issue 2918)", () => {
		const names = [undefined, "a1b2c3d4", "e5f6a7b8"].flatMap((resumedAt) => {
			const pool = new SubagentPool(undefined, resumedAt);
			return [pool.nextSpawn(), pool.nextSpawn()];
		});
		expect(names).toEqual(["1", "2", "a1b2c3d4.1", "a1b2c3d4.2", "e5f6a7b8.1", "e5f6a7b8.2"]);
		expect(new Set(names.map((name) => subagentSessionId("dev3-task-1", "run-1", name))).size).toBe(6);
	});

	it("gives a waiting call up when its signal aborts", async () => {
		const pool = new SubagentPool(1);
		await pool.acquire();
		const controller = new AbortController();
		const waiting = pool.acquire(controller.signal);
		controller.abort();
		expect(await waiting).toBe(false);
	});

	it("stopAll stops every live child and every waiting call, and refuses new ones", async () => {
		const pool = new SubagentPool(1);
		await pool.acquire();
		const children: FakeChild[] = [new FakeChild({ ...PARENT, runId: "c" }, () => {})];
		pool.track(children[0].handle);
		const waiting = pool.acquire();
		await pool.stopAll(5_000);
		expect(children[0].aborts).toEqual([5_000]);
		expect(await waiting).toBe(false);
		expect(await pool.acquire()).toBe(false);
	});
});

describe("ConfirmQueue", () => {
	const deferred = <T,>() => {
		let resolve!: (value: T) => void;
		let reject!: (error: unknown) => void;
		const promise = new Promise<T>((res, rej) => {
			resolve = res;
			reject = rej;
		});
		return { promise, resolve, reject };
	};

	it("opens one confirm at a time, in order", async () => {
		const queue = new ConfirmQueue();
		const signal = new AbortController().signal;
		const first = deferred<string>();
		const shown: string[] = [];
		const a = queue.run(signal, "park", () => (shown.push("a"), first.promise));
		const b = queue.run(signal, "park", async () => (shown.push("b"), "deny"));
		await Promise.resolve();
		expect(shown).toEqual(["a"]);
		first.resolve("run");
		expect(await a).toBe("run");
		expect(await b).toBe("deny");
		expect(shown).toEqual(["a", "b"]);
	});

	it("answers a waiting confirm whose turn stopped at once, and never shows it", async () => {
		const queue = new ConfirmQueue();
		const open = deferred<string>();
		void queue.run(new AbortController().signal, "park", () => open.promise);
		const stop = new AbortController();
		let shown = false;
		const waiting = queue.run(stop.signal, "park", async () => ((shown = true), "run"));
		stop.abort();
		expect(await waiting).toBe("park");
		open.resolve("run");
		await Promise.resolve();
		await Promise.resolve();
		expect(shown).toBe(false);
	});

	it("fails closed when a confirm throws, and moves on to the next", async () => {
		const queue = new ConfirmQueue();
		const signal = new AbortController().signal;
		const broken = queue.run(signal, "park", () => Promise.reject(new Error("boom")));
		const next = queue.run(signal, "park", async () => "run");
		expect(await broken).toBe("park");
		expect(await next).toBe("run");
	});

	it("fails closed when a confirm throws before it returns a promise, and frees the queue (review 2674 N1)", async () => {
		const queue = new ConfirmQueue();
		const signal = new AbortController().signal;
		const broken = queue.run(signal, "park", () => {
			throw new Error("boom");
		});
		const next = queue.run(signal, "park", async () => "run");
		expect(await broken).toBe("park");
		expect(await next).toBe("run");
	});
});

describe("SubagentPool.answerConfirm", () => {
	it("hands the answer to the live child that takes it", () => {
		const pool = new SubagentPool();
		const taken: string[] = [];
		const child = (name: string, takes: boolean): HarnessTurnHandle => ({
			done: new Promise(() => {}),
			steer: () => false,
			nextStep: () => {},
			abortToolCall: () => "not-running",
			cancelSteer: () => "cancelled",
			abort: async () => "aborted",
			answerConfirm: (answer) => (takes ? (taken.push(`${name}:${answer.confirmId}`), true) : false),
		});
		pool.track(child("a", false));
		pool.track(child("b", true));
		expect(pool.answerConfirm({ confirmId: "c1", argsHashes: [], run: true })).toBe(true);
		expect(taken).toEqual(["b:c1"]);
		expect(new SubagentPool().answerConfirm({ confirmId: "c1", argsHashes: [], run: true })).toBe(false);
	});
});

describe("SubagentPool.drain", () => {
	it("stops the live children and resolves only once each has closed", async () => {
		const pool = new SubagentPool();
		const child = new FakeChild({ ...PARENT, runId: "c" }, () => {});
		let closed!: () => void;
		const closing = new Promise<void>((resolve) => (closed = resolve));
		const done = child.handle.done.then(async (result) => {
			await closing;
			return result;
		});
		pool.track({ ...child.handle, done });
		let drained = false;
		const draining = pool.drain(5_000).then(() => (drained = true));
		await Promise.resolve();
		await Promise.resolve();
		expect(child.aborts).toEqual([5_000]);
		expect(drained).toBe(false);
		closed();
		await draining;
		expect(drained).toBe(true);
	});
});

describe("SubagentPool hung", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("counts as hung when a child still holds its session after the drain's grace (review 2665 W3)", async () => {
		const pool = new SubagentPool();
		const child = new FakeChild({ ...PARENT, runId: "c" }, () => {});
		pool.track({ ...child.handle, done: new Promise<never>(() => {}) });
		const draining = pool.drain(1_000);
		await vi.advanceTimersByTimeAsync(1_001);
		await draining;
		expect(pool.hung).toBe(true);
	});
});

describe("runSubagent", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("returns the child's answer, its file relative to the task folder, its usage and the gated calls it did not run", async () => {
		const children: FakeChild[] = [];
		const running = runSubagent(hostWith(children), "call_1", { task: "t", label: "probe" }, PARENT.model, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(1));
		children[0].finish({
			lastText: "the answer",
			sessionFile: "/data/harness/task-1/subagents/x_dev3-task-1-sub-abc.jsonl",
			usage: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, cost: 0.5, priced: true, billing: "api" },
			parked: [
				{ toolCallId: "a", name: "bash", argsHash: "h", gated: true, summary: "bash: rm -rf x" },
				{ toolCallId: "b", name: "read", argsHash: "h", gated: false, summary: "read: README.md" },
			],
		});
		const { details, answer } = await running;
		expect(answer).toBe("the answer");
		expect(details).toMatchObject({
			subagentId: "run-1:sub:1",
			toolCallId: "call_1",
			label: "probe",
			role: "worker",
			model: "fake/parent-model",
			sessionFile: "subagents/x_dev3-task-1-sub-abc.jsonl",
			outcome: "settled",
			usage: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, cost: 0.5, priced: true, billing: "api" },
			notRun: [
				{ name: "bash", summary: "bash: rm -rf x", gated: true },
				{ name: "read", summary: "read: README.md", gated: false },
			],
		});
	});

	it("gives each spawn its own session and id even when the provider repeats or omits the tool call id (review 2665 W1)", async () => {
		const children: FakeChild[] = [];
		const host = hostWith(children);
		const first = runSubagent(host, "", { task: "a" }, undefined, undefined);
		const second = runSubagent(host, "", { task: "b" }, undefined, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(2));
		expect(children[0].request.sessionId).not.toBe(children[1].request.sessionId);
		expect(children[0].request.runId).not.toBe(children[1].request.runId);
		children[0].finish({});
		children[1].finish({});
		expect([(await first).details.subagentId, (await second).details.subagentId]).toEqual(["run-1:sub:1", "run-1:sub:2"]);
	});

	it("never takes its id from the tool call id: a repeated one, in one turn or the next, still names two children (review 2676 W1)", async () => {
		const children: FakeChild[] = [];
		const host = hostWith(children);
		const nextTurn = hostWith(children, { parent: { ...PARENT, runId: "run-2" } });
		const runs = [runSubagent(host, "call_1", { task: "a" }, undefined, undefined), runSubagent(host, "call_1", { task: "b" }, undefined, undefined), runSubagent(nextTurn, "call_1", { task: "c" }, undefined, undefined)];
		await vi.waitFor(() => expect(children).toHaveLength(3));
		for (const child of children) child.finish({});
		const details = (await Promise.all(runs)).map((run) => run.details);
		expect(details.map((d) => d.subagentId)).toEqual(["run-1:sub:1", "run-1:sub:2", "run-2:sub:1"]);
		expect(details.map((d) => d.toolCallId)).toEqual(["call_1", "call_1", "call_1"]);
	});

	it("ends every start it emitted, even when the child fails to start, and releases the pool (review 2676 N1)", async () => {
		const emitted: HarnessEvent[] = [];
		const host = hostWith([], {
			pool: new SubagentPool(1),
			emit: (event) => emitted.push(event),
			startChild: () => {
				throw new Error("worker gone");
			},
		});
		await expect(runSubagent(host, "call_1", { task: "a" }, undefined, undefined)).rejects.toThrow("worker gone");
		expect(emitted.map((event) => event.type)).toEqual(["subagent_start", "subagent_end"]);
		expect(emitted[1]).toMatchObject({ subagentId: "run-1:sub:1", outcome: "error" });
		expect(await Promise.race([host.pool.acquire(), new Promise((resolve) => setTimeout(() => resolve("still held"), 50))])).toBe(true);
	});

	it("marks the pool hung when a child was dropped as interrupted (review 2665 W3)", async () => {
		const children: FakeChild[] = [];
		const host = hostWith(children);
		const running = runSubagent(host, "call_1", { task: "t" }, undefined, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(1));
		expect(host.pool.hung).toBe(false);
		children[0].finish({ outcome: "interrupted" });
		await running;
		expect(host.pool.hung).toBe(true);
	});

	it("measures the run from its slot, and the wait for the slot apart (review 2665 N3)", async () => {
		const children: FakeChild[] = [];
		const host = hostWith(children, { pool: new SubagentPool(1) });
		const first = runSubagent(host, "a", { task: "a" }, undefined, undefined);
		const second = runSubagent(host, "b", { task: "b" }, undefined, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(1));
		await vi.advanceTimersByTimeAsync(3_000);
		children[0].finish({});
		await vi.waitFor(() => expect(children).toHaveLength(2));
		await vi.advanceTimersByTimeAsync(1_000);
		children[1].finish({});
		expect((await first).details.queuedMs).toBeLessThan(1_000);
		const { details } = await second;
		expect(details.queuedMs).toBeGreaterThanOrEqual(3_000);
		expect(details.durationMs).toBeLessThan(2_000);
	});

	it("stops a child that runs past its wall deadline", async () => {
		const children: FakeChild[] = [];
		const running = runSubagent(hostWith(children, { limits: { wallMs: 1_000, idleMs: 60_000 } }), "call_1", { task: "t" }, undefined, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(1));
		children[0].onEvent({ type: "tool_execution_start" });
		await vi.advanceTimersByTimeAsync(1_001);
		const { details } = await running;
		expect(details).toMatchObject({ outcome: "aborted", stopCause: "wall-deadline" });
		expect(children[0].aborts).toEqual([DEFAULT_SUBAGENT_LIMITS.abortGraceMs]);
	});

	it("stops a silent child only while none of its tools runs", async () => {
		const children: FakeChild[] = [];
		const running = runSubagent(hostWith(children, { limits: { idleMs: 1_000 } }), "call_1", { task: "t" }, undefined, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(1));
		children[0].onEvent({ type: "tool_execution_start" });
		await vi.advanceTimersByTimeAsync(5_000);
		expect(children[0].aborts).toEqual([]);
		children[0].onEvent({ type: "tool_execution_end" });
		await vi.advanceTimersByTimeAsync(1_001);
		expect((await running).details).toMatchObject({ outcome: "aborted", stopCause: "idle-deadline" });
	});

	it("pauses the idle deadline while the child waits for the user, queued or asked (review 2674 N2)", async () => {
		const children: FakeChild[] = [];
		const running = runSubagent(hostWith(children, { limits: { idleMs: 1_000 } }), "call_1", { task: "t" }, undefined, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(1));
		children[0].onEvent({ type: SUBAGENT_CONFIRM_WAIT, waiting: true });
		await vi.advanceTimersByTimeAsync(5_000);
		expect(children[0].aborts).toEqual([]);
		children[0].onEvent({ type: SUBAGENT_CONFIRM_WAIT, waiting: false });
		await vi.advanceTimersByTimeAsync(1_001);
		expect((await running).details).toMatchObject({ outcome: "aborted", stopCause: "idle-deadline" });
	});

	it("stops the child when the parent's tool call is cancelled, and frees its slot", async () => {
		const children: FakeChild[] = [];
		const host = hostWith(children);
		const controller = new AbortController();
		const running = runSubagent(host, "call_1", { task: "t" }, undefined, controller.signal);
		await vi.waitFor(() => expect(children).toHaveLength(1));
		expect(host.pool.liveCount).toBe(1);
		controller.abort();
		expect((await running).details).toMatchObject({ outcome: "aborted", stopCause: "cancelled" });
		expect(host.pool.liveCount).toBe(0);
	});

	it("names the user's Abort of this one call, not a turn stop, and tells the parent's model so", async () => {
		const children: FakeChild[] = [];
		const host = hostWith(children);
		const controller = new AbortController();
		const running = runSubagent(host, "call_1", { task: "t" }, undefined, controller.signal);
		await vi.waitFor(() => expect(children).toHaveLength(1));
		controller.abort(USER_ABORT_REASON);
		const { details, answer } = await running;
		expect(children[0].aborts).toHaveLength(1);
		expect(details).toMatchObject({ outcome: "aborted", stopCause: "user-aborted" });
		expect(subagentToolResult(details, answer).content[0].text).toContain("the user aborted it");
		expect(host.pool.liveCount).toBe(0);
	});

	it("an Abort while the call waits for a slot starts no child and names the user", async () => {
		const children: FakeChild[] = [];
		const host = hostWith(children, { pool: new SubagentPool(0) });
		const controller = new AbortController();
		const running = runSubagent(host, "call_1", { task: "t" }, undefined, controller.signal);
		controller.abort(USER_ABORT_REASON);
		expect((await running).details).toMatchObject({ outcome: "aborted", stopCause: "user-aborted" });
		expect(children).toEqual([]);
	});

	it("routes an Abort of a call inside a live child to that child alone, by its subagent id", async () => {
		const children: FakeChild[] = [];
		const host = hostWith(children);
		const first = runSubagent(host, "call_1", { task: "a" }, undefined, undefined);
		const second = runSubagent(host, "call_2", { task: "b" }, undefined, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(2));
		expect(host.pool.abortToolCall(children[1].request.runId, "inner_7")).toBe("aborting");
		expect(children[1].toolAborts).toEqual(["inner_7"]);
		expect(children[0].toolAborts).toEqual([]);
		expect(host.pool.abortToolCall("run-1:sub:99", "inner_7")).toBe("not-running");
		children[0].finish({});
		children[1].finish({});
		await Promise.all([first, second]);
		expect(host.pool.abortToolCall(children[1].request.runId, "inner_7")).toBe("not-running");
	});

	it("never starts a child once the turn was stopped", async () => {
		const children: FakeChild[] = [];
		const host = hostWith(children);
		await host.pool.stopAll(1_000);
		const { details } = await runSubagent(host, "call_1", { task: "t" }, undefined, undefined);
		expect(children).toEqual([]);
		expect(details).toMatchObject({ outcome: "aborted", stopCause: "cancelled", usage: NO_USAGE });
		expect(host.pool.hung).toBe(false);
	});

	it("emits the child's start, its tool events and its end on the parent's stream, and nothing else of it (H9 slice 3)", async () => {
		const children: FakeChild[] = [];
		const emitted: HarnessEvent[] = [];
		const running = runSubagent(hostWith(children, { emit: (event) => emitted.push(event) }), "call_1", { task: "find the bug", label: "probe", role: "scout" }, PARENT.model, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(1));
		expect(emitted).toEqual([
			{ type: "subagent_start", subagentId: "run-1:sub:1", toolCallId: "call_1", label: "probe", role: "scout", model: "fake/parent-model", task: "find the bug", startedAt: expect.any(String), sessionId: children[0].request.sessionId },
		]);
		const start = { type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: { path: "a" } };
		children[0].onEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "secret thoughts" } });
		children[0].onEvent(start);
		children[0].onEvent({ type: SUBAGENT_CONFIRM_WAIT, waiting: true });
		children[0].onEvent({ type: "tool_execution_end", toolCallId: "c1", toolName: "read", result: {}, isError: false });
		children[0].finish({ usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0, priced: false, billing: "api" } });
		const { details } = await running;
		expect(details.toolCalls).toBe(1);
		expect(emitted.slice(1)).toEqual([
			{ type: "subagent_event", subagentId: "run-1:sub:1", event: start },
			{ type: "subagent_event", subagentId: "run-1:sub:1", event: { type: SUBAGENT_CONFIRM_WAIT, waiting: true } },
			{ type: "subagent_event", subagentId: "run-1:sub:1", event: expect.objectContaining({ type: "tool_execution_end" }) },
			{ type: "subagent_end", subagentId: "run-1:sub:1", outcome: "settled", usage: details.usage, durationMs: details.durationMs },
		]);
	});

	it("names the child's model as the account does, on its start and in its details, and counts its tool calls", async () => {
		const children: FakeChild[] = [];
		const emitted: HarnessEvent[] = [];
		const host = hostWith(children, { emit: (event) => emitted.push(event), modelLabel: (model) => (model.id === "parent-model" ? " Parent 5.5 " : undefined) });
		const running = runSubagent(host, "call_1", { task: "t" }, PARENT.model, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(1));
		expect(emitted[0]).toMatchObject({ type: "subagent_start", model: "fake/parent-model", modelLabel: "Parent 5.5" });
		for (const id of ["c1", "c2"]) children[0].onEvent({ type: "tool_execution_start", toolCallId: id, toolName: "read", args: {} });
		children[0].finish({});
		expect((await running).details).toMatchObject({ modelLabel: "Parent 5.5", toolCalls: 2 });
		// A model the account does not know keeps only its id.
		const unknown = runSubagent(hostWith(children, { modelLabel: () => undefined }), "call_2", { task: "t" }, PARENT.model, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(2));
		children[1].finish({});
		expect((await unknown).details).not.toHaveProperty("modelLabel");
	});

	it("clips the task the start event carries", async () => {
		const children: FakeChild[] = [];
		const emitted: HarnessEvent[] = [];
		const running = runSubagent(hostWith(children, { emit: (event) => emitted.push(event) }), "call_1", { task: "x".repeat(SUBAGENT_EVENT_TASK_CHARS + 10) }, undefined, undefined);
		await vi.waitFor(() => expect(children).toHaveLength(1));
		expect((emitted[0].task as string).length).toBe(SUBAGENT_EVENT_TASK_CHARS);
		expect(children[0].request.prompt).toHaveLength(SUBAGENT_EVENT_TASK_CHARS + 10);
		children[0].finish({});
		await running;
	});

	it("reports the child's tool calls as progress lines", async () => {
		const children: FakeChild[] = [];
		const progress: string[] = [];
		const running = runSubagent(hostWith(children), "call_1", { task: "t" }, undefined, undefined, (text) => progress.push(text));
		await vi.waitFor(() => expect(children).toHaveLength(1));
		children[0].onEvent({ type: "tool_execution_start", toolName: "bash", args: { command: "ls" } });
		children[0].finish({});
		await running;
		expect(progress).toEqual(["→ bash: ls"]);
	});
});

describe("subagentToolResult", () => {
	const details: SubagentDetails = { subagentId: "run-1:sub:1", toolCallId: "c", label: "probe", role: "worker", outcome: "settled", usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0.0123, priced: true, billing: "api" }, durationMs: 2_400, queuedMs: 0, notRun: [] };

	it("gives the model the answer and a usage line", () => {
		const result = subagentToolResult(details, "found it");
		expect(result.isError).toBe(false);
		expect(result.content[0].text).toBe('found it\n\n[subagent "probe" · settled · 2 s · 10 in / 5 out tokens, $0.0123]');
		expect(result.details.usage.cost).toBe(0.0123);
	});

	it("shows no dollars for a subscription or an unpriced model: the list price is not the user's bill (review 2665 W4)", () => {
		expect(subagentToolResult({ ...details, usage: { ...details.usage, billing: "subscription" } }, "x").content[0].text).toMatch(/10 in \/ 5 out tokens, on a subscription\]$/);
		expect(subagentToolResult({ ...details, usage: { ...details.usage, priced: false } }, "x").content[0].text).toMatch(/10 in \/ 5 out tokens, unpriced\]$/);
	});

	it("names the calls that only waited beside a gated one, and the wait for a slot (review 2665 N1, N3)", () => {
		const text = subagentToolResult(
			{
				...details,
				queuedMs: 4_200,
				notRun: [
					{ name: "bash", summary: "bash: make", gated: true },
					{ name: "read", summary: "read: a.ts", gated: false },
				],
			},
			"x",
		).content[0].text;
		expect(text).toContain("did not run: bash: make, and these waited with them: read: a.ts.");
		expect(text).toContain("· 2 s (after 4 s waiting for a slot) ·");
	});

	it("shows no cost clause when the child used no tokens, priced model or not (review 2665 D5)", () => {
		const text = subagentToolResult({ ...details, outcome: "error", error: "model x/y is not signed in for this account", usage: NO_USAGE }, "").content[0].text;
		expect(text).toMatch(/· 0 in \/ 0 out tokens\]$/);
		expect(text).not.toContain("unpriced");
	});

	it("says when the task was cut (review 2665 N2)", () => {
		expect(subagentToolResult({ ...details, taskTruncated: true }, "x").content[0].text).toContain(`longer than ${MAX_TASK_CHARS} characters`);
	});

	it("keeps the tail of a long answer and says so", () => {
		const result = subagentToolResult(details, `${"x".repeat(SUBAGENT_RESULT_LIMIT)}THE END`);
		expect(result.content[0].text).toMatch(/^\[… the first 7 characters of the answer were cut\]\n/);
		expect(result.content[0].text).toContain("THE END");
		expect(result.details.truncated).toBe(true);
	});

	it("is an error result when the child did not settle, naming why", () => {
		const result = subagentToolResult({ ...details, outcome: "aborted", stopCause: "wall-deadline" }, "");
		expect(result.isError).toBe(true);
		expect(result.content[0].text).toContain("The subagent did not finish (aborted: it ran past its time limit).");
	});
});

describe("the subagent tool is never gated itself", () => {
	it("by identity: dev3's own registration only", () => {
		expect(isGatedTool("subagent", `<inline:${SUBAGENT_EXTENSION}>`)).toBe(false);
		expect(isGatedTool("subagent", "/some/extension.ts")).toBe(true);
	});
});
