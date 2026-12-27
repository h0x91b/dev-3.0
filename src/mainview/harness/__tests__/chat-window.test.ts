import { describe, expect, it } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { type HarnessHistoryPage, MAX_WINDOW_ROWS } from "../../../shared/harness-history";
import { type ChatTail, type ChatWindow, fitWindow, openWindow, windowAround, withPage, withTail } from "../chat-window";

const NO_RUNS = { starts: {}, stats: {} };
const say = (n: number, text = `m${n}`): HarnessTranscriptMessage => ({ id: `m${n}`, role: "user", text, at: `t${String(n).padStart(6, "0")}` });

type Page = Extract<HarnessHistoryPage, { status: "ok" }>;
/** A whole stored chat, paged as the host pages it. */
function host(all: HarnessTranscriptMessage[]) {
	const slice = (from: number, to: number): Page => ({ status: "ok", messages: all.slice(Math.max(0, from), to), hasOlder: from > 0, hasNewer: to < all.length, older: Math.max(0, from), newer: Math.max(0, all.length - to), runs: NO_RUNS });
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
				// The room past each end is measured from these counts.
				expect((window.older ?? Number.NaN) + window.messages.length + window.newer).toBe(10_000);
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
});
