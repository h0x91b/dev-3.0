import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hasUserWords } from "../../../shared/harness-user-words";
import { USER_WORDS_ATTR, useUserJump } from "../user-jump";

const request = vi.hoisted(() => ({ findHarnessUserMessage: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request } }));

const VIEW = 400;

/** A transcript of 100px rows, `mine` of them the human's; the view starts at its end. */
function open({ rows, mine, hasOlder = false, hasNewer = false }: { rows: string[]; mine: string[]; hasOlder?: boolean; hasNewer?: boolean }) {
	const scroller = document.createElement("div");
	const stream = document.createElement("div");
	scroller.append(stream);
	const bottom = () => Math.max(0, stream.children.length * 100 - VIEW);
	let top = 0;
	let following = !hasNewer;
	scroller.getBoundingClientRect = () => new DOMRect(0, 0, 100, VIEW);
	const draw = (ids: string[], own: string[]) => stream.replaceChildren(...ids.map((id) => {
		const row = document.createElement("div");
		row.setAttribute("data-entry-id", id);
		if (own.includes(id)) row.setAttribute(USER_WORDS_ATTR, "");
		row.getBoundingClientRect = () => new DOMRect(0, [...stream.children].indexOf(row) * 100 - top, 100, 100);
		return row;
	}));
	draw(rows, mine);
	top = bottom();
	const centre = vi.fn((place: Range | Element) => {
		following = false;
		top = Math.min(bottom(), Math.max(0, [...stream.children].indexOf(place as Element) * 100 - 16));
	});
	const view = { current: { isFollowing: () => following, centre, scroller: () => scroller, stream: () => stream, jumpToLatest: vi.fn() } };
	const paging = {
		window: { sessionId: "s", messages: rows.map((id) => ({ id })), hasOlder, hasNewer, runs: { starts: {}, stats: {} } },
		onJump: vi.fn(), toLatest: vi.fn(() => { following = true; top = bottom(); }),
		nav: { reveal: vi.fn(async (): Promise<string> => "shown") },
	};
	const onFailed = vi.fn();
	const landed: (string | null)[] = [];
	const hook = renderHook(() => useUserJump({ projectId: "p", taskId: "t", paging: paging as never, view: view as never, atEnd: following, onFailed, onLanded: (place) => landed.push(place.getAttribute("data-entry-id")) }));
	const jump = async (side: "previous" | "next") => {
		hook.rerender();
		await act(async () => hook.result.current.jump(side));
		hook.rerender();
	};
	const scroll = (to: number) => act(() => { following = false; top = to; hook.result.current.onMove(); hook.rerender(); });
	return { ...hook, paging, landed, onFailed, jump, scroll, draw, state: () => hook.result.current };
}

const ten = Array.from({ length: 10 }, (_, n) => `m${n}`);
beforeEach(() => request.findHarnessUserMessage.mockReset());

describe("useUserJump", () => {
	it("goes from the end to the last one, though it cannot reach the top, then back one by one and forward to the latest", async () => {
		const chat = open({ rows: ten, mine: ["m1", "m4", "m8"] });
		expect(chat.state()).toMatchObject({ canGoBack: true, canGoForward: false });
		for (let n = 0; n < 3; n++) await chat.jump("previous");
		expect(chat.landed).toEqual(["m8", "m4", "m1"]);
		expect(chat.state()).toMatchObject({ canGoBack: false, canGoForward: true });
		for (let n = 0; n < 3; n++) await chat.jump("next");
		expect(chat.landed.slice(3)).toEqual(["m4", "m8"]);
		expect(chat.paging.toLatest).toHaveBeenCalledOnce();
		expect(request.findHarnessUserMessage).not.toHaveBeenCalled();
	});

	it("starts from what is on screen after the reader scrolls", async () => {
		const chat = open({ rows: ten, mine: ["m1", "m4", "m8"] });
		await chat.jump("previous");
		chat.scroll(250);
		await chat.jump("next");
		chat.scroll(250);
		await chat.jump("previous");
		expect(chat.landed).toEqual(["m8", "m4", "m1"]);
	});

	it("asks the host once past the page's own rows, and remembers the first message", async () => {
		const chat = open({ rows: ten, mine: [], hasOlder: true });
		request.findHarnessUserMessage.mockResolvedValue({ status: "ok", target: "m3", more: false });
		chat.paging.nav.reveal.mockImplementation(async () => { chat.draw(ten, ["m3"]); return "shown"; });
		await chat.jump("previous");
		expect(request.findHarnessUserMessage).toHaveBeenCalledExactlyOnceWith({ projectId: "p", taskId: "t", sessionId: "s", anchor: { before: "m0" } });
		expect(chat.paging.nav.reveal).toHaveBeenCalledWith({ sessionId: "s", entryId: "m3" }, expect.objectContaining({ toTop: true }));
		expect(chat.landed).toEqual(["m3"]);
		expect(chat.state()).toMatchObject({ busy: null, canGoBack: false });
	});

	it("goes to the latest row when the host knows no newer one", async () => {
		const chat = open({ rows: ten, mine: [], hasNewer: true });
		request.findHarnessUserMessage.mockResolvedValue({ status: "ok", target: null, more: false });
		await chat.jump("next");
		expect(request.findHarnessUserMessage.mock.calls[0][0].anchor).toEqual({ after: "m9" });
		expect(chat.paging.toLatest).toHaveBeenCalledOnce();
	});

	it("moves nothing when the reader scrolled while the host looked, and says when it failed", async () => {
		const chat = open({ rows: ten, mine: [], hasOlder: true });
		let answer!: (found: unknown) => void;
		request.findHarnessUserMessage.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
		await chat.jump("previous");
		expect(chat.state().busy).toBe("previous");
		chat.scroll(100);
		await act(async () => answer({ status: "ok", target: "m3", more: true }));
		expect(chat.paging.nav.reveal).not.toHaveBeenCalled();
		request.findHarnessUserMessage.mockRejectedValueOnce(new Error("offline"));
		await chat.jump("previous");
		expect(chat.onFailed).toHaveBeenCalledExactlyOnceWith("previous");
		expect(chat.state().busy).toBeNull();
	});
});

describe("hasUserWords", () => {
	const from = { kind: "task" as const, ref: "<seq:7>" };
	it.each([
		["typed text", { text: "hi" }, true],
		["an image alone", { text: "", images: [{}] }, true],
		["a paste alone", { text: "", parts: [{ kind: "pasted", index: 0, lines: 1, chars: 1 }] }, true],
		["an answer", { text: "x", parts: [{ kind: "question", id: "q", question: "?", event: "answered", answer: "a" }] }, true],
		["a question's timeout", { text: "x", parts: [{ kind: "question", id: "q", question: "?", event: "timeout" }] }, false],
		["an agent's message", { text: "x", parts: [{ kind: "agent-message", from, body: "b" }] }, false],
		["an agent's message with the human's words", { text: "x", parts: [{ kind: "agent-message", from, body: "b" }, { kind: "text", text: "mine" }] }, true],
		["a PR notice", { text: "<dev3-pr-status>\n<pr:7> closed without merge.\n</dev3-pr-status>" }, false],
	])("%s: %#", (_name, message, expected) => expect(hasUserWords(message as never)).toBe(expected));
});
