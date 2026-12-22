import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversation, HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { type HarnessHistoryPage, type HistoryAnchor, MAX_WINDOW_ROWS } from "../../../shared/harness-history";
import { type ChatView, useChatWindow } from "../useChatWindow";

const request = vi.hoisted(() => ({ getHarnessHistoryPage: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request } }));

const ROW = 100;
const VIEW = 400;
const TOTAL = 400;
const say = (n: number): HarnessTranscriptMessage => ({ id: `m${n}`, role: "user", text: `m${n}`, at: `t${String(n).padStart(6, "0")}` });
const all = Array.from({ length: TOTAL }, (_, n) => say(n));
const stored = (limit = 50) => ({ sessionId: "s", messages: all.slice(-limit), truncated: true, runStarts: {}, runStats: {} }) as unknown as HarnessConversation;

function pageOf({ sessionId, anchor, limit }: { sessionId: string; anchor: HistoryAnchor; limit: number }): HarnessHistoryPage {
	const id = "before" in anchor ? anchor.before : "after" in anchor ? anchor.after : anchor.around;
	const at = all.findIndex((message) => message.id === id);
	if (at < 0 || sessionId !== "s") return { status: "gone" };
	const [from, to] = "before" in anchor ? [at - limit, at] : "after" in anchor ? [at + 1, at + 1 + limit] : [at - limit / 2, at + limit / 2];
	return { status: "ok", messages: all.slice(Math.max(0, from), to), hasOlder: from > 0, hasNewer: to < TOTAL, runs: { starts: {}, stats: {} }, ...("around" in anchor ? { target: id } : {}) };
}

/** The hook over a column of equal rows: the view keeps its first row in place as the real scroll position does. */
function open(conversation = stored(), liveRows = 0) {
	const scroller = document.createElement("div");
	const stream = document.createElement("div");
	scroller.append(stream);
	let top = 0;
	let following = true;
	Object.defineProperties(scroller, {
		clientHeight: { value: VIEW },
		scrollHeight: { get: () => stream.children.length * ROW },
		scrollTop: { get: () => top, set: (value: number) => { top = value; } },
	});
	scroller.getBoundingClientRect = () => new DOMRect(0, 0, 100, VIEW);
	const bottom = () => Math.max(0, stream.children.length * ROW - VIEW);
	const draw = (messages: HarnessTranscriptMessage[]) => {
		const held = stream.children[Math.floor(top / ROW)]?.getAttribute("data-entry-id");
		stream.replaceChildren(...messages.map((message) => {
			const row = document.createElement("div");
			row.setAttribute("data-entry-id", message.id);
			row.getBoundingClientRect = () => new DOMRect(0, [...stream.children].indexOf(row) * ROW - top, 100, ROW);
			return row;
		}));
		const at = messages.findIndex((message) => message.id === held);
		top = following ? bottom() : at >= 0 ? at * ROW + (top % ROW) : top;
	};
	const centre = vi.fn((place: Range | Element) => {
		following = false;
		top = Math.max(0, [...stream.children].indexOf(place as Element) * ROW - (VIEW - ROW) / 2);
	});
	const view = { current: { isFollowing: () => following, centre, scroller: () => scroller, stream: () => stream, jumpToLatest: () => { following = true; top = bottom(); } } as ChatView };
	const refreshTail = vi.fn(async () => {});
	const hook = renderHook(({ conversation: read, liveRows: taken }) => {
		const paging = useChatWindow({ projectId: "p", taskId: "t", conversation: read, liveRows: taken, refreshTail, view, openStep: vi.fn() });
		const drawn = paging.window?.messages.map((message) => message.id).join();
		if (paging.window && drawn !== [...stream.children].map((row) => row.getAttribute("data-entry-id")).join()) draw(paging.window.messages);
		return paging;
	}, { initialProps: { conversation, liveRows } });
	const scroll = async (to: number) => {
		await act(async () => {
			const up = to < top;
			top = Math.max(0, Math.min(to, bottom()));
			following = false;
			hook.result.current.onMove(up ? "up" : "down");
		});
	};
	const ids = () => hook.result.current.window!.messages.map((message) => message.id);
	/** The answer comes after a commit, which `act` makes only once its callback is done. */
	const reveal = async (entryId: string, sessionId = "s") => {
		let result!: Promise<string>;
		await act(async () => { result = hook.result.current.nav.reveal({ sessionId, entryId }); });
		return result;
	};
	return { ...hook, reveal, scroll, ids, lastId: () => ids()[ids().length - 1], centre, refreshTail, topId: () => stream.children[Math.floor(top / ROW)]?.getAttribute("data-entry-id") };
}

beforeEach(() => {
	request.getHarnessHistoryPage.mockReset().mockImplementation(async (params) => pageOf(params));
});

