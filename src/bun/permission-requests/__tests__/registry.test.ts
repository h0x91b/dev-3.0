import { beforeEach, describe, expect, it, vi } from "vitest";
import { PermissionRegistry, type PermissionRequestInput } from "../registry";

let now = 1_000;
let registry: PermissionRegistry;
const request = (over: Partial<PermissionRequestInput> = {}): PermissionRequestInput => ({
	id: "r1", projectId: "p", taskId: "t", sessionId: "s", agentId: null, agent: "Claude Code", toolName: "Bash", toolInput: { command: "ls" }, inputDigest: "d1",
	paneId: "%1", since: "2026-12-24T10:00:00Z", menuHidden: false, until: 600_000, ...over,
});
const call = (over = {}) => ({ taskId: "t", sessionId: "s", agentId: null, toolName: "Bash", inputDigest: "d1", ...over });

beforeEach(() => {
	now = 1_000;
	registry = new PermissionRegistry(() => now);
});

describe("an answer", () => {
	it("goes to its own request only, once", async () => {
		const first = registry.wait(request());
		const second = registry.wait(request({ id: "r2", inputDigest: "d2" }));
		const settled = vi.fn();
		void second.then(settled);
		expect(registry.answer("r1", "allow")).toBe(true);
		expect(await first).toEqual({ decision: "allow" });
		expect(registry.answer("r1", "deny")).toBe(false);
		await Promise.resolve();
		expect(settled).not.toHaveBeenCalled();
		expect(registry.get("r1")?.outcome).toEqual({ kind: "allowed" });
	});

	it("reaches nothing once the hook is gone", () => {
		const hook = new AbortController();
		void registry.wait(request(), hook.signal);
		hook.abort();
		expect(registry.get("r1")?.outcome).toEqual({ kind: "gone" });
		expect(registry.answer("r1", "allow")).toBe(false);
	});

	it("given as the connection broke is repeated to the same request when it comes back", async () => {
		void registry.wait(request());
		registry.answer("r1", "deny");
		expect(await registry.wait(request())).toEqual({ decision: "deny" });
	});
});

it("tells a hook that ran out of time from one the agent stopped", () => {
	const hook = new AbortController();
	void registry.wait(request(), hook.signal);
	now = 599_500;
	hook.abort();
	expect(registry.get("r1")?.outcome).toEqual({ kind: "moved", reason: "timeout" });
});

it("a reconnected hook opens its request again, and the old connection's end no longer touches it", () => {
	const old = new AbortController();
	void registry.wait(request(), old.signal);
	void registry.wait(request());
	old.abort();
	expect(registry.get("r1")?.outcome).toBeNull();
	expect(registry.answer("r1", "allow")).toBe(true);
});

it("looking at the task brings back only the menus its terminal hides", async () => {
	const hidden = registry.wait(request({ id: "sub", agentId: "a", menuHidden: true }));
	void registry.wait(request());
	void registry.wait(request({ id: "other", taskId: "t2", menuHidden: true }));
	registry.taskInView("t");
	expect(await hidden).toEqual({ released: true });
	expect(registry.answer("sub", "allow")).toBe(false);
	expect(registry.open().map(({ id }) => id)).toEqual(["r1", "other"]);
});

describe("a finished call", () => {
	it("shows a Yes given in the terminal, and frees the hook that is still there", async () => {
		const waiting = registry.wait(request());
		registry.callFinished(call({ inputDigest: "other" }));
		registry.callFinished(call({ agentId: "a" }));
		expect(registry.get("r1")?.outcome).toBeNull();
		registry.callFinished(call());
		expect(await waiting).toEqual({ released: true });
		expect(registry.get("r1")?.outcome).toEqual({ kind: "answered-elsewhere" });
	});

	it("confirms an allowed one", () => {
		void registry.wait(request());
		registry.answer("r1", "allow");
		registry.callFinished(call());
		expect(registry.get("r1")?.outcome).toEqual({ kind: "allowed", ran: true });
	});
});

it("the main agent's stop leaves a background subagent's request waiting; the session's end does not", () => {
	void registry.wait(request());
	void registry.wait(request({ id: "sub", agentId: "a", menuHidden: true }));
	registry.agentStopped("t", "s", null);
	expect(registry.get("r1")?.outcome).toEqual({ kind: "gone" });
	expect(registry.awaitsAnswer("t", "s", "a")).toBe(true);
	registry.release("sub", { kind: "moved", reason: "timeout" });
	expect(registry.awaitsAnswer("t", "s", "a")).toBe(true);
	registry.agentStopped("t", "s", undefined);
	expect(registry.awaitsAnswer("t", "s", "a")).toBe(false);
});
