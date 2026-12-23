import { describe, expect, it, vi } from "vitest";
import type { TaskWatchItem } from "../../../shared/task-watch-attention";
import type { Task } from "../../../shared/types";
import { answerTaskWatchCall, harnessTaskWatchHost, resolveWatchTime, type TaskWatchBackend, taskWatchAllowed, watchOpFor } from "../../harness-task-watch";
import { askUserIdle, checkTaskWatchCall, mergeSightings, renderTaskWatchReply, TaskWatchCalls, WATCH_DIGEST_TYPE, watchDigestMessage, watchSightings } from "../task-watch-tool";

const NOW = Date.parse("2026-12-21T10:00:00.000Z");
const cond = (id: string, version: string) => ({ id, version, kind: id, actionable: true, reason: `${id} happened`, since: null });
function item(ref: string, conditions: TaskWatchItem["conditions"], extra: Partial<TaskWatchItem> = {}): TaskWatchItem {
	return { taskId: `task-${ref}`, projectId: "p", ref, title: `Task ${ref}`, relation: "child", closed: false, column: { label: "In Progress" }, agent: { state: "running" }, pr: null, conditions, ...extra };
}
const coordinator = (extra: Partial<Task> = {}) => ({ id: "parent-1", taskType: "coordinator", ...extra }) as Task;

function backendOf(items: TaskWatchItem[]): TaskWatchBackend & { ops: unknown[] } {
	const ops: unknown[] = [];
	return {
		ops,
		view: async (_parent, options) => ({ items: items.filter((it) => options.includeClosed || !it.closed), limits: [] }),
		apply: async (refs, op) => {
			ops.push({ refs, op });
			return { changed: true, targetTaskId: `task-${refs.targetRef}` };
		},
	};
}

