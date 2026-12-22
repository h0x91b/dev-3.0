import { describe, expect, it } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { type HarnessHistoryPage, MAX_WINDOW_CHARS, MAX_WINDOW_MESSAGES, MAX_WINDOW_ROWS } from "../../../shared/harness-history";
import { type ChatTail, type ChatWindow, fitWindow, openWindow, rowCount, windowAround, withPage, withTail } from "../chat-window";

const NO_RUNS = { starts: {}, stats: {} };
const say = (n: number, text = `m${n}`): HarnessTranscriptMessage => ({ id: `m${n}`, role: "user", text, at: `t${String(n).padStart(6, "0")}` });
const call = (n: number): HarnessTranscriptMessage => ({ id: `m${n}`, role: "assistant", blocks: [{ kind: "tool", id: `c${n}`, name: "bash", args: {}, result: { text: "ok", isError: false } }], at: `t${String(n).padStart(6, "0")}` });

type Page = Extract<HarnessHistoryPage, { status: "ok" }>;
/** A whole stored chat, paged as the host pages it. */
function host(all: HarnessTranscriptMessage[]) {
	const slice = (from: number, to: number): Page => ({ status: "ok", messages: all.slice(Math.max(0, from), to), hasOlder: from > 0, hasNewer: to < all.length, runs: NO_RUNS });
	const at = (id: string) => all.findIndex((message) => message.id === id);
	return {
		tail: (limit = 50): ChatTail => ({ sessionId: "s", messages: all.slice(-limit), truncated: all.length > limit, runs: NO_RUNS }),
		before: (id: string, limit: number) => slice(at(id) - limit, at(id)),
		after: (id: string, limit: number) => slice(at(id) + 1, at(id) + 1 + limit),
		around: (id: string, half: number) => slice(at(id) - half, at(id) + half),
	};
}

const ids = (window: ChatWindow) => window.messages.map((message) => message.id);
const isContiguous = (window: ChatWindow) => window.messages.every((message, index, all) => index === 0 || Number(message.id.slice(1)) === Number(all[index - 1].id.slice(1)) + 1);
const edge = (window: ChatWindow, side: "older" | "newer") => window.messages[side === "older" ? 0 : window.messages.length - 1].id;
/** One page towards `side` with only the message at that end on screen. */
const step = (chat: ReturnType<typeof host>, window: ChatWindow, side: "older" | "newer", limit = 20) => {
	const id = edge(window, side);
	return fitWindow(withPage(window, side, side === "older" ? chat.before(id, limit) : chat.after(id, limit), chat.tail()), 0, { first: id, last: id }, side === "older" ? "newer" : "older");
};

