import { beforeEach, describe, expect, it, vi } from "vitest";
import { PermissionRegistry, type PermissionRequestInput } from "../registry";

let now = 1_000;
let registry: PermissionRegistry;
const request = (over: Partial<PermissionRequestInput> = {}): PermissionRequestInput => ({
	id: "r1", projectId: "p", taskId: "t", sessionId: "s", agentId: null, harness: "claude", toolName: "Bash", toolInput: { command: "ls" }, inputDigest: "d1",
	paneId: "%1", since: "2026-12-24T10:00:00Z", menuHidden: false, until: 600_000, ...over,
});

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

it("a reconnected hook opens its request again, and the old connection's end no longer touches it", () => {
	const old = new AbortController();
	void registry.wait(request(), old.signal);
	void registry.wait(request());
	old.abort();
	expect(registry.get("r1")?.outcome).toBeNull();
	expect(registry.answer("r1", "allow")).toBe(true);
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