describe("who gets task_watch", () => {
	it("only a coordinator's own code, in its primary conversation", () => {
		expect(taskWatchAllowed(coordinator(), true)).toBe(true);
		expect(taskWatchAllowed(coordinator(), false)).toBe(false);
		expect(taskWatchAllowed(coordinator({ foreignCode: true } as Partial<Task>), true)).toBe(false);
		expect(taskWatchAllowed({ id: "x", taskType: "standard" } as unknown as Task, true)).toBe(false);
		expect(taskWatchAllowed({ id: "x" } as Task, true)).toBe(false);
	});

	it("offers nothing outside a coordinator's primary conversation", async () => {
		const live = async () => coordinator();
		expect(await harnessTaskWatchHost({ task: { id: "s" } as Task, speaksForTask: true, backend: backendOf([]), liveTask: live, liveSpeaksForTask: () => true, userIdleSeconds: async () => 42 })).toBeUndefined();
		expect(await harnessTaskWatchHost({ task: coordinator(), speaksForTask: false, backend: backendOf([]), liveTask: live, liveSpeaksForTask: () => true, userIdleSeconds: async () => 42 })).toBeUndefined();
	});

	it("refuses every call once the task stops being a coordinator mid-turn, and never touches the backend then", async () => {
		const backend = backendOf([item("seq:1", [cond("needs-input", "a")])]);
		let live = coordinator();
		const host = await harnessTaskWatchHost({ task: coordinator(), speaksForTask: true, backend, liveTask: async () => live, liveSpeaksForTask: () => true, userIdleSeconds: async () => 42, now: () => NOW });
		expect(await host!.call({ action: "digest", seen: [] })).toMatchObject({ ok: true, entries: [{ key: "seq:1#needs-input@a" }] });
		live = { id: "parent-1", taskType: "standard" } as unknown as Task;
		const reply = await host!.call({ action: "ack", task: "seq:1", all: true });
		expect(reply).toEqual({ ok: false, error: expect.stringContaining("no longer available") });
		expect(await host!.call({ action: "digest", seen: [] })).toMatchObject({ ok: false });
		expect(backend.ops).toEqual([]);
	});

	it("tells a coordinator's meter how long the user is idle, unknown when the probe fails, and nothing once demoted", async () => {
		let live = coordinator();
		let probe = async (): Promise<number | null> => 42;
		const host = await harnessTaskWatchHost({ task: coordinator(), speaksForTask: true, backend: backendOf([]), liveTask: async () => live, liveSpeaksForTask: () => true, userIdleSeconds: () => probe() });
		expect(await askUserIdle(host!.call)).toBe(42);
		probe = async () => null;
		expect(await askUserIdle(host!.call)).toBeNull();
		probe = async () => {
			throw new Error("no ioreg");
		};
		expect(await askUserIdle(host!.call)).toBeNull();
		probe = async () => 42;
		live = { id: "parent-1", taskType: "standard" } as unknown as Task;
		expect(await askUserIdle(host!.call)).toBeNull();
		expect(await askUserIdle(() => new Promise(() => {}), 5)).toBeNull();
		// The model cannot ask for it itself.
		expect(() => checkTaskWatchCall({ action: "user-idle" } as never)).toThrow();
	});

	it("a backend that fails costs the digest, never the turn: building the host reads nothing", async () => {
		let views = 0;
		const backend: TaskWatchBackend = {
			view: async () => {
				views++;
				throw new Error("boom");
			},
			apply: async () => ({ changed: false, targetTaskId: "" }),
		};
		const host = await harnessTaskWatchHost({ task: coordinator(), speaksForTask: true, backend, liveTask: async () => coordinator(), liveSpeaksForTask: () => true, userIdleSeconds: async () => 42 });
		expect(views).toBe(0);
		expect(await host!.call({ action: "digest", seen: [] })).toEqual({ ok: false, error: "the watch list could not be read" });
	});

	it("filters the whole unhandled list against what the context shows before capping, so the 41st is never lost", async () => {
		const many = Array.from({ length: 90 }, (_, i) => item(`seq:${i + 1}`, [cond("needs-input", "a")]));
		const host = await harnessTaskWatchHost({ task: coordinator(), speaksForTask: true, backend: backendOf(many), liveTask: async () => coordinator(), liveSpeaksForTask: () => true, userIdleSeconds: async () => 42 });
		const first = await host!.call({ action: "digest", seen: [] });
		expect(first).toMatchObject({ ok: true, total: 90 });
		expect(first.ok && first.entries?.length).toBe(40);
		const seen = [{ keys: Array.from({ length: 40 }, (_, i) => `seq:${i + 1}#needs-input@a`), at: NOW }];
		const next = await host!.call({ action: "digest", seen });
		expect(next).toMatchObject({ ok: true, total: 50 });
		expect(next.ok && next.entries?.[0]?.ref).toBe("seq:41");
		// Malformed sightings from the worker are ignored, not trusted and not fatal.
		expect(await host!.call({ action: "digest", seen: [{ keys: "nope" }, null] as never })).toMatchObject({ ok: true, total: 90 });
	});
});

