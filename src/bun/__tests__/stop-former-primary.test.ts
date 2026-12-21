import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";
import * as data from "../data";
import { agentPidsUnder } from "../agent-graceful-exit";
import { isSameAgentProcess } from "../agent-process-signature";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { stopFormerPrimary } from "../stop-former-primary";

vi.mock("../data", () => ({ getProject: async () => ({ id: "p" }), getTask: vi.fn() }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: () => "tmux" }));
vi.mock("../main-agent", () => ({ canBeMainAgent: () => true, invalidateMainAgentChoices: vi.fn() }));
vi.mock("../agent-process-signature", () => ({ isSameAgentProcess: vi.fn() }));
vi.mock("../scheduled-message-author", () => ({
	readPaneAgentIdentity: async () => ({ ok: true, author: { paneId: "%1", agentProcess: "200@started" } }),
}));
vi.mock("../agent-graceful-exit", () => ({
	resolveAgentExitTargets: async () => [{ paneId: "%1", rootPid: 100 }],
	readAgentProcessEvidence: async () => ({}),
	agentPidsUnder: vi.fn(),
}));

describe("manual stop of a terminal after chat promotion", () => {
	const task = {
		id: "task", status: "in-progress", primaryChatId: "chat", harnessChats: [{ id: "chat" }],
		sessionState: { panes: [{ paneId: "%1", main: true, agentCmd: "claude", sessionId: "s" }] },
	} as unknown as Task;
	const stop = (paneId = "%1") => stopFormerPrimary("p", "task", paneId);
	beforeEach(() => {
		vi.spyOn(process, "kill").mockReturnValue(true);
		setOwnHarnessEnabled(true);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(agentPidsUnder).mockReturnValue([200]);
		vi.mocked(isSameAgentProcess).mockResolvedValue(true);
	});
	afterEach(() => {
		vi.restoreAllMocks();
		setOwnHarnessEnabled(false);
	});
	it("signals the verified agent child alone without sending input or closing the pane", async () => {
		await stop();
		expect(isSameAgentProcess).toHaveBeenCalledWith("200@started");
		expect(process.kill).toHaveBeenCalledExactlyOnceWith(200, "SIGTERM");
	});
	it("refuses another pane, stale or recycled processes, disabled chats and a terminal promoted during the probe", async () => {
		await expect(stop("%2")).rejects.toThrow("former terminal");
		vi.mocked(agentPidsUnder).mockReturnValueOnce([201]);
		await expect(stop()).rejects.toThrow("verify");
		vi.mocked(isSameAgentProcess).mockResolvedValueOnce(false);
		await expect(stop()).rejects.toThrow("changed");
		vi.mocked(data.getTask).mockResolvedValueOnce(task).mockResolvedValueOnce({ ...task, primaryChatId: null });
		await expect(stop()).rejects.toThrow("former terminal");
		setOwnHarnessEnabled(false);
		await expect(stop()).rejects.toThrow("former terminal");
		expect(process.kill).not.toHaveBeenCalled();
	});
});
