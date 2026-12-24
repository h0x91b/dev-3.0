import { describe, expect, it } from "vitest";
import { BALANCED_PROGRESS, HARNESS_PROGRESS_RULES, harnessProgressCadence, MAX_PROGRESS_REMINDERS } from "../../../shared/harness-progress";
import { LIMITS_ENTRY_TYPE, METER_WORDS, meterExtension, STAMP_ENTRY_TYPE, stampOf } from "../meter";
import { progressReminder, QuietClock, reminderDue, silenceOf, visibleUpdate } from "../progress";

type Entry = Parameters<typeof silenceOf>[0][number];
const TURN = 1_000;
const stamp = (progress?: string, turnAt = TURN): Entry => ({ type: "custom", customType: STAMP_ENTRY_TYPE, data: { text: "time", day: "2026-12-22", turnAt, ...(progress ? { progress } : {}) } });
const text = (value: string) => ({ type: "text", text: value });
const call = { type: "toolCall", id: "c", name: "bash", arguments: {} };
const reply = (content: unknown, stopReason = "toolUse"): Entry => ({ type: "message", message: { role: "assistant", stopReason, content } });
const result: Entry = { type: "message", message: { role: "toolResult", content: [text("output")] } };
const user: Entry = { type: "message", message: { role: "user", content: "and this too" } };
/** One model call that only works: its stamp, its message and the results of its calls. */
const batch = (calls = 1, progress?: string): Entry[] => [stamp(progress), reply([{ type: "thinking", thinking: "hm" }, ...Array.from({ length: calls }, () => call)]), ...Array.from({ length: calls }, () => result)];
const silence = (...branch: Entry[]) => silenceOf(branch, TURN, stampOf);

describe("what counts as an update the user saw", () => {
	it("is text the chat draws, prose or a card, beside tool calls too", () => {
		const said = (content: unknown, stopReason?: string) => visibleUpdate(reply(content, stopReason).message);
		expect(said([text("The parser is the culprit."), call])).toBe(true);
		expect(said([text('```dev3\n<div class="card">2 of 4 clips cut</div>\n```'), call])).toBe(true);
		expect(said([text("🎬"), call])).toBe(true);
		expect(said("Готово.")).toBe(true);
	});

	it("is not a thought, a tool call, or text that leaves no trace on screen", () => {
		const hidden = [[call], [{ type: "thinking", thinking: "long plan" }, call], ...["", " \n\t", "\u200b\u2060", "```dev3\n```", "~~~\n\n~~~", "[ref]: https://example.com \"note\"", "---"].map((value) => [text(value), call])];
		expect(hidden.map((content) => visibleUpdate(reply(content).message))).toEqual(hidden.map(() => false));
	});

	it("is not a reply that failed or was stopped, nor anything the user or a tool wrote", () => {
		expect(visibleUpdate(reply([text("half")], "error").message)).toBe(false);
		expect(visibleUpdate(reply([text("half")], "aborted").message)).toBe(false);
		expect([user, result].map((entry) => visibleUpdate(entry.message))).toEqual([false, false]);
	});
});

describe("the silence of a turn", () => {
	it("counts a batch once, however many calls it makes, and not what the user or a tool sends", () => {
		expect(silence(...batch(5), user, ...batch(1))).toMatchObject({ batches: 2, reminders: 0 });
	});

	it("starts over with an update, whose own calls are the first batch after it", () => {
		expect(silence(...batch(), ...batch(), stamp(), reply([text("Found it."), call]), result)).toEqual({ batches: 1, sinceReminder: 1, reminders: 0, owed: false });
	});

	it("leaves out an earlier turn, a stopped one too, and goes on after a restart of the same turn", () => {
		const earlier = [stamp(undefined, 5), reply([call]), result, stamp(undefined, 5), reply([call], "aborted")];
		expect(silence(...earlier).batches).toBe(0);
		expect(silence(...earlier, ...batch()).batches).toBe(1);
		expect(silence(...batch(), { type: "compaction" }, ...batch()).batches).toBe(2);
	});

	it("counts a reminder once the agent worked on past it, and owes one whose call failed", () => {
		expect(silence(...batch(), ...batch(1, "R"))).toEqual({ batches: 2, sinceReminder: 1, reminders: 1, owed: false });
		expect(silence(...batch(), stamp("R"), reply([], "error"))).toMatchObject({ reminders: 0, owed: true });
		expect(silence(...batch(), stamp("R"), reply([], "error"), stamp("R"), reply([call]), result)).toMatchObject({ reminders: 1, owed: false });
	});
});

