import { act, render } from "@testing-library/react";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { markSeen, readLastSeen, resetLastSeenForTests, useLastSeenMarker, useReturnedFrom } from "../last-seen";
import { formatAway, sinceYouLeft } from "../since-you-left";

const user = (at: string, text = "go"): HarnessTranscriptMessage => ({ id: `u-${at}`, at, role: "user", text });
const reply = (at: string, blocks: Extract<HarnessTranscriptMessage, { role: "assistant" }>["blocks"]): HarnessTranscriptMessage => ({ id: `a-${at}`, at, role: "assistant", blocks });

describe("sinceYouLeft", () => {
	const since = "2026-12-18T10:00:00.000Z";

	it("counts only what came after the marker: replies, changed files once each, subagents and the last reply's first line", () => {
		const messages = [
			reply("2026-12-18T09:59:00.000Z", [{ kind: "tool", id: "old", name: "edit", args: { path: "old.ts" }, result: { text: "", isError: false } }]),
			user("2026-12-18T10:01:00.000Z"),
			reply("2026-12-18T10:02:00.000Z", [
				{ kind: "tool", id: "e1", name: "edit", args: { path: "src/a.ts" }, result: { text: "", isError: false } },
				{ kind: "tool", id: "e2", name: "write", args: { path: "src/a.ts" }, result: { text: "", isError: false } },
				{ kind: "tool", id: "e3", name: "edit", args: { path: "src/failed.ts" }, result: { text: "no match", isError: true } },
				{ kind: "tool", id: "s1", name: "subagent", args: { label: "scan logs" } },
				{ kind: "text", text: "\n  Found it.\nThe terminal holds the folder." },
			]),
			reply("2026-12-18T10:03:00.000Z", [{ kind: "tool", id: "r1", name: "read", args: { path: "src/b.ts" }, result: { text: "", isError: false } }, { kind: "text", text: "Fixed; tests pass." }]),
		];
		expect(sinceYouLeft(messages, since)).toEqual({ replies: 2, files: ["src/a.ts"], subagents: ["scan logs"], lastReply: "Fixed; tests pass." });
	});

	it("says nothing when no reply came after the marker", () => {
		expect(sinceYouLeft([reply("2026-12-18T09:00:00.000Z", [{ kind: "text", text: "old" }])], since)).toBeNull();
		expect(sinceYouLeft([user("2026-12-18T10:05:00.000Z")], since)).toBeNull();
	});

	it("shows a bidi override in a path, a label or the reply as its escape", () => {
		const rlo = "‮";
		const summary = sinceYouLeft([reply("2026-12-18T10:02:00.000Z", [
			{ kind: "tool", id: "w", name: "write", args: { path: `invoice${rlo}fdp.exe` }, result: { text: "", isError: false } },
			{ kind: "tool", id: "s", name: "subagent", args: { label: `a${rlo}b` } },
			{ kind: "text", text: `${rlo}esrever` },
		])], since);
		expect(JSON.stringify(summary)).not.toContain(rlo);
		expect(summary?.files).toEqual(["invoice⟨U+202E⟩fdp.exe"]);
	});

	it("names the time away in minutes, then hours, then days", () => {
		expect(formatAway(20_000, "en")).toBe("1 min");
		expect(formatAway(14 * 60_000, "en")).toBe("14 min");
		expect(formatAway(3 * 3_600_000, "en")).toBe("3 hr");
		expect(formatAway(3 * 86_400_000, "en")).toBe("3 days");
	});
});

describe("last-seen marker", () => {
	function Probe({ taskId, mark = true }: { taskId: string; mark?: boolean }) {
		if (mark) useLastSeenMarker(taskId);
		return <span data-testid="since">{useReturnedFrom(taskId) ?? "none"}</span>;
	}

	beforeEach(() => {
		localStorage.clear();
		resetLastSeenForTests();
	});

	it("counts a visit from the time the user last left, and marks the time they leave again", () => {
		markSeen("t1", new Date("2026-12-18T10:00:00.000Z"));
		const view = render(<Probe taskId="t1" />);
		expect(view.getByTestId("since").textContent).toBe("2026-12-18T10:00:00.000Z");
		vi.useFakeTimers({ now: new Date("2026-12-18T11:00:00.000Z") });
		try {
			view.unmount();
		} finally {
			vi.useRealTimers();
		}
		expect(readLastSeen("t1")).toBe("2026-12-18T11:00:00.000Z");
	});

	it("has nothing to count from on a first visit", () => {
		const view = render(<Probe taskId="new" />);
		expect(view.getByTestId("since").textContent).toBe("none");
	});

	it("marks when the page is hidden and counts from there once it is shown again", () => {
		markSeen("t1", new Date("2026-12-18T09:00:00.000Z"));
		const view = render(<Probe taskId="t1" />);
		const state = vi.spyOn(document, "visibilityState", "get");
		try {
			vi.useFakeTimers({ now: new Date("2026-12-18T12:00:00.000Z") });
			state.mockReturnValue("hidden");
			act(() => void document.dispatchEvent(new Event("visibilitychange")));
			vi.useRealTimers();
			expect(readLastSeen("t1")).toBe("2026-12-18T12:00:00.000Z");
			expect(view.getByTestId("since").textContent).toBe("2026-12-18T09:00:00.000Z");
			state.mockReturnValue("visible");
			act(() => void document.dispatchEvent(new Event("visibilitychange")));
			expect(view.getByTestId("since").textContent).toBe("2026-12-18T12:00:00.000Z");
		} finally {
			vi.useRealTimers();
			state.mockRestore();
		}
	});
});
