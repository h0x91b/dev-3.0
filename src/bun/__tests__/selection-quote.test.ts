import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";
import { createSelectionQuoteGesture, selectionQuoteLines } from "../../shared/selection-quote";

const mocks = vi.hoisted(() => ({
	resolveHandoffPane: vi.fn(),
	pinTaskPane: vi.fn(),
	backend: vi.fn(() => "tmux"),
	sendKeysGuarded: vi.fn(),
	exitCopyMode: vi.fn(),
	selectPane: vi.fn(),
	selectWindow: vi.fn(),
}));

vi.mock("../agent-prompt", () => ({ resolveHandoffPane: mocks.resolveHandoffPane }));
vi.mock("../pane-input", () => ({ pinTaskPane: mocks.pinTaskPane }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: mocks.backend }));
vi.mock("../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	TMUX_AGENT_LIVE_OPTION: "@dev3_agent_live",
	tmux: {
		sendKeysGuarded: mocks.sendKeysGuarded,
		exitCopyMode: mocks.exitCopyMode,
		selectPane: mocks.selectPane,
		selectWindow: mocks.selectWindow,
	},
}));

import { quoteSelectionIntoAgentPane } from "../selection-quote";

describe("selectionQuoteLines", () => {
	it("quotes every line, one paste each, ending on a fresh line", () => {
		expect(selectionQuoteLines("first\nsecond")).toEqual(["> first\n", "> second\n"]);
	});

	// An app's OSC 52 payload could carry `ESC[201~`, which would close the bracketed paste
	// early and let the rest of the line through as typed input.
	it("strips control characters but keeps tabs", () => {
		expect(selectionQuoteLines("a\u001b[201~b\tc\u0007\u009bd\u007f")).toEqual(["> a[201~b\tcd\n"]);
	});
});

describe("createSelectionQuoteGesture", () => {
	it("claims the first copy after a Shift gesture, and only that one", () => {
		const gesture = createSelectionQuoteGesture();
		gesture.press(true, 0);
		gesture.release(100);
		expect(gesture.claim(200)).toBe(true);
		expect(gesture.claim(210)).toBe(false);
	});
});

describe("quoteSelectionIntoAgentPane", () => {
	const task = { id: "task-1234-abcd", tmuxSocket: "dev3" } as Task;

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.backend.mockReturnValue("tmux");
		mocks.resolveHandoffPane.mockResolvedValue("%7");
		mocks.pinTaskPane.mockResolvedValue({
			ok: true,
			incarnation: { backend: "tmux", taskId: task.id, paneId: "%7", sessionName: "dev3-task1234", serverToken: "tok-1" },
		});
		mocks.sendKeysGuarded.mockResolvedValue({ sent: true, inMode: false });
	});

	it("pastes each quote line separately into the agent pane, never a key, then focuses it", async () => {
		const result = await quoteSelectionIntoAgentPane(task, "alpha\nbeta");

		expect(result).toEqual({ delivered: true, paneId: "%7" });
		expect(mocks.sendKeysGuarded).toHaveBeenCalledTimes(1);
		const call = mocks.sendKeysGuarded.mock.calls[0]![0];
		expect(call).toMatchObject({ pane: "%7", serverToken: "tok-1", session: "dev3-task1234", socket: "dev3" });
		// Literal pastes only: an Enter key would submit the user's prompt.
		expect(call.chunks).toEqual([{ literal: "> alpha\n" }, { literal: "> beta\n" }]);
		// The live-agent requirement rides the same guard as the paste.
		expect(call.requirePaneFlag).toBe("@dev3_agent_live");
		expect(mocks.selectPane).toHaveBeenCalledWith("%7", expect.objectContaining({ socket: "dev3" }));
	});

	// The reviewer's repro: the agent exited, its keepShell pane now runs bash without bracketed
	// paste, and `> victim.txt was changed` + LF would truncate victim.txt.
	it("refuses a pane whose agent is not running, and sends nothing more", async () => {
		mocks.sendKeysGuarded.mockResolvedValue({ sent: false, inMode: false, refusedNoFlag: true });

		const result = await quoteSelectionIntoAgentPane(task, "victim.txt was changed\nother.txt too");

		expect(result).toEqual({ delivered: false, reason: "not-an-agent" });
		expect(mocks.sendKeysGuarded).toHaveBeenCalledTimes(1);
		expect(mocks.selectPane).not.toHaveBeenCalled();
	});

	it("reports a partial quote when a later batch is refused", async () => {
		mocks.sendKeysGuarded
			.mockResolvedValueOnce({ sent: true, inMode: false })
			.mockResolvedValueOnce({ sent: false, inMode: false, refusedNoFlag: true });
		const text = Array.from({ length: 120 }, (_, i) => `l${i}`).join("\n");

		expect(await quoteSelectionIntoAgentPane(task, text)).toEqual({ delivered: false, reason: "partial" });
		expect(mocks.sendKeysGuarded).toHaveBeenCalledTimes(2);
	});
});
