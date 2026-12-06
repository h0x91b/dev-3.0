import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleClaudeTurnEnded } from "../commands/claude-turn-ended";
import { sendRequest } from "../socket-client";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
const context = { taskId: "task", projectId: "project", socketPath: "/fixture/socket" };
beforeEach(() => { vi.mocked(sendRequest).mockReset(); });

describe("Claude normal turn/exit observation", () => {
	it.each(["Stop", "SessionEnd"])("reports %s from a native pane", async hook_event_name => {
		await handleClaudeTurnEnded(JSON.stringify({ hook_event_name, session_id: "session" }), context.socketPath, context, { DEV3_PANE_ID: "pane-1" });
		expect(sendRequest).toHaveBeenCalledWith(context.socketPath, "task.claudeTurnEnded", {
			taskId: "task", projectId: "project", sessionId: "session", paneId: "pane-1",
			...(hook_event_name === "SessionEnd" ? { sessionEnded: true } : {}),
		}, expect.anything());
	});
	it("forwards the generated primary Stop target to the atomic handler", async () => {
		await handleClaudeTurnEnded('{"hook_event_name":"Stop","session_id":"session"}', context.socketPath, context, { DEV3_PANE_ID: "pane-1" }, "review-by-ai");
		expect(sendRequest).toHaveBeenCalledWith(context.socketPath, "task.claudeTurnEnded", expect.objectContaining({ stopTarget: "review-by-ai" }), expect.anything());
	});
	it("ignores nested SDK sessions even when they inherit a tmux pane", async () => {
		await handleClaudeTurnEnded('{"hook_event_name":"Stop","session_id":"session"}', context.socketPath, context, { TMUX_PANE: "%1", CLAUDE_CODE_ENTRYPOINT: "sdk-cli" });
		expect(sendRequest).not.toHaveBeenCalled();
	});
	it("cleans up a nested SDK session on exit without changing pane observation", async () => {
		await handleClaudeTurnEnded('{"hook_event_name":"SessionEnd","session_id":"sdk"}', context.socketPath, context, { TMUX_PANE: "%1", CLAUDE_CODE_ENTRYPOINT: "sdk-cli" });
		expect(sendRequest).toHaveBeenCalledWith(context.socketPath, "task.claudeTurnEnded", {
			taskId: "task", projectId: "project", sessionId: "sdk", sessionEnded: true,
		}, expect.anything());
	});

	it("marks Stop from a paneless top-level background session", async () => {
		await handleClaudeTurnEnded('{"hook_event_name":"Stop","session_id":"bg"}', context.socketPath, context, { CLAUDE_CODE_ENTRYPOINT: "cli" }, "review-by-user");
		expect(sendRequest).toHaveBeenCalledWith(context.socketPath, "task.claudeTurnEnded", {
			taskId: "task", projectId: "project", sessionId: "bg", paneless: true, stopTarget: "review-by-user",
		}, expect.anything());
	});
	it.each([
		["a nested SDK session", { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }],
		["an unknown entrypoint", {}],
	])("ignores paneless Stop from %s", async (_, env) => {
		await handleClaudeTurnEnded('{"hook_event_name":"Stop","session_id":"session"}', context.socketPath, context, env, "review-by-user");
		expect(sendRequest).not.toHaveBeenCalled();
	});
	it("does not mark a background session's exit as paneless", async () => {
		await handleClaudeTurnEnded('{"hook_event_name":"SessionEnd","session_id":"bg"}', context.socketPath, context, { CLAUDE_CODE_ENTRYPOINT: "cli" });
		expect(sendRequest).toHaveBeenCalledWith(context.socketPath, "task.claudeTurnEnded", {
			taskId: "task", projectId: "project", sessionId: "bg", sessionEnded: true,
		}, expect.anything());
	});
	it.each([[{ DEV3_DEBUG: "1" }, 1], [{}, 0]] as const)("explains a skipped Stop only under DEV3_DEBUG (%o)", async (debugEnv, writes) => {
		const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			await handleClaudeTurnEnded('{"hook_event_name":"Stop","session_id":"session"}', context.socketPath, context, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli", ...debugEnv });
			expect(stderr).toHaveBeenCalledTimes(writes);
			if (writes) expect(String(stderr.mock.calls[0][0])).toContain("entrypoint sdk-cli");
		} finally {
			stderr.mockRestore();
		}
	});

	it("does not block Stop if the app is offline", async () => {
		vi.mocked(sendRequest).mockRejectedValue(new Error("offline"));
		await expect(handleClaudeTurnEnded('{"hook_event_name":"Stop","session_id":"session"}', context.socketPath, context, { TMUX_PANE: "%1" })).resolves.toBeUndefined();
	});
});
