import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isGatedTool, SUBAGENT_EXTENSION } from "../approvals";
import type { HarnessEvent, HarnessTurnRequest, HarnessTurnResult } from "../protocol";
import {
	DEFAULT_SUBAGENT_LIMITS,
	MAX_LIVE_SUBAGENTS,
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
	subagentToolResult,
	subagentWallMs,
} from "../subagents";
import type { HarnessTurnHandle } from "../turn";

const PARENT: HarnessTurnRequest = {
	runId: "run-1",
	taskId: "task-1",
	cwd: "/work/tree",
	sessionDir: "/data/harness/task-1",
	sessionId: "dev3-task-1",
	prompt: "the parent's own prompt",
	model: { provider: "fake", id: "parent-model" },
	foreignCode: true,
	projectTrusted: true,
	taskEnv: { DEV3_TASK_ID: "task-1" },
	extensionPaths: ["/dev3/ext.ts"],
	trustedExtensions: [{ id: "ext", name: "Ext", entry: "/x/agent.ts", hash: "h" } as never],
	appendSystemPrompt: ["the dev3 task protocol"],
	defaultTools: ["+codemode"],
	newestLedgerPiVersion: "1.7.0",
	approvals: true,
	liveConfirmMs: 120_000,
	decision: { decision: "run", calls: [] },
};

/** A child turn the test settles by hand; a stop settles it as aborted, like a real turn. */
class FakeChild {
	readonly aborts: number[] = [];
	private settle!: (result: HarnessTurnResult) => void;
	readonly handle: HarnessTurnHandle;

	constructor(
		readonly request: HarnessTurnRequest,
		readonly onEvent: (event: HarnessEvent) => void,
	) {
		const done = new Promise<HarnessTurnResult>((resolve) => {
			this.settle = resolve;
		});
		this.handle = {
			done,
			abort: async (graceMs) => {
				this.aborts.push(graceMs);
				this.finish({ outcome: "aborted" });
				return "aborted";
			},
			answerConfirm: () => false,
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
	const request = subagentRequest(PARENT, "call_1", { task: "find the bug", role: "scout" }, { provider: "fake", id: "child-model" }, "/data/harness/task-1/2026-12-18T00-00-00-000Z_dev3-task-1.jsonl");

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

	it("starts clean: only the task, the helper preamble instead of the task protocol, no parked decision, no live confirm yet", () => {
		expect(request.prompt).toBe("find the bug");
		expect(request.appendSystemPrompt).toEqual([SUBAGENT_PREAMBLE]);
		expect(request.decision).toBeUndefined();
		expect(request.liveConfirmMs).toBeUndefined();
		expect(request.newestLedgerPiVersion).toBeUndefined();
	});

	it("runs in its own session under subagents/, pointing back at the parent's file", () => {
		expect(request.sessionDir).toBe("/data/harness/task-1/subagents");
		expect(request.sessionId).toBe(subagentSessionId("dev3-task-1", "call_1"));
		expect(request.subagent).toEqual({ role: "scout", parentSession: "../2026-12-18T00-00-00-000Z_dev3-task-1.jsonl" });
		expect(request.runId).toBe("run-1:sub:call_1");
	});

	it("adds DEV3_SUBAGENT to the task env, and uses the model it was given", () => {
		expect(request.taskEnv).toEqual({ DEV3_TASK_ID: "task-1", DEV3_SUBAGENT: "1" });
		expect(request.model).toEqual({ provider: "fake", id: "child-model" });
	});
});

describe("subagentSessionId", () => {
	it("is a valid pi session id whatever the tool call id holds, and the same for the same call", () => {
		const id = subagentSessionId("dev3-task-1-2", "call|weird id/../x");
		expect(id).toMatch(/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/);
		expect(id).toBe(subagentSessionId("dev3-task-1-2", "call|weird id/../x"));
		expect(id).not.toBe(subagentSessionId("dev3-task-1-2", "call_2"));
	});

	it("never reads as one of the task's own conversations (`-<generation>` after the task id)", () => {
		expect(subagentSessionId("dev3-task-1", "call_1")).toMatch(/^dev3-task-1-sub-[0-9a-f]{16}$/);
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
			usage: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, cost: 0.5 },
			parked: [
				{ toolCallId: "a", name: "bash", argsHash: "h", gated: true, summary: "bash: rm -rf x" },
				{ toolCallId: "b", name: "read", argsHash: "h", gated: false, summary: "read: README.md" },
			],
		});
		const { details, answer } = await running;
		expect(answer).toBe("the answer");
		expect(details).toMatchObject({
			subagentId: "call_1",
			label: "probe",
			role: "worker",
			model: "fake/parent-model",
			sessionFile: "subagents/x_dev3-task-1-sub-abc.jsonl",
			outcome: "settled",
			usage: { input: 3, output: 2, cacheRead: 1, cacheWrite: 0, cost: 0.5 },
			notRun: [{ name: "bash", summary: "bash: rm -rf x" }],
		});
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

	it("never starts a child once the turn was stopped", async () => {
		const children: FakeChild[] = [];
		const host = hostWith(children);
		await host.pool.stopAll(1_000);
		const { details } = await runSubagent(host, "call_1", { task: "t" }, undefined, undefined);
		expect(children).toEqual([]);
		expect(details).toMatchObject({ outcome: "aborted", stopCause: "cancelled", usage: NO_USAGE });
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
	const details: SubagentDetails = { subagentId: "c", label: "probe", role: "worker", outcome: "settled", usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0.0123 }, durationMs: 2_400, notRun: [] };

	it("gives the model the answer and a usage line", () => {
		const result = subagentToolResult(details, "found it");
		expect(result.isError).toBe(false);
		expect(result.content[0].text).toBe('found it\n\n[subagent "probe" · settled · 2 s · 10 in / 5 out tokens, $0.0123]');
		expect(result.details.usage.cost).toBe(0.0123);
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
