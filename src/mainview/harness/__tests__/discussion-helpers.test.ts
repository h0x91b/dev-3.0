import { beforeEach, describe, expect, it } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { DISCUSSION_TOOL, type HarnessDiscussion } from "../../../shared/harness-discussions";
import { anchorOf, anchorRanges } from "../discussion-anchor";
import { leaderPath, lineRects, stackCards } from "../discussion-layout";
import { _resetDiscussionStore, discussionOpen, discussionUnread, keepDiscussionOpen, keepNewDiscussion, keepReplyDraft, markDiscussionSeen, newDiscussionOf, replyDraftOf } from "../discussion-store";
import { discussionTranscript, onShownReply } from "../discussion-turns";

const at = "2026-12-22T10:00:00.000Z";

describe("a discussion's anchor", () => {
	const paint = (html: string) => {
		document.body.innerHTML = `<div id="s"><div data-reply-entry="a1">${html}</div><div data-reply-entry="a2"><p>in time</p></div></div>`;
		return document.getElementById("s") as HTMLElement;
	};
	const select = (stream: HTMLElement, text: string, nth: number) => {
		const walker = document.createTreeWalker(stream, NodeFilter.SHOW_TEXT);
		let left = nth;
		for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null)
			for (let from = node.data.indexOf(text); from >= 0; from = node.data.indexOf(text, from + 1)) {
				if (left-- > 0) continue;
				const range = document.createRange();
				range.setStart(node, from);
				range.setEnd(node, from + text.length);
				return range;
			}
		throw new Error(text);
	};
	const read = (ranges: Range[]) => ranges.map((range) => range.toString());

	it("tells equal words of one reply apart, also after the Markdown is painted anew", () => {
		const html = "<p>answers in time, then</p><ul><li>not in time, stop</li></ul>";
		const stream = paint(html);
		const anchor = anchorOf(select(stream, "in time", 1), "in time", stream);
		expect(anchor).toMatchObject({ entryId: "a1", quote: "in time", nth: 1 });
		const again = paint(html);
		expect(anchorRanges(anchor!, again)[0].startContainer.parentElement?.tagName).toBe("LI");
	});

	it("spans inline code, bold and lines, one range per piece of text", () => {
		const stream = paint("<p>gets a <strong>30-second</strong>\n timeout and <code>retries</code>.</p>");
		const range = document.createRange();
		range.setStart(stream.querySelector("strong")!.firstChild!, 0);
		range.setEnd(stream.querySelector("code")!.firstChild!, 7);
		const anchor = anchorOf(range, "30-second timeout and retries", stream);
		expect(read(anchorRanges(anchor!, stream)).join("").replace(/\s+/g, "")).toBe("30-secondtimeoutandretries");
	});

	it("is found by the text around it when an equal phrase comes before, and is lost when the words are gone", () => {
		const anchor = anchorOf(select(paint("<p>one key, two key, three</p>"), "key", 1), "key", document.getElementById("s")!)!;
		const [found] = anchorRanges(anchor, paint("<p>new key. one key, two key, three</p>"));
		expect(found.startOffset).toBe("new key. one key, two ".length);
		expect(anchorRanges(anchor, paint("<p>nothing</p>"))).toEqual([]);
	});

	it("belongs to a stored reply only", () => {
		const stream = paint("<p>x</p>");
		stream.insertAdjacentHTML("beforeend", "<p id='live'>streaming</p>");
		expect(anchorOf(select(stream, "streaming", 0), "streaming", stream)).toBeNull();
	});
});

describe("where cards go", () => {
	it("joins the pieces of a line and keeps lines apart", () => {
		expect(lineRects([{ left: 50, top: 1, right: 90, bottom: 19 }, { left: 0, top: 0, right: 50, bottom: 20 }, { left: 0, top: 24, right: 30, bottom: 44 }])).toEqual([{ left: 0, top: 0, right: 90, bottom: 20 }, { left: 0, top: 24, right: 30, bottom: 44 }]);
	});

	it.each([-1, 0, 1, 2])("never overlaps cards; the active one (%i) keeps its place while there is room", (active) => {
		const cards = [{ wanted: 400, height: 100 }, { wanted: 420, height: 200 }, { wanted: 430, height: 50 }];
		const tops = stackCards(cards, active);
		for (let index = 1; index < cards.length; index++) expect(tops[index]).toBeGreaterThanOrEqual(tops[index - 1] + cards[index - 1].height + 12);
		if (active >= 0) expect(tops[active]).toBe(cards[active].wanted);
	});

	it("never pushes a card above the start", () => {
		expect(stackCards([{ wanted: 10, height: 300 }, { wanted: 20, height: 100 }], 1)).toEqual([0, 312]);
		expect(leaderPath({ x: 0, y: 5 }, { x: 45, y: 5 })).toBe("M0 5H45");
	});
});

