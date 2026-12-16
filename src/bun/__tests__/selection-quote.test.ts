import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";
import {
	SELECTION_QUOTE_MAX_LINES,
	SELECTION_QUOTE_WINDOW_MS,
	createSelectionQuoteGesture,
	selectionQuoteLines,
} from "../../shared/selection-quote";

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

	it("turns blank lines into a bare marker and drops blank edges", () => {
		expect(selectionQuoteLines("\n\nfirst\n\n\nsecond\n\n")).toEqual(["> first\n", ">\n", ">\n", "> second\n"]);
	});

	it("removes the indentation every line shares, keeps the rest", () => {
		expect(selectionQuoteLines("  ⏺ Done.\n    nested\n  back")).toEqual(["> ⏺ Done.\n", ">   nested\n", "> back\n"]);
	});

	it("normalises CRLF and trailing spaces", () => {
		expect(selectionQuoteLines("a   \r\nb\t\r\n")).toEqual(["> a\n", "> b\n"]);
	});

	it("returns nothing for a whitespace-only selection", () => {
		expect(selectionQuoteLines(" \n\t\n")).toEqual([]);
	});

	it("caps a huge selection", () => {
		const text = Array.from({ length: SELECTION_QUOTE_MAX_LINES + 50 }, (_, i) => `line ${i}`).join("\n");
		expect(selectionQuoteLines(text)).toHaveLength(SELECTION_QUOTE_MAX_LINES);
	});
});

describe("createSelectionQuoteGesture", () => {
	it("claims the first copy after a Shift gesture, and only that one", () => {
		const gesture = createSelectionQuoteGesture();
		gesture.press(true);
		gesture.release(100);
		expect(gesture.claim(200)).toBe(true);
		expect(gesture.claim(210)).toBe(false);
	});

	it("never claims for a plain gesture", () => {
		const gesture = createSelectionQuoteGesture();
		gesture.press(false);
		gesture.release(100);
		expect(gesture.claim(110)).toBe(false);
	});

	it("claims a copy that lands while the button is still down", () => {
		const gesture = createSelectionQuoteGesture();
		gesture.press(true);
		expect(gesture.claim(10_000)).toBe(true);
	});

	it("expires once the window after the release closes", () => {
		const gesture = createSelectionQuoteGesture();
		gesture.press(true);
		gesture.release(100);
		expect(gesture.claim(100 + SELECTION_QUOTE_WINDOW_MS + 1)).toBe(false);
	});

	it("a later plain press disarms a pending Shift gesture", () => {
		const gesture = createSelectionQuoteGesture();
		gesture.press(true);
		gesture.release(100);
		gesture.press(false);
		expect(gesture.claim(150)).toBe(false);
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
		expect(mocks.selectPane).toHaveBeenCalledWith("%7", expect.objectContaining({ socket: "dev3" }));
	});

	it("leaves copy mode on the target pane and retries once when the pane is scrolled up", async () => {
		mocks.sendKeysGuarded.mockResolvedValueOnce({ sent: false, inMode: true });

		const result = await quoteSelectionIntoAgentPane(task, "alpha");

		expect(mocks.exitCopyMode).toHaveBeenCalledWith("%7", expect.objectContaining({ socket: "dev3" }));
		expect(mocks.sendKeysGuarded).toHaveBeenCalledTimes(2);
		expect(result.delivered).toBe(true);
	});

	it("splits a long quote into several guarded sends", async () => {
		const text = Array.from({ length: 120 }, (_, i) => `l${i}`).join("\n");

		await quoteSelectionIntoAgentPane(task, text);

		const sizes = mocks.sendKeysGuarded.mock.calls.map((call) => call[0].chunks.length);
		expect(sizes).toEqual([50, 50, 20]);
	});

	it("reports no agent pane when nothing resolves", async () => {
		mocks.resolveHandoffPane.mockResolvedValue(null);
		expect(await quoteSelectionIntoAgentPane(task, "alpha")).toEqual({ delivered: false, reason: "no-agent-pane" });
		expect(mocks.sendKeysGuarded).not.toHaveBeenCalled();
	});

	it("sends nothing for an empty selection or a native task", async () => {
		expect(await quoteSelectionIntoAgentPane(task, "  \n")).toEqual({ delivered: false, reason: "empty" });
		mocks.backend.mockReturnValue("native");
		expect(await quoteSelectionIntoAgentPane(task, "alpha")).toEqual({ delivered: false, reason: "native-backend" });
		expect(mocks.sendKeysGuarded).not.toHaveBeenCalled();
	});

	it("reports a tmux failure instead of throwing", async () => {
		mocks.sendKeysGuarded.mockRejectedValue(new Error("tmux gone"));
		expect(await quoteSelectionIntoAgentPane(task, "alpha")).toEqual({ delivered: false, reason: "failed" });
		expect(mocks.selectPane).not.toHaveBeenCalled();
	});
});
