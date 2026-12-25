/**
 * Rendering and selection rules of `dev3 peek` — pure functions, no mocks.
 * Lives under the bun config because the shared/ tree has no test project.
 */
import { describe, it, expect } from "vitest";
import { dropFaintText, renderTaskPeek, stripTerminalEscapes, type PeekPane, type TaskPeekSnapshot } from "../../shared/task-peek";

const NOW = new Date("2026-08-04T10:00:30.000Z");

function pane(extra: Partial<PeekPane> = {}): PeekPane {
	return {
		index: 1,
		paneId: "%1",
		label: "claude",
		alive: true,
		focused: true,
		lastOutputAt: "2026-08-04T10:00:27.000Z",
		lastOutputAgeMs: 3_000,
		granularity: "pane",
		...extra,
	};
}

function snapshot(extra: Partial<TaskPeekSnapshot> = {}): TaskPeekSnapshot {
	return {
		taskId: "aaaaaaaa-0000-0000-0000-000000000001",
		seq: 42,
		title: "Fix auth race",
		status: "in-progress",
		backend: "native",
		observedAt: "2026-08-04T10:00:30.000Z",
		sessionPresent: true,
		unavailable: null,
		panes: [pane()],
		tail: { paneIndex: 1, paneId: "%1", lines: 2, text: "running tests\nall good" },
		...extra,
	};
}

describe("renderTaskPeek", () => {
	it("opens with the task header, prints one line per pane, names the tail's pane, and says nothing of windows for per-pane backends", () => {
		const out = renderTaskPeek(
			snapshot({
				panes: [
					pane(),
					pane({ index: 2, paneId: "%2", label: "bun", focused: false, lastOutputAt: "2026-08-04T09:59:30.000Z" }),
				],
			}),
			NOW,
		);

		expect(out.split("\n")[0]).toBe("<seq:42> · Fix auth race · in-progress · backend=native · 2 panes");
		expect(out).toContain("pane 1  claude  alive, focused  last output 3s ago");
		expect(out).toContain("pane 2  bun  alive  last output 1m ago");
		expect(out).toContain("--- pane 1 (%1), last 2 lines ---");
		expect(out.trimEnd().endsWith("all good")).toBe(true);
		expect(out).not.toContain("window");
		// No seq: a short task id stands in.
		expect(renderTaskPeek(snapshot({ seq: null }), NOW).startsWith("Task aaaaaaaa ·")).toBe(true);
	});
});

describe("dropFaintText", () => {
	it("drops the ghost after Claude's `❯` and Codex's `›` prompt glyphs, keeps typed text and every row's newline", () => {
		// Empty input box: a live prompt, then a faint ghost of a past message.
		expect(stripTerminalEscapes(dropFaintText("\u001b[39m❯ \u001b[2mpush it and open the PR\u001b[0m"))).toBe("❯ ");
		// The glyph survives even though the whole line is faint; the placeholder goes.
		expect(stripTerminalEscapes(dropFaintText("\u001b[2m› Ask Codex to do anything\u001b[0m"))).toBe("›");
		expect(stripTerminalEscapes(dropFaintText("❯ do the thing"))).toBe("❯ do the thing");
		const text = "running tests\n\u001b[39m❯ \u001b[2mghost\u001b[0m\nall good";
		expect(stripTerminalEscapes(dropFaintText(text))).toBe("running tests\n❯ \nall good");
	});
});