describe("what a window keeps about discussions", () => {
	beforeEach(() => {
		localStorage.clear();
		_resetDiscussionStore();
	});
	const thread = (over: Partial<HarnessDiscussion> = {}): HarnessDiscussion => ({ id: "d-1", anchor: { entryId: "a1", quote: "q", before: "", after: "", nth: 0 }, messages: [{ id: "m1", at, from: "user", text: "?" }, { id: "m2", at, from: "agent", text: "!" }], ...over });

	it("folds a thread once resolved, whatever was chosen before, and remembers a later choice", () => {
		keepDiscussionOpen("t1", thread(), true);
		expect(discussionOpen("t1", thread())).toBe(true);
		expect(discussionOpen("t1", thread({ resolvedAt: at }))).toBe(false);
		keepDiscussionOpen("t1", thread({ resolvedAt: at }), true);
		_resetDiscussionStore();
		expect(discussionOpen("t1", thread({ resolvedAt: at }))).toBe(true);
		expect(discussionOpen("t2", thread({ resolvedAt: at }))).toBe(false);
	});

	it("counts only the agent's unseen words as new", () => {
		expect(discussionUnread("t1", thread())).toBe(true);
		markDiscussionSeen("t1", thread());
		expect(discussionUnread("t1", thread())).toBe(false);
		expect(discussionUnread("t1", thread({ messages: [...thread().messages, { id: "m3", at, from: "user", text: "??" }] }))).toBe(false);
	});

	it("keeps a draft's message id, so sending again is the same message", () => {
		keepReplyDraft("t1", "d-1", "a");
		const id = replyDraftOf("t1", "d-1")?.messageId;
		keepReplyDraft("t1", "d-1", "ab");
		expect(replyDraftOf("t1", "d-1")).toEqual({ text: "ab", messageId: id });
		expect(replyDraftOf("t2", "d-1")).toBeUndefined();
		keepNewDiscussion("t1", { anchor: thread().anchor, text: "x", messageId: "m" });
		expect(newDiscussionOf("t2")).toBeNull();
	});

	it("reads broken storage as nothing kept", () => {
		localStorage.setItem("dev3-harness-discussions", "{oops");
		expect(discussionOpen("t1", thread())).toBe(true);
	});
});

describe("the main conversation around discussions", () => {
	const part = { kind: "discussion", id: "d-1", messageId: "m1", entryId: "a1", quote: "q", text: "?" } as const;
	const user = (id: string, more: object = {}) => ({ id, at, role: "user", text: "hi", ...more }) as HarnessTranscriptMessage;
	const agent = (id: string, ...blocks: object[]) => ({ id, at, role: "assistant", blocks }) as unknown as HarnessTranscriptMessage;
	const text = { kind: "text", text: "Done" };
	const answer = { kind: "tool", id: "c1", name: DISCUSSION_TOOL, args: {} };
	const hidden = (messages: HarnessTranscriptMessage[], more = false) => [...discussionTranscript(messages, more).hidden];

	it("leaves out a turn that only answered, and keeps one that did more without its answer call", () => {
		expect(hidden([user("u1"), agent("a1", text), user("u2", { parts: [part] }), agent("a2", { kind: "thinking", text: "hm" }, answer)])).toEqual([2, 3]);
		const more = [user("u2", { parts: [part] }), agent("a2", text, answer)];
		expect(hidden(more)).toEqual([]);
		expect((discussionTranscript(more).messages[1] as { blocks: object[] }).blocks).toEqual([text]);
		expect(discussionTranscript([user("u1"), agent("a1", text)])).toMatchObject({ quietEnd: false });
	});

	it("keeps a turn that asks the user a question, so its card and record have a place", () => {
		const ask = { kind: "tool", id: "c9", name: "ask_user", args: {} };
		expect(discussionTranscript([user("u1"), agent("a1", text), user("u2", { parts: [part] }), agent("a2", answer, ask)])).toMatchObject({ quietEnd: false, hidden: new Set() });
	});

	it("hides a failed or stopped answer too, and shows the turn while its live text goes on", () => {
		const failed = [user("u1", { parts: [part] }), { ...agent("a1"), error: "down" } as HarnessTranscriptMessage];
		expect(discussionTranscript(failed)).toMatchObject({ quietEnd: true });
		expect(hidden(failed, true)).toEqual([]);
	});

	it("hides a steered discussion inside a turn, never the turn", () => {
		expect(hidden([user("u1"), agent("a1", text), user("u2", { steered: true, parts: [part] }), agent("a2", answer), agent("a3", text)])).toEqual([2, 3]);
	});

	it("moves a turn's figures to its last shown reply, and never to another turn", () => {
		const messages = [user("u1"), agent("a1", text), agent("a2", answer), user("u2", { parts: [part] }), agent("a3", answer)];
		const { messages: shown, hidden: gone } = discussionTranscript(messages);
		expect([...onShownReply(new Map([[2, "one"], [4, "two"]]), shown, gone)]).toEqual([[1, "one"]]);
	});
});