describe("useChatWindow", () => {
	it("loads older messages near the top, keeps the reader's line and lets go of the newest", async () => {
		const chat = open();
		await chat.scroll(300);
		await waitFor(() => expect(chat.ids()[0]).toBe("m330"));
		expect(chat.ids()).toHaveLength(MAX_WINDOW_ROWS);
		expect(chat.topId()).toBe("m353");
		expect(chat.result.current.window).toMatchObject({ hasNewer: true });
		await chat.scroll(4700);
		await waitFor(() => expect(chat.lastId()).toBe("m399"));
		expect(chat.result.current.window).toMatchObject({ hasNewer: false });
	});

	it("asks for one page however many scroll events there are, and none in the middle", async () => {
		const chat = open();
		await chat.scroll(2000);
		expect(request.getHarnessHistoryPage).not.toHaveBeenCalled();
		let answer!: (page: HarnessHistoryPage) => void;
		request.getHarnessHistoryPage.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
		for (const top of [500, 400, 300, 200]) await chat.scroll(top);
		expect(request.getHarnessHistoryPage).toHaveBeenCalledTimes(1);
		expect(chat.result.current.edges.older).toBe("loading");
		await act(async () => answer({ status: "gone" }));
	});

	it("says a page failed, asks again only when told to, and goes on from there", async () => {
		request.getHarnessHistoryPage.mockRejectedValueOnce(new Error("offline"));
		const chat = open();
		await chat.scroll(300);
		await waitFor(() => expect(chat.result.current.edges.older).toBe("failed"));
		await chat.scroll(200);
		expect(request.getHarnessHistoryPage).toHaveBeenCalledTimes(1);
		await act(async () => chat.result.current.load("older"));
		expect(chat.result.current.edges.older).toBe("idle");
		expect(chat.ids()).toContain("m349");
	});

	it("drops a page that arrives after a jump to the latest", async () => {
		const chat = open();
		let answer!: (page: HarnessHistoryPage) => void;
		request.getHarnessHistoryPage.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
		await act(async () => { void chat.result.current.nav.reveal({ sessionId: "s", entryId: "m100" }); });
		act(() => chat.result.current.toLatest());
		await act(async () => answer(pageOf({ sessionId: "s", anchor: { around: "m100" }, limit: 40 })));
		expect(chat.lastId()).toBe("m399");
		expect(chat.centre).not.toHaveBeenCalled();
	});

	it.each([["in the newest rows", 3000, "m399"], ["with a slow older page on its way", 300, "m399"]])("goes to the newest once a sent message is in: read %s", async (_where, top, newest) => {
		const chat = open();
		let answer: ((page: HarnessHistoryPage) => void) | undefined;
		request.getHarnessHistoryPage.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
		await chat.scroll(top);
		const landed = chat.result.current.onSending();
		act(() => landed());
		expect(chat.topId()).toBe("m396");
		await act(async () => answer?.(pageOf({ sessionId: "s", anchor: { before: "m350" }, limit: 20 })));
		expect(chat.lastId()).toBe(newest);
		expect(chat.topId()).toBe("m396");
		expect(chat.ids().length).toBeLessThanOrEqual(MAX_WINDOW_ROWS);
	});

	it("goes to the newest from an older page once a sent message is in", async () => {
		const chat = open();
		await chat.reveal("m100");
		const landed = chat.result.current.onSending();
		act(() => landed());
		expect(chat.ids()).toEqual(all.slice(-50).map((message) => message.id));
		expect(chat.topId()).toBe("m396");
	});

	it("leaves the reader where they went while the send was on its way", async () => {
		const chat = open();
		await chat.scroll(3000);
		const scrolled = chat.result.current.onSending();
		await chat.scroll(2500);
		act(() => scrolled());
		expect(chat.topId()).toBe("m375");
		const searched = chat.result.current.onSending();
		await chat.reveal("m100");
		act(() => searched());
		expect(chat.ids()).toContain("m100");
	});

	it("reveals a message anywhere in the chat, and a jump returns to the newest", async () => {
		const chat = open();
		expect(await chat.reveal("m100")).toBe("shown");
		expect((chat.centre.mock.calls[0][0] as Element).getAttribute("data-entry-id")).toBe("m100");
		expect(chat.ids().length).toBeLessThanOrEqual(MAX_WINDOW_ROWS);
		act(() => chat.result.current.toLatest());
		expect(chat.ids()).toEqual(all.slice(-50).map((message) => message.id));
	});

	it("answers gone for another conversation or a message no longer in it, and failed for a read that failed", async () => {
		const chat = open();
		const before = chat.ids();
		expect(await chat.reveal("m100", "older-session")).toBe("gone");
		expect(await chat.reveal("edited-away")).toBe("gone");
		request.getHarnessHistoryPage.mockRejectedValueOnce(new Error("offline"));
		expect(await chat.reveal("m100")).toBe("failed");
		expect(chat.ids()).toEqual(before);
	});

	it("lets the newest of two reveals win", async () => {
		const chat = open();
		const results: Promise<string>[] = [];
		await act(async () => { for (const entryId of ["m100", "m200"]) results.push(chat.result.current.nav.reveal({ sessionId: "s", entryId })); });
		expect(await Promise.all(results)).toEqual(["superseded", "shown"]);
		expect(chat.ids()).toContain("m200");
	});

	it("leaves a window deep in the history alone when newer messages are stored", async () => {
		const chat = open();
		await chat.reveal("m100");
		const before = chat.ids();
		chat.rerender({ conversation: { ...stored(), messages: [...all.slice(-49), say(400)] }, liveRows: 8 });
		expect(chat.ids()).toEqual(before);
		expect(chat.result.current.readFrom()).toBeUndefined();
	});

	it("makes room for the running turn's rows while it follows it", () => {
		const chat = open();
		chat.rerender({ conversation: stored(), liveRows: 12 });
		expect(chat.ids()).toHaveLength(MAX_WINDOW_ROWS - 12);
		expect(chat.lastId()).toBe("m399");
	});

	it("opens the newest messages when the history it was reading is gone", async () => {
		const chat = open();
		await chat.reveal("m100");
		request.getHarnessHistoryPage.mockResolvedValue({ status: "gone" });
		await chat.scroll(0);
		await waitFor(() => expect(chat.lastId()).toBe("m399"));
		expect(chat.refreshTail).toHaveBeenCalled();
	});
});