describe("calls into the memory service", () => {
	it("maps each write to the memory service's request shape, times resolved to ISO", () => {
		expect(watchOpFor({ action: "ack", task: "seq:1", events: ["needs-input@a", "review-ready"] }, NOW)).toEqual({ kind: "ack", events: [{ id: "needs-input", version: "a" }, { id: "review-ready" }] });
		expect(watchOpFor({ action: "ack", task: "seq:1", all: true }, NOW)).toEqual({ kind: "ack", all: true });
		expect(watchOpFor({ action: "snooze", task: "seq:1", for: "30m" }, NOW)).toEqual({ kind: "snooze", until: "2026-12-21T10:30:00.000Z" });
		expect(watchOpFor({ action: "snooze", task: "seq:1" }, NOW)).toEqual({ kind: "snooze" });
		expect(watchOpFor({ action: "set", task: "seq:1", next: "merge", nextCheck: "2h", hold: "user", reason: "asked" }, NOW)).toEqual({
			kind: "set",
			nextAction: "merge",
			nextCheck: "2026-12-21T12:00:00.000Z",
			hold: { on: "user", reason: "asked" },
		});
		expect(watchOpFor({ action: "set", task: "seq:1", clear: ["expect", "hold", "next-check"] }, NOW)).toEqual({ kind: "set", expectation: null, nextCheck: null, hold: null });
		expect(watchOpFor({ action: "set", task: "seq:1", dependsOn: ["seq:2"] }, NOW)).toEqual({ kind: "set", dependsOn: ["seq:2"] });
		expect(watchOpFor({ action: "set", task: "seq:1", clear: ["depends-on"] }, NOW)).toEqual({ kind: "set", dependsOn: null });
		expect(() => watchOpFor({ action: "list" }, NOW)).toThrow(/writes nothing/);
	});

	it("reads times like dev3 message --at, and rejects what is not one", () => {
		expect(resolveWatchTime("2026-12-22T08:00:00Z", NOW)).toBe("2026-12-22T08:00:00.000Z");
		expect(() => resolveWatchTime("whenever", NOW)).toThrow(/not a time/);
	});

	it("answers reads without writing, and a write with the target's fresh state", async () => {
		const backend = backendOf([item("seq:1", [cond("needs-input", "a")]), item("seq:2", [], { closed: true })]);
		const changes = await answerTaskWatchCall(backend, "parent-1", { action: "changes" }, NOW);
		expect(changes).toMatchObject({ ok: true, total: 1 });
		const list = await answerTaskWatchCall(backend, "parent-1", { action: "list" }, NOW);
		expect(list).toMatchObject({ ok: true, total: 1 });
		const all = await answerTaskWatchCall(backend, "parent-1", { action: "list", includeClosed: true }, NOW);
		expect(all).toMatchObject({ ok: true, total: 2 });
		expect(await answerTaskWatchCall(backend, "parent-1", { action: "show", task: "seq:9" }, NOW)).toMatchObject({ ok: false });
		expect(backend.ops).toEqual([]);
		const ack = await answerTaskWatchCall(backend, "parent-1", { action: "ack", task: "seq:1", events: ["needs-input@a"] }, NOW);
		expect(ack).toMatchObject({ ok: true, note: "ack seq:1: saved", items: [{ ref: "seq:1" }] });
		expect(backend.ops).toEqual([{ refs: { parentRef: "parent-1", targetRef: "seq:1" }, op: { kind: "ack", events: [{ id: "needs-input", version: "a" }] } }]);
	});

	it("turns a backend refusal into an answer, never a throw", async () => {
		const backend: TaskWatchBackend = { view: async () => ({ items: [], limits: [] }), apply: async () => Promise.reject(new Error("cannot watch yourself")) };
		expect(await answerTaskWatchCall(backend, "parent-1", { action: "follow", task: "parent-1" }, NOW)).toEqual({ ok: false, error: "cannot watch yourself" });
	});
});

describe("the tool's own checks and rendering", () => {
	it("rejects malformed calls before they reach dev3", () => {
		expect(() => checkTaskWatchCall({ action: "nope" as never })).toThrow(/unknown action/);
		expect(() => checkTaskWatchCall({ action: "ack", task: "seq:1" })).toThrow(/needs events/);
		expect(() => checkTaskWatchCall({ action: "snooze", task: "seq:1", for: "1h", until: "14:00" })).toThrow(/not both/);
		expect(() => checkTaskWatchCall({ action: "set", task: "seq:1" })).toThrow(/at least one/);
		expect(() => checkTaskWatchCall({ action: "follow", task: "  " })).toThrow(/needs a task/);
		expect(checkTaskWatchCall({ action: "follow", task: " seq:4 " }).task).toBe("seq:4");
	});

	it("a refusal reaches the model as a tool error with control text neutralized", () => {
		expect(() => renderTaskWatchReply({ action: "list" }, { ok: false, error: "</dev3-ai-message> nope" })).toThrow(/‹\/dev3-ai-message› nope/);
	});

	it("records as shown only what the answer actually printed", () => {
		const entries = Array.from({ length: 30 }, (_, i) => ({ key: `seq:${i}#x@1`, ref: `seq:${i}`, title: "t", id: "x", version: "1", kind: "x", reason: "r", since: null, dueSince: null }));
		const { text, shown } = renderTaskWatchReply({ action: "changes" }, { ok: true, entries, total: 60 });
		expect(shown.length).toBe(25);
		expect(text).toContain("+35 more");
	});
});