describe("when a reminder is due", () => {
	const quiet = (over: Partial<ReturnType<typeof silence>>) => ({ batches: 1, sinceReminder: 1, reminders: 0, owed: false, ...over });
	const due = (over: Parameters<typeof quiet>[0], ms = 0) => reminderDue(quiet(over), ms, BALANCED_PROGRESS);

	it("comes after 6 batches or 75 seconds, whichever is first, and never before any work is done", () => {
		expect([due({ batches: 5, sinceReminder: 5 }, 74_999), due({ batches: 6, sinceReminder: 6 }), due({}, 75_000), due({ batches: 0, sinceReminder: 0 }, 900_000)]).toEqual([false, true, true, false]);
	});

	it("waits twice as long after each one ignored, and gives up after the last", () => {
		expect([due({ reminders: 1 }, 149_999), due({ reminders: 1 }, 150_000), due({ reminders: 2, sinceReminder: 23 }), due({ reminders: 2, sinceReminder: 24 })]).toEqual([false, true, false, true]);
		expect(due({ reminders: MAX_PROGRESS_REMINDERS, sinceReminder: 999 }, 9e9)).toBe(false);
	});
});

describe("the quiet clock", () => {
	it("stops while the user or the provider is waited for, overlapping waits included", () => {
		let now = 0;
		const clock = new QuietClock(() => now);
		now = 10;
		const first = clock.hold();
		const second = clock.hold();
		now = 500;
		first();
		first();
		now = 900;
		second();
		now = 905;
		expect(clock.read()).toEqual({ sinceUpdate: 15, sinceMark: 15 });
		clock.reminded();
		now = 910;
		expect(clock.read()).toEqual({ sinceUpdate: 20, sinceMark: 5 });
		clock.updated();
		expect(clock.read()).toEqual({ sinceUpdate: 0, sinceMark: 0 });
	});
});

describe("who gets working updates", () => {
	it("is an ordinary task on the user's own code, and no coordinator, review, audit or foreign code", () => {
		expect(harnessProgressCadence({})).toEqual({ batches: 6, ms: 75_000 });
		for (const taskType of ["coordinator", "pr-review", "board-cleanup"] as const) expect(harnessProgressCadence({ taskType })).toBeUndefined();
		expect(harnessProgressCadence({ foreignCode: true })).toBeUndefined();
	});
});

describe("the words", () => {
	it("stay small, and put the work before the update", () => {
		expect(HARNESS_PROGRESS_RULES.length).toBeLessThanOrEqual(1_900);
		for (const words of ["an update is optional", "Never stop or yield just to report", "a message without a tool call ends your turn", "next useful tool call in the same message", "skip it if it would interrupt", "Make no call just to carry an update", "ask for no reply or approval", "never let an update replace the work, its verification or the final answer"]) expect(HARNESS_PROGRESS_RULES).toContain(words);
		const line = progressReminder(1, "10m00s");
		expect(line.length).toBeLessThanOrEqual(400);
		for (const words of ["Optional, the work comes first", "next useful tool call in the same message", "skip it if it would interrupt", "never stop or yield just to report", "If the work is done, give the final answer"]) expect(line).toContain(words);
		expect(progressReminder(1, "10m00s")).toContain("10m00s and 1 tool batch.");
		expect(progressReminder(7, "2m05s")).toContain("7 tool batches.");
	});
});

describe("a line that already asks for a context cleanup", () => {
	it("tells the stamp so, and only then", async () => {
		type Handler = (event: { messages: unknown[] }, ctx: unknown) => Promise<unknown>;
		const cleaningAt = async (tokens: number) => {
			let handler: Handler | undefined;
			const seen: (boolean | undefined)[] = [];
			const limits = () => ({ soft: 0.8, compactsAt: 0.95 });
			meterExtension({ subscriptions: () => new Set(), limits, before: limits, stamp: async (_branch, _call, cleaning) => void seen.push(cleaning) })({ on: (_: string, fn: Handler) => (handler = fn), getAllTools: () => [] } as never);
			const messages = [{ role: "user", timestamp: 1, content: "go" }, { role: "assistant", timestamp: 2, stopReason: "toolUse", provider: "fake", model: "m", content: [], usage: { input: tokens, output: 0, totalTokens: tokens } }, { role: "toolResult", timestamp: 3, content: [] }];
			const branch = [{ type: "custom", id: "l", customType: LIMITS_ENTRY_TYPE, data: { ...limits(), repeat: true, words: METER_WORDS } }, ...messages.map((message) => ({ type: "message", id: `m${message.timestamp}`, message }))];
			await handler?.({ messages }, { model: { provider: "fake", id: "m", contextWindow: 100_000 }, sessionManager: { getBranch: () => branch } });
			return seen;
		};
		expect(await cleaningAt(90_000)).toEqual([true]);
		expect(await cleaningAt(10_000)).toEqual([false]);
	});
});