describe("chat window", () => {
	it("walks a chat of ten thousand messages to its first and back, never past its limit, with nothing missed", () => {
		const chat = host(Array.from({ length: 10_000 }, (_, n) => say(n)));
		let window = openWindow(chat.tail());
		const seen = new Set(ids(window));
		const walk = (side: "older" | "newer") => {
			let pages = 0;
			while (side === "older" ? window.hasOlder : window.hasNewer) {
				window = step(chat, window, side);
				expect(window.messages.length).toBeLessThanOrEqual(MAX_WINDOW_ROWS);
				if (!isContiguous(window)) throw new Error(`a gap after page ${pages}`);
				for (const id of ids(window)) seen.add(id);
				if (++pages > 1000) throw new Error("never ends");
			}
		};
		walk("older");
		expect(window.messages[0].id).toBe("m0");
		expect(window).toMatchObject({ hasOlder: false, hasNewer: true });
		expect(seen.size).toBe(10_000);
		walk("newer");
		expect(edge(window, "newer")).toBe("m9999");
		expect(window.hasNewer).toBe(false);
	});

	it("passes a folded step of thousands of calls, one row that is never let go of, in both directions", () => {
		const chat = host([say(0), ...Array.from({ length: 3000 }, (_, n) => call(n + 1)), ...Array.from({ length: 60 }, (_, n) => say(n + 3001))]);
		let window = openWindow(chat.tail());
		const walk = (side: "older" | "newer") => {
			for (let pages = 0; side === "older" ? window.hasOlder : window.hasNewer; pages++) {
				if (pages > 100) throw new Error("stuck");
				const at = edge(window, side);
				window = step(chat, window, side, 100);
				expect(edge(window, side)).not.toBe(at);
				expect(window.messages.length).toBeLessThanOrEqual(MAX_WINDOW_MESSAGES);
				expect(rowCount(window)).toBeLessThanOrEqual(MAX_WINDOW_ROWS);
				expect(isContiguous(window)).toBe(true);
			}
		};
		walk("older");
		expect(window.messages[0].id).toBe("m0");
		walk("newer");
		expect(edge(window, "newer")).toBe("m3060");
	});

	it("slides along a folded step too long for it even with the text beside that step on screen", () => {
		const chat = host([...Array.from({ length: 5 }, (_, n) => say(n)), ...Array.from({ length: 600 }, (_, n) => call(n + 5)), ...Array.from({ length: 5 }, (_, n) => say(n + 605))]);
		let window: ChatWindow = { ...openWindow(chat.tail(205)) };
		// The step's row and all the text after it are on screen.
		for (let pages = 0; window.hasOlder; pages++) {
			if (pages > 20) throw new Error("stuck");
			const at = edge(window, "older");
			const page = chat.before(at, 100);
			const lastCall = window.messages.filter((message) => message.role === "assistant").pop()!.id;
			window = fitWindow(withPage(window, "older", page, chat.tail()), 0, { first: lastCall, last: edge(window, "newer") }, "newer", page.messages.length);
			expect(edge(window, "older")).not.toBe(at);
			expect(window.messages.length).toBeLessThanOrEqual(MAX_WINDOW_MESSAGES);
			expect(isContiguous(window)).toBe(true);
		}
		expect(edge(window, "older")).toBe("m0");
	});

	it("lets one more message in beside a single one too long for the text limit, and keeps it", () => {
		const chat = host([say(0), say(1), say(2, "x".repeat(MAX_WINDOW_CHARS + 1))]);
		const window = openWindow(chat.tail(1));
		const fitted = fitWindow(withPage(window, "older", chat.before("m2", 20), chat.tail()), 0, { first: "m2", last: "m2" }, "newer", 2);
		expect(ids(fitted)).toEqual(["m1", "m2"]);
	});

	it("gives the running turn's rows their place out of the same limit", () => {
		const window = openWindow(host(Array.from({ length: 80 }, (_, n) => say(n))).tail(50));
		const fitted = fitWindow(window, 12, null, "older");
		expect(rowCount(fitted) + 12).toBe(MAX_WINDOW_ROWS);
		expect(edge(fitted, "newer")).toBe("m79");
		expect(fitted.hasOlder).toBe(true);
	});

	it("never takes what is on screen for the text limit, however long it is", () => {
		const chat = host([say(0), say(1, "x".repeat(MAX_WINDOW_CHARS + 1)), say(2), say(3)]);
		const fitted = fitWindow(openWindow(chat.tail()), 0, { first: "m1", last: "m2" }, "older");
		expect(ids(fitted)).toEqual(["m1", "m2"]);
	});

	it("follows new messages at the end, and leaves a window deep in the history alone", () => {
		const all = Array.from({ length: 200 }, (_, n) => say(n));
		const before = host(all.slice(0, 198));
		const after = host(all);
		expect(edge(withTail(openWindow(before.tail()), after.tail(), true), "newer")).toBe("m199");
		const deep = windowAround(before.around("m50", 15), before.tail());
		expect(ids(withTail(deep, after.tail(), false))).toEqual(ids(deep));
		expect(withTail(deep, after.tail(), false).hasNewer).toBe(true);
	});

	it("keeps older pages in front when the tail is read again, and what an edit cut goes", () => {
		const chat = host(Array.from({ length: 100 }, (_, n) => say(n)));
		const wide = withPage(openWindow(chat.tail(20)), "older", chat.before("m80", 20), chat.tail(20));
		const edited: ChatTail = { ...chat.tail(), messages: [say(80), say(81), say(200)] };
		expect(ids(withTail(wide, edited, true))).toEqual([...Array.from({ length: 22 }, (_, n) => `m${n + 60}`), "m200"]);
	});

	it("opens anew after a restart, and when more was stored than the two reads share", () => {
		const old = openWindow(host([say(0), say(1)]).tail());
		const later: ChatTail = { sessionId: "s", messages: [say(500)], truncated: true, runs: NO_RUNS };
		expect(ids(withTail(old, { ...later, sessionId: "s2" }, false))).toEqual(["m500"]);
		expect(ids(withTail(old, later, true))).toEqual(["m500"]);
		expect(withTail(old, later, false)).toMatchObject({ messages: old.messages, hasNewer: true });
	});

	it("ends at the newest message the view knows: a running turn's later ones are on screen as it streams", () => {
		const chat = host(Array.from({ length: 100 }, (_, n) => say(n)));
		const tail: ChatTail = { ...chat.tail(), messages: Array.from({ length: 50 }, (_, n) => say(n + 45)) };
		const window = withPage(windowAround(chat.around("m70", 10), tail), "newer", chat.after("m79", 20), tail);
		expect(edge(window, "newer")).toBe("m94");
		expect(window.hasNewer).toBe(false);
	});

	it("remembers only the runs that wrote what it holds, and the start that ends the last of them", () => {
		const messages = Array.from({ length: 100 }, (_, n) => say(n));
		const starts = Object.fromEntries(Array.from({ length: 10 }, (_, run) => [`run-${run}`, `t${String(run * 10).padStart(6, "0")}`]));
		const window: ChatWindow = { sessionId: "s", messages, hasOlder: false, hasNewer: false, runs: { starts, stats: { "run-0": {} as never, "run-5": {} as never } } };
		const fitted = fitWindow(window, 0, { first: "m0", last: "m0" }, "newer");
		expect(ids(fitted)).toHaveLength(50);
		expect(Object.keys(fitted.runs.starts)).toEqual(["run-0", "run-1", "run-2", "run-3", "run-4", "run-5"]);
	});
});