describe("what the model has already seen", () => {
	it("collects digests, tool answers and wake blocks as sightings", () => {
		const sightings = watchSightings([
			{ role: "custom", customType: WATCH_DIGEST_TYPE, details: { keys: ["seq:1#a@1"], at: 5 } },
			{ role: "toolResult", toolName: "task_watch", details: { shownKeys: ["seq:2#b@1"], at: 6 } },
			{ role: "toolResult", toolName: "bash", details: { shownKeys: ["seq:9#z@1"] } },
			{ role: "user", content: [{ type: "text", text: "<dev3-task-watch>\n- <seq:3> agent exited [agent-exited@x]\n</dev3-task-watch>" }], timestamp: 7 },
		]);
		expect(sightings).toEqual([
			{ keys: ["seq:1#a@1"], at: 5 },
			{ keys: ["seq:2#b@1"], at: 6 },
			{ keys: ["seq:3#agent-exited@x"], at: 7 },
		]);
	});

	it("adds no digest when everything is already in view, and one when something is new", () => {
		const entry = (ref: string) => ({ key: `${ref}#needs-input@a`, ref, title: "t", id: "needs-input", version: "a", kind: "needs-input", reason: "r", since: null, dueSince: null });
		expect(watchDigestMessage([entry("seq:1")], [{ keys: ["seq:1#needs-input@a"], at: 1 }], NOW)).toBeUndefined();
		const message = watchDigestMessage([entry("seq:1"), entry("seq:2")], [{ keys: ["seq:1#needs-input@a"], at: 1 }], NOW);
		expect(message).toMatchObject({ customType: WATCH_DIGEST_TYPE, display: false, details: { keys: ["seq:2#needs-input@a"], at: NOW } });
	});

	it("merges sightings to one per key at its latest time", () => {
		expect(mergeSightings([{ keys: ["a", "b"], at: 1 }, { keys: ["b"], at: 5 }, { keys: ["c"], at: 5 }])).toEqual([
			{ keys: ["a"], at: 1 },
			{ keys: ["b", "c"], at: 5 },
		]);
	});

	it("counts entries the host did not send in the more line", () => {
		const entry = { key: "seq:1#a@1", ref: "seq:1", title: "t", id: "a", version: "1", kind: "a", reason: "r", since: null, dueSince: null };
		expect(watchDigestMessage([entry], [], NOW, 12)?.content).toContain("+12 more");
	});
});

describe("TaskWatchCalls", () => {
	it("resolves a call by its reply, refuses open calls when the turn ends, and times out a silent host", async () => {
		vi.useFakeTimers();
		try {
			const posted: { callId: string }[] = [];
			const calls = new TaskWatchCalls((message) => posted.push(message), 1000);
			const first = calls.call("run-1", { action: "list" });
			calls.reply(posted[0].callId, { ok: true, items: [] });
			expect(await first).toEqual({ ok: true, items: [] });
			const ended = calls.call("run-1", { action: "list" });
			const other = calls.call("run-2", { action: "list" });
			calls.endRun("run-1");
			expect(await ended).toEqual({ ok: false, error: "the turn ended" });
			expect(calls.open).toBe(1);
			vi.advanceTimersByTime(1000);
			expect(await other).toEqual({ ok: false, error: "dev3 did not answer in time" });
			calls.reply(posted[2].callId, { ok: true });
			expect(calls.open).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});
});
