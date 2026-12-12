import { describe, expect, it } from "vitest";
import { contextFilesFor, isInsideDir, projectSessionEvent, projectTrustFor } from "../turn";

describe("projectTrustFor", () => {
	it("is false by default: nobody is there to answer a trust prompt", () => {
		expect(projectTrustFor({ foreignCode: false })).toBe(false);
	});

	it("follows the account's saved decision for the user's own code", () => {
		expect(projectTrustFor({ foreignCode: false, projectTrusted: true })).toBe(true);
	});

	it("never trusts foreign code, whatever was saved", () => {
		expect(projectTrustFor({ foreignCode: true, projectTrusted: true })).toBe(false);
	});
});

describe("projectSessionEvent", () => {
	it("sends only the delta of a message_update, not the whole partial message", () => {
		const projected = projectSessionEvent({
			type: "message_update",
			message: { content: "x".repeat(10_000) },
			assistantMessageEvent: { type: "text_delta", delta: "hi", contentIndex: 0, partial: { content: "big" } },
		});
		expect(projected).toEqual({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: "hi", contentIndex: 0 },
		});
	});

	it("passes other events through as plain data", () => {
		expect(projectSessionEvent({ type: "agent_settled", aborted: false })).toEqual({ type: "agent_settled", aborted: false });
	});

	it("keeps the type of an event that cannot be serialised", () => {
		const cyclic: Record<string, unknown> = { type: "tool_execution_end" };
		cyclic.self = cyclic;
		expect(projectSessionEvent(cyclic as { type: string })).toEqual({ type: "tool_execution_end", unserializable: true });
	});
});

describe("contextFilesFor", () => {
	const files = [
		{ path: "/acct/agent/AGENTS.md" },
		{ path: "/home/u/AGENTS.md" },
		{ path: "/wt/task/AGENTS.md" },
		{ path: "/wt/task/sub/CLAUDE.md" },
		{ path: "/wt/task-sibling/AGENTS.md" },
	];

	it("drops only the worktree's own files for foreign code", () => {
		expect(contextFilesFor(files, "/wt/task", true).map((f) => f.path)).toEqual([
			"/acct/agent/AGENTS.md",
			"/home/u/AGENTS.md",
			"/wt/task-sibling/AGENTS.md",
		]);
	});

	it("keeps everything for the user's own code", () => {
		expect(contextFilesFor(files, "/wt/task", false)).toEqual(files);
	});

	it("isInsideDir does not mistake a sibling with a shared prefix for the dir", () => {
		expect(isInsideDir("/wt/task", "/wt/task")).toBe(true);
		expect(isInsideDir("/wt/task-sibling/x", "/wt/task")).toBe(false);
		expect(isInsideDir("/wt/..task/x", "/wt")).toBe(true);
	});
});
