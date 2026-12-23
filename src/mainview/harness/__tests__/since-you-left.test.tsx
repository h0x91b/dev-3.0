import { act, render } from "@testing-library/react";
import { StrictMode } from "react";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { MAX_REMEMBERED, markSeen, readLastSeen, resetLastSeenForTests, useLastSeenMarker, useVisit } from "../last-seen";
import { firstProseLine, formatAway, sinceYouLeft } from "../since-you-left";

type Assistant = Extract<HarnessTranscriptMessage, { role: "assistant" }>;
const AT = "2026-12-18T10:00:00.000Z";
const user = (id: string, text = "go"): HarnessTranscriptMessage => ({ id, at: AT, role: "user", text });
const reply = (id: string, blocks: Assistant["blocks"], extra: Partial<Assistant> = {}): HarnessTranscriptMessage => ({ id, at: AT, role: "assistant", blocks, ...extra });
const edit = (id: string, path: string, isError = false) => ({ kind: "tool" as const, id, name: "edit", args: { path }, result: { text: "", isError } });
const text = (value: string) => ({ kind: "text" as const, text: value });
const loaded = (messages: HarnessTranscriptMessage[], truncated = false) => ({ messages, truncated });

describe("sinceYouLeft", () => {
	it("counts what came after the message the user left on, up to the newest one when they came back", () => {
		const messages = [
			reply("old", [edit("o", "old.ts"), text("Before you left.")]),
			user("u1"),
			reply("a2", [
				edit("e1", "src/a.ts"),
				{ kind: "tool", id: "e2", name: "write", args: { path: "src/a.ts" }, result: { text: "", isError: false } },
				edit("e3", "src/failed.ts", true),
				{ kind: "tool", id: "s1", name: "subagent", args: { label: "scan logs" } },
				text("\n  Found it.\nThe terminal holds the folder."),
			]),
			reply("a3", [{ kind: "tool", id: "r1", name: "read", args: { path: "src/b.ts" }, result: { text: "", isError: false } }, text("Fixed; tests pass.")]),
			reply("live", [edit("l", "watched.ts"), text("Watched live.")]),
		];
		expect(sinceYouLeft(loaded(messages), "old", "a3")).toEqual({ replies: 2, files: ["src/a.ts"], subagents: ["scan logs"], lastReply: "Fixed; tests pass.", partial: false });
	});

	it("names a subagent once whether it started, finished or did both while the user was away", () => {
		const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, priced: true, billing: "api" as const };
		const launch = (id: string, label: string) => ({ kind: "tool" as const, id, name: "subagent", args: { label }, result: { text: "started", isError: false, subagentStarted: { handle: id, subagentId: `run:${id}`, label, role: "worker" as const } } });
		const ended = (id: string, label: string): HarnessTranscriptMessage => ({ id: `m-${id}`, at: AT, role: "user", text: "", parts: [{ kind: "subagent", handle: id, toolCallId: id, answer: "ok", subagent: { subagentId: `run:${id}`, cardId: `run:${id}`, label, role: "worker", model: null, modelLabel: null, outcome: "settled", usage, durationMs: 1, notRun: 0 } }] });
		const messages = [reply("a0", [launch("s0", "before")]), reply("a1", [launch("s1", "scan"), launch("s2", "still at work")]), ended("s1", "scan"), ended("s0", "before"), reply("a2", [text("Done.")])];
		expect(sinceYouLeft(loaded(messages), "a0", "a2")).toMatchObject({ subagents: ["scan", "still at work", "before"] });
	});

	it("counts only messages that say something as replies: tool-only steps, stopped and failed turns are not", () => {
		const messages = [
			user("u0"),
			reply("tools", [edit("e1", "src/a.ts")]),
			reply("stopped", [], { stopped: true }),
			reply("failed", [], { error: "overloaded" }),
			reply("blank", [text("  \n ")]),
			reply("answer", [text("Done.")]),
		];
		expect(sinceYouLeft(loaded(messages), "u0", "answer")).toMatchObject({ replies: 1, files: ["src/a.ts"], lastReply: "Done." });
		expect(sinceYouLeft(loaded(messages), "u0", "failed")).toMatchObject({ replies: 0, files: ["src/a.ts"], lastReply: null });
	});

	it("says nothing when nothing came, or when the conversation was empty on arrival", () => {
		const messages = [reply("a1", [text("old")]), user("u2")];
		expect(sinceYouLeft(loaded(messages), "a1", "u2")).toBeNull();
		expect(sinceYouLeft(loaded(messages), "a1", "a1")).toBeNull();
		expect(sinceYouLeft(loaded(messages), null, null)).toBeNull();
		expect(sinceYouLeft(loaded(messages), "a1", "gone")).toBeNull();
	});

	it("counts every loaded message when where the user left is gone, and says so when older ones were cut", () => {
		const messages = [reply("a1", [text("One.")]), reply("a2", [text("Two.")])];
		expect(sinceYouLeft(loaded(messages, true), "scrolled-out", "a2")).toMatchObject({ replies: 2, partial: true });
		expect(sinceYouLeft(loaded(messages), "replaced", "a2")).toMatchObject({ replies: 2, partial: false });
		expect(sinceYouLeft(loaded(messages, true), null, "a2")).toMatchObject({ replies: 2, partial: false });
	});

	it("shows a bidi override in a path, a label or the reply as its escape", () => {
		const rlo = "‮";
		const summary = sinceYouLeft(loaded([reply("a", [
			{ kind: "tool", id: "w", name: "write", args: { path: `invoice${rlo}fdp.exe` }, result: { text: "", isError: false } },
			{ kind: "tool", id: "s", name: "subagent", args: { label: `a${rlo}b` } },
			text(`${rlo}esrever`),
		])]), null, "a");
		expect(JSON.stringify(summary)).not.toContain(rlo);
		expect(summary?.files).toEqual(["invoice⟨U+202E⟩fdp.exe"]);
	});

	it("takes a reply's first line of prose, past code fences and markdown markers", () => {
		expect(firstProseLine("```ts\nconst a = 1;\n```\nFixed the **leak** in `cleanup`.")).toBe("Fixed the leak in cleanup.");
		expect(firstProseLine("## Summary\nThe **setup** script changed.")).toBe("The setup script changed.");
		expect(firstProseLine("## Summary")).toBe("Summary");
		expect(firstProseLine("- first point")).toBe("first point");
		expect(firstProseLine("---\n***\nAfter the rule.")).toBe("After the rule.");
		expect(firstProseLine("```\nonly code\n```")).toBeNull();
	});

	it("names the time away in minutes, then hours, then days, never rounding up", () => {
		expect(formatAway(20_000, "en")).toBe("1 min");
		expect(formatAway(14 * 60_000, "en")).toBe("14 min");
		expect(formatAway(59 * 60_000 + 40_000, "en")).toBe("59 min");
		expect(formatAway(90 * 60_000, "en")).toBe("1 hr");
		expect(formatAway(3 * 3_600_000, "en")).toBe("3 hr");
		expect(formatAway(3 * 86_400_000, "en")).toBe("3 days");
	});
});

