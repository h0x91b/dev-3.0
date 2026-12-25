import { expect, it, vi } from "vitest";

const journal = vi.hoisted(() => vi.fn());
vi.mock("../native-terminal-registry/journal-read", () => ({ readJournalTail: journal }));

import { nativeTaskPaneText } from "../native-task-panes";

// Bun has `self`; vitest runs on Node, and the Ghostty bundle resolves its embedded WASM against it.
vi.stubGlobal("self", { location: "http://localhost/" });

it("replays a pane's journal as the screen shows it: a line repainted in place counts once", async () => {
	journal.mockReturnValue(["one\r\ntwo\r\nPS> bun test\r\n", "running...\r\u001b[K\u001b[32m3 pass\u001b[0m\r\n"].map((text) => new TextEncoder().encode(text)));
	const text = await nativeTaskPaneText({ sessionId: "s", cols: 40, rows: 3 });
	expect(text.trimEnd()).toBe("one\ntwo\nPS> bun test\n3 pass");
});
