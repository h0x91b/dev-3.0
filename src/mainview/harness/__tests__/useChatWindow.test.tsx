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
});
