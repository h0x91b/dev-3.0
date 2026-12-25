import { describe, expect, test } from "vitest";
import { parseClaudeSessionState, claudeSessionBecameIdle } from "../../shared/claude-session-state";

const record = {
	pid: 59796,
	sessionId: "fixture-session",
	cwd: "/fixture/work",
	startedAt: 1792952640962,
	kind: "interactive",
	entrypoint: "cli",
	status: "busy",
	statusUpdatedAt: 1792952642781,
};

function state(overrides: Record<string, unknown> = {}) {
	const parsed = parseClaudeSessionState({ ...record, ...overrides });
	if (!parsed) throw new Error("Invalid fixture");
	return parsed;
}

describe("Claude session state", () => {
	test("rejects malformed, noninteractive, SDK and unknown records", () => {
		for (const raw of [null, [], "{}", {},
			...[
				{ kind: "sdk" }, { entrypoint: "sdk" }, { kind: undefined },
				{ status: "working" }, { status: "exited" }, { status: undefined },
				{ pid: 0 }, { pid: 1.5 }, { pid: "123" },
				{ startedAt: NaN }, { startedAt: -1 }, { statusUpdatedAt: Infinity },
				{ statusUpdatedAt: undefined }, { sessionId: "" }, { cwd: "" },
			].map((override) => ({ ...record, ...override })),
		]) expect(parseClaudeSessionState(raw)).toBeNull();
	});

	test("rejects process or session replacement and changed workspace", () => {
		for (const replacement of [{ pid: 2 }, { sessionId: "other" }, { startedAt: record.startedAt + 1 }, { cwd: "/other" }]) {
			expect(claudeSessionBecameIdle(state(), state({ ...replacement, status: "idle", statusUpdatedAt: record.statusUpdatedAt + 2 }))).toBe(false);
		}
	});
});