describe("last-seen marker", () => {
	function Probe({ taskId, newest }: { taskId: string; newest: string | null | undefined }) {
		useLastSeenMarker(taskId, newest);
		const visit = useVisit(taskId);
		return <span data-testid="visit">{visit ? JSON.stringify(visit) : "none"}</span>;
	}
	const visitOf = (view: ReturnType<typeof render>) => {
		const shown = view.getByTestId("visit").textContent ?? "none";
		return shown === "none" ? null : JSON.parse(shown);
	};
	const setVisibility = (value: DocumentVisibilityState) => {
		vi.spyOn(document, "visibilityState", "get").mockReturnValue(value);
		act(() => void document.dispatchEvent(new Event("visibilitychange")));
	};

	beforeEach(() => {
		localStorage.clear();
		resetLastSeenForTests();
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("counts a visit from where the user last left, and marks the newest message and the time when they leave", () => {
		markSeen("t1", "m1", 1_000);
		vi.useFakeTimers({ now: 5_000 });
		const view = render(<Probe taskId="t1" newest="m3" />);
		expect(visitOf(view)).toEqual({ from: { id: "m1", at: 1_000 }, until: "m3", arrivedAt: 5_000 });
		vi.setSystemTime(9_000);
		view.unmount();
		expect(readLastSeen("t1")).toEqual({ id: "m3", at: 9_000 });
	});

	it("bounds the visit by what was there once the conversation loaded, so messages watched live never count", () => {
		markSeen("t1", "m1", 1_000);
		const view = render(<Probe taskId="t1" newest={undefined} />);
		expect(visitOf(view).until).toBeUndefined();
		view.rerender(<Probe taskId="t1" newest="m2" />);
		view.rerender(<Probe taskId="t1" newest="m3" />);
		expect(visitOf(view).until).toBe("m2");
	});

	it("keeps the earlier marker when the user leaves before the conversation loaded", () => {
		markSeen("t1", "m1", 1_000);
		render(<Probe taskId="t1" newest={undefined} />).unmount();
		expect(readLastSeen("t1")).toEqual({ id: "m1", at: 1_000 });
	});

	it("has nothing to count from on a first visit", () => {
		const view = render(<Probe taskId="new" newest="m1" />);
		expect(visitOf(view).from).toBeNull();
	});

	it("keeps the visit through a glance away that missed nothing", () => {
		markSeen("t1", "m1", 1_000);
		vi.useFakeTimers({ now: 5_000 });
		const view = render(<Probe taskId="t1" newest="m2" />);
		vi.setSystemTime(7_000);
		setVisibility("hidden");
		expect(readLastSeen("t1")).toEqual({ id: "m2", at: 7_000 });
		vi.setSystemTime(9_000);
		setVisibility("visible");
		expect(visitOf(view)).toEqual({ from: { id: "m1", at: 1_000 }, until: "m2", arrivedAt: 5_000 });
	});

	it("starts a new visit from where the page was hidden when something came meanwhile", () => {
		markSeen("t1", "m1", 1_000);
		vi.useFakeTimers({ now: 5_000 });
		const view = render(<Probe taskId="t1" newest="m2" />);
		vi.setSystemTime(7_000);
		setVisibility("hidden");
		view.rerender(<Probe taskId="t1" newest="m4" />);
		vi.setSystemTime(60_000);
		setVisibility("visible");
		expect(visitOf(view)).toEqual({ from: { id: "m2", at: 7_000 }, until: "m4", arrivedAt: 60_000 });
	});

	it("marks on pagehide, when the window closes without hiding first", () => {
		vi.useFakeTimers({ now: 3_000 });
		render(<Probe taskId="t1" newest="m5" />);
		act(() => void window.dispatchEvent(new Event("pagehide")));
		expect(readLastSeen("t1")).toEqual({ id: "m5", at: 3_000 });
	});

	it("keeps the visit through StrictMode's second mount", () => {
		markSeen("t1", "m1", 1_000);
		const view = render(<StrictMode><Probe taskId="t1" newest="m3" /></StrictMode>);
		expect(visitOf(view).from).toEqual({ id: "m1", at: 1_000 });
	});

	it("ends the visit once the conversation is gone", async () => {
		const view = render(<Probe taskId="t1" newest="m1" />);
		const reader = render(<ReadOnly taskId="t1" />);
		expect(reader.getByTestId("reader").textContent).toBe("open");
		view.unmount();
		await act(async () => {});
		expect(reader.getByTestId("reader").textContent).toBe("none");
	});

	it("remembers the most recently left tasks only", () => {
		for (let i = 0; i <= MAX_REMEMBERED; i++) markSeen(`t${i}`, "m", i);
		expect(readLastSeen("t0")).toBeNull();
		expect(readLastSeen("t1")).not.toBeNull();
		markSeen("t1", "m", 999);
		markSeen("extra", "m", 1_000);
		expect(readLastSeen("t1")).not.toBeNull();
		expect(readLastSeen("t2")).toBeNull();
	});

	it("ignores a marker in an older shape", () => {
		localStorage.setItem("dev3-harness-last-seen", JSON.stringify({ t1: "2026-12-18T10:00:00.000Z" }));
		expect(readLastSeen("t1")).toBeNull();
	});
});

function ReadOnly({ taskId }: { taskId: string }) {
	const visit = useVisit(taskId);
	return <span data-testid="reader">{visit ? "open" : "none"}</span>;
}
