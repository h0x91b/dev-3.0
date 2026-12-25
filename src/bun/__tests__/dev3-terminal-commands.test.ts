import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ hasSession: vi.fn(async () => true), listPanes: vi.fn(), runProbeText: vi.fn() }));
vi.mock("../tmux", async (original) => ({ ...(await original<typeof import("../tmux")>()), tmux: { hasSession: mocks.hasSession, listPanes: mocks.listPanes } }));
vi.mock("../probe-spawn", () => ({ runProbeText: mocks.runProbeText }));

import { terminalCommands } from "../dev3-terminal-commands";

describe("what still runs in a dev3 task's terminal", () => {
	const shell = { id: "t1", agentId: "builtin-dev3", sessionState: { panes: [{ paneId: "%5" }] }, userTerminal: { backend: "tmux", openedAt: "x" } } as never;
	const pane = (paneId: string, windowId: string, panePid: number, currentCommand: string, agent = false) => ({ paneId, windowId, panePid, currentCommand, agent });
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.hasSession.mockResolvedValue(true);
	});

	it("names the user's commands in full and leaves the agents' panes out, by record and by tag", async () => {
		mocks.listPanes.mockResolvedValue([pane("%5", "@1", 5, "claude"), pane("%6", "@1", 6, "codex", true), pane("%7", "@2", 7, "zsh"), pane("%8", "@3", 8, "bun")]);
		mocks.runProbeText.mockImplementation(async (args: string[]) => (args[2].startsWith("pid=,pgid=") ? "7 7 7\n8 8 80\n" : "80 /opt/homebrew/bin/bun test --watch\n"));
		expect(await terminalCommands(shell)).toEqual(["bun test --watch"]);
		expect(mocks.runProbeText.mock.calls[0][0].at(-1)).toBe("7,8");
		expect(await terminalCommands(shell, "@2")).toEqual([]);
		expect(await terminalCommands(shell, "@1")).toBeUndefined();
	});

	it("tells idle, unknown and no terminal apart", async () => {
		mocks.listPanes.mockResolvedValue([pane("%7", "@2", 7, "zsh")]);
		mocks.runProbeText.mockResolvedValue("7 7 7\n");
		expect(await terminalCommands(shell)).toEqual([]);
		mocks.runProbeText.mockResolvedValue("");
		expect(await terminalCommands(shell)).toBeNull();
		mocks.hasSession.mockResolvedValue(false);
		expect(await terminalCommands(shell)).toBeUndefined();
	});
});
