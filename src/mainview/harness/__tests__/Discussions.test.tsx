import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversation, HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import { DISCUSSION_TOOL, type HarnessDiscussion } from "../../../shared/harness-discussions";
import HarnessConversationView from "../../components/HarnessConversationView";
import { ConfirmHost } from "../../confirm";
import { I18nProvider } from "../../i18n";
import { _resetDiscussionStore } from "../discussion-store";
import { forgetReplyCommentDrafts } from "../ReplyComments";
import { HARNESS_EVENT } from "../useHarnessConversation";

const request = vi.hoisted(() => new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, { get: (made, name: string) => (made[name] ??= vi.fn(async () => undefined)) }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

const at = "2026-12-22T10:00:00.000Z";
const QUOTE = "30-second timeout";
const messages: HarnessTranscriptMessage[] = [
	{ id: "u1", at, role: "user", text: "Plan it" },
	{ id: "a1", at, role: "assistant", blocks: [{ kind: "text", text: `The request gets a **${QUOTE}**. Answer in time.` }] },
];
const thread = (over: Partial<HarnessDiscussion> = {}): HarnessDiscussion => ({ id: "d-1", anchor: { entryId: "a1", quote: QUOTE, before: "", after: "", nth: 0 }, messages: [{ id: "m1", at, from: "user", text: "Why 30?" }, { id: "m2", at, from: "agent", text: "**Peak** latency" }], ...over });
const conversation = (over: Partial<HarnessConversation> = {}) => ({
	messages, truncated: false, sessionId: "s1", runningRunId: null, runningMessage: null, runStarts: {}, runStats: {}, interrupted: false, newerVersion: false, queued: 0,
	queue: { items: [], together: true, held: false, waitsFor: null }, questions: { open: [], settled: [] }, approval: null, extensionFailure: null, unsentTurn: null,
	composer: { account: { id: "acc-1", label: "Work", signedIn: true, status: "ready" }, choice: { accountId: "acc-1", model: null, thinkingLevel: null } },
	...over,
}) as HarnessConversation;
const push = (event: object) => act(() => void window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { projectId: "p1", taskId: "t1", runId: "", ...event } })));

/** happy-dom observes no sizes: the reply's Markdown arrives after the first measure, and a browser would report it. */
const resized = new Set<() => void>();
class Observer {
	private readonly run: () => void;
	constructor(callback: ResizeObserverCallback) {
		this.run = () => callback([], this as unknown as ResizeObserver);
		resized.add(this.run);
	}
	observe() {}
	unobserve() {}
	disconnect() {
		resized.delete(this.run);
	}
}

async function show(over: Partial<HarnessConversation> = {}, props: object = {}) {
	request.getHarnessConversation.mockResolvedValue(conversation(over));
	const view = render(<I18nProvider><HarnessConversationView projectId="p1" taskId="t1" navigate={vi.fn()} {...props} /><ConfirmHost /></I18nProvider>);
	await screen.findByText("Plan it");
	await screen.findByText(QUOTE, { selector: "[data-reply-entry] *" });
	await act(async () => {
		for (const run of [...resized]) run();
		await new Promise((done) => requestAnimationFrame(done));
	});
	return view;
}

/** Right-clicks the quoted words, selected. */
async function openMenu(quote = QUOTE) {
	const node = screen.getByText(quote, { selector: "[data-reply-quote] *" }).firstChild as Text;
	const range = document.createRange();
	range.selectNodeContents(node);
	act(() => {
		window.getSelection()!.removeAllRanges();
		window.getSelection()!.addRange(range);
	});
	// The press counts as one on the selection only when it lands in one of its boxes, and happy-dom has none.
	vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 100, 20)] as unknown as DOMRectList);
	fireEvent.pointerDown(node.parentElement!, { button: 2, clientX: 10, clientY: 10 });
	fireEvent.contextMenu(node.parentElement!, { button: 2, clientX: 10, clientY: 10 });
	return screen.findByRole("menu", { name: "Text actions" });
}

beforeEach(() => {
	// happy-dom lays nothing out: without a width the layer would place no card.
	vi.stubGlobal("ResizeObserver", Observer);
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
	for (const each of ["discussHarnessReply", "replyHarnessDiscussion", "resolveHarnessDiscussion", "removeHarnessDiscussion", "retryHarnessDiscussion"]) request[each].mockReset().mockResolvedValue({ ok: true, discussionId: "d-1" });
	request.listHarnessSkills.mockResolvedValue({ scope: "own", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: false, extensions: [] });
	request.getHarnessUsage.mockResolvedValue(null);
	localStorage.clear();
	_resetDiscussionStore();
	forgetReplyCommentDrafts();
	return () => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	};
});

describe("discussing text of a reply", () => {
	it("offers it beside the comment in chat, sends the words, and keeps the composer's draft", async () => {
		const user = userEvent.setup();
		await show();
		await user.type(screen.getByRole("textbox", { name: "Message" }), "my draft");
		const menu = await openMenu();
		expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Copy", "Copy as Markdown", "Comment in chat", "Discuss inline"]);
		await user.click(within(menu).getByRole("menuitem", { name: "Discuss inline" }));
		const field = await screen.findByRole("textbox", { name: "Message in this discussion" });
		await waitFor(() => expect(field).toHaveFocus());
		await user.type(field, "Why 30?{Enter}");
		await waitFor(() => expect(request.discussHarnessReply).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", text: "Why 30?", messageId: expect.any(String), anchor: expect.objectContaining({ entryId: "a1", quote: QUOTE, nth: 0 }) }));
		expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("my draft");
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it("keeps the words after a failure and sends them again under the same id", async () => {
		const user = userEvent.setup();
		await show();
		await user.click(within(await openMenu()).getByRole("menuitem", { name: "Discuss inline" }));
		request.discussHarnessReply.mockRejectedValueOnce(new Error("offline"));
		await user.type(await screen.findByTestId("harness-discussion-field"), "Why?{Enter}");
		expect(await screen.findByRole("alert")).toHaveTextContent("Not sent: offline");
		expect(screen.getByTestId("harness-discussion-field")).toHaveValue("Why?");
		await user.click(screen.getByTestId("harness-discussion-send"));
		await waitFor(() => expect(request.discussHarnessReply).toHaveBeenCalledTimes(2));
		const [first, second] = request.discussHarnessReply.mock.calls.map(([params]) => (params as { messageId: string }).messageId);
		expect(second).toBe(first);
	});

	it("leaves the comment in chat as it was: its own composer, no discussion", async () => {
		const user = userEvent.setup();
		await show();
		await user.click(within(await openMenu()).getByRole("menuitem", { name: "Comment in chat" }));
		expect(await screen.findByTestId("reply-comment-composer")).toBeInTheDocument();
		expect(screen.queryByTestId("harness-discussion-new")).not.toBeInTheDocument();
	});

	it.each([["a hibernated task", {}, { hibernated: true }], ["a chat of a newer dev3", { newerVersion: true }, {}]])("starts none in %s, and still shows its threads", async (_name, over, props) => {
		await show({ discussions: [thread()], ...over }, props);
		expect(within(await openMenu()).queryByRole("menuitem", { name: "Discuss inline" })).toBeNull();
		const card = screen.getByRole("region", { name: `Discussion of “${QUOTE}”` });
		expect(within(card).queryByRole("button", { name: "Reply" })).toBeNull();
	});

	it("shows nothing for a chat stored before discussions", async () => {
		await show();
		expect(screen.queryByTestId("harness-discussions")).toBeNull();
	});
});

describe("discussing a reply while its turn still runs", () => {
	const run = (event: object) => push({ runId: "run-2", ...event });
	const LIVE = "exponential backoff";
	async function longTurn() {
		await show();
		run({ kind: "turn-started", prompt: "Go on", at: "2026-12-22T11:00:00.000Z" });
		run({ kind: "assistant-delta", delta: `It retries with **${LIVE}** twice.` });
		return screen.findByText(LIVE, { selector: "[data-reply-quote] *" });
	}
	const secondReply = () => {
		run({ kind: "assistant-done" });
		run({ kind: "assistant-stored", entryId: "a2", ended: 1 });
		run({ kind: "tool-started", toolCallId: "t1", name: "bash", args: { command: "sleep 600" } });
		run({ kind: "tool-ended", toolCallId: "t1", result: { text: "", isError: false } });
		run({ kind: "assistant-delta", delta: "Now the second reply." });
		run({ kind: "assistant-done" });
		run({ kind: "assistant-stored", entryId: "a3", ended: 2 });
		run({ kind: "tool-started", toolCallId: "t2", name: "bash", args: { command: "sleep 600" } });
	};

	it("sends the question about a finished reply under the id it is stored as", async () => {
		const user = userEvent.setup();
		await longTurn();
		secondReply();
		await user.click(within(await openMenu(LIVE)).getByRole("menuitem", { name: "Discuss inline" }));
		await user.type(await screen.findByTestId("harness-discussion-field"), "Why twice?{Enter}");
		await waitFor(() => expect(request.discussHarnessReply).toHaveBeenCalledWith(expect.objectContaining({ text: "Why twice?", anchor: expect.objectContaining({ entryId: "a2", quote: LIVE, before: "Itretrieswith" }) })));
	});

	it("offers the other actions on text still streaming, and lets go of the menu when that text is drawn anew", async () => {
		await longTurn();
		const menu = await openMenu(LIVE);
		expect(within(menu).getAllByRole("menuitem", { hidden: false }).map((item) => item.getAttribute("aria-disabled"))).toEqual([null, null, null, "true"]);
		run({ kind: "assistant-done" });
		run({ kind: "assistant-stored", entryId: "a2", ended: 1 });
		await waitFor(() => expect(screen.queryByRole("menu", { name: "Text actions" })).toBeNull());
	});

	it("says why a message not stored yet cannot be discussed, and offers it in the open menu once it is", async () => {
		const user = userEvent.setup();
		await longTurn();
		run({ kind: "thinking-delta", delta: "Which tool next?" });
		const item = within(await openMenu(LIVE)).getByTestId("chat-text-discuss");
		expect(item).toHaveAttribute("aria-disabled", "true");
		expect(item).toHaveTextContent("When the agent finishes this message");
		await user.click(item);
		expect(screen.queryByTestId("harness-discussion-new")).toBeNull();
		secondReply();
		await waitFor(() => expect(screen.getByTestId("chat-text-discuss")).not.toHaveAttribute("aria-disabled"));
		expect(screen.queryByTestId("chat-text-discuss-waits")).toBeNull();
	});

	it("keeps one thread on its words when the live reply becomes the stored one", async () => {
		// happy-dom gives text no boxes, and a thread without any reads as lost.
		vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
			return (this.startContainer.isConnected && !this.collapsed ? [new DOMRect(-100, 0, 100, 20)] : []) as unknown as DOMRectList;
		});
		await longTurn();
		secondReply();
		const discussions = [thread({ anchor: { entryId: "a2", quote: LIVE, before: "", after: "", nth: 0 } })];
		run({ kind: "discussions", discussions });
		expect(await screen.findAllByTestId("harness-discussion")).toHaveLength(1);
		const stored: HarnessTranscriptMessage[] = [
			...messages,
			{ id: "u2", at: "2026-12-22T11:00:00.000Z", role: "user", text: "Go on" },
			{ id: "a2", at: "2026-12-22T11:00:01.000Z", role: "assistant", blocks: [{ kind: "text", text: `It retries with **${LIVE}** twice.` }] },
		];
		request.getHarnessConversation.mockResolvedValue(conversation({ messages: stored, discussions }));
		run({ kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(screen.queryByText("Now the second reply.")).toBeNull());
		await screen.findByText(LIVE, { selector: "[data-reply-entry=a2] *" });
		await act(async () => {
			for (const measure of [...resized]) measure();
			await new Promise((done) => requestAnimationFrame(done));
		});
		expect(screen.getAllByTestId("harness-discussion")).toHaveLength(1);
		expect(screen.queryByTestId("harness-discussion-lost")).toBeNull();
	});
});

describe("a discussion's card", () => {
	it("shows the thread with the answer as Markdown and takes a follow-up", async () => {
		const user = userEvent.setup();
		await show({ discussions: [thread()] });
		const card = screen.getByRole("region", { name: `Discussion of “${QUOTE}”` });
		expect(within(card).getAllByTestId("harness-discussion-message")).toHaveLength(2);
		expect((await within(card).findByText("Peak")).closest("strong, [data-streamdown=strong]")).not.toBeNull();
		await user.click(within(card).getByRole("button", { name: "Reply" }));
		await user.type(within(card).getByRole("textbox"), "And 60?{Enter}");
		await waitFor(() => expect(request.replyHarnessDiscussion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", discussionId: "d-1", text: "And 60?", messageId: expect.any(String) }));
	});

	it("folds to a marker when resolved, says when a late answer came, and opens from there", async () => {
		const user = userEvent.setup();
		await show({ discussions: [thread({ messages: [thread().messages[0]] })] });
		await user.click(screen.getByRole("button", { name: "Resolve" }));
		expect(request.resolveHarnessDiscussion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", discussionId: "d-1", resolved: true });
		push({ kind: "discussions", discussions: [thread({ resolvedAt: at, messages: [thread().messages[0]] })] });
		expect(screen.queryByTestId("harness-discussion")).toBeNull();
		push({ kind: "discussions", discussions: [thread({ resolvedAt: at })] });
		await user.click(screen.getByRole("button", { name: `Open the resolved discussion of “${QUOTE}”, 2 messages. New answer` }));
		await user.click(within(screen.getByTestId("harness-discussion")).getByRole("button", { name: "Reopen" }));
		expect(request.resolveHarnessDiscussion).toHaveBeenLastCalledWith(expect.objectContaining({ resolved: false }));
	});

	it("removes a thread only after a second, deliberate press, and leaves nothing of it", async () => {
		const user = userEvent.setup();
		await show({ discussions: [thread()] });
		await user.click(screen.getByRole("button", { name: "Resolve and remove" }));
		const ask = await screen.findByRole("dialog", { name: "Remove this discussion for good?" });
		expect(ask).toHaveTextContent("cannot be reopened");
		expect(ask).toHaveTextContent("until the next compaction");
		// Enter on a mis-click keeps the thread.
		await waitFor(() => expect(within(ask).getByRole("button", { name: "Cancel" })).toHaveFocus());
		await user.keyboard("{Enter}");
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remove this discussion for good?" })).toBeNull());
		expect(request.removeHarnessDiscussion).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Resolve and remove" }));
		await user.click(await screen.findByRole("button", { name: "Remove for good" }));
		await waitFor(() => expect(request.removeHarnessDiscussion).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", taskId: "t1", discussionId: "d-1" }));
		push({ kind: "discussions", discussions: [] });
		for (const gone of ["harness-discussion", "harness-discussion-marker", "harness-discussion-mark"]) expect(screen.queryByTestId(gone)).toBeNull();
		await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus());
		expect(localStorage.getItem("dev3-harness-discussions") ?? "").not.toContain("d-1");
	});

	it("cannot be removed while the agent works on it, and says when it can", async () => {
		const user = userEvent.setup();
		await show({ discussions: [thread({ busy: true })] });
		const button = screen.getByRole("button", { name: "Resolve and remove" });
		expect(button).toHaveAttribute("aria-disabled", "true");
		await user.click(button);
		expect(screen.queryByRole("dialog", { name: "Remove this discussion for good?" })).toBeNull();
		expect(screen.getByTestId("harness-discussion-remove-wait")).toHaveTextContent("once the agent has finished");
		push({ kind: "discussions", discussions: [thread()] });
		expect(screen.queryByTestId("harness-discussion-remove-wait")).toBeNull();
		expect(button).not.toHaveAttribute("aria-disabled");
	});

	it("keeps the thread and says why when the removal failed", async () => {
		const user = userEvent.setup();
		request.removeHarnessDiscussion.mockRejectedValueOnce(new Error("offline"));
		await show({ discussions: [thread({ resolvedAt: at })] });
		await user.click(screen.getByTestId("harness-discussion-marker"));
		await user.click(screen.getByRole("button", { name: "Remove" }));
		await user.click(await screen.findByRole("button", { name: "Remove for good" }));
		expect(await screen.findByText("Not done: offline")).toBeInTheDocument();
		expect(screen.getByTestId("harness-discussion")).toBeInTheDocument();
	});

	it("offers Ask again for a message without an answer, and says why", async () => {
		const user = userEvent.setup();
		await show({ discussions: [thread({ messages: [{ ...thread().messages[0], state: "failed", error: "provider down" }] })] });
		expect(screen.getByTestId("harness-discussion-state")).toHaveTextContent("The agent could not answer: provider down");
		await user.click(screen.getByRole("button", { name: "Ask again" }));
		expect(request.retryHarnessDiscussion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", discussionId: "d-1", messageId: "m1" });
	});

	it("says the text is gone rather than pointing at other words", async () => {
		await show({ discussions: [thread({ anchor: { ...thread().anchor, quote: "not there" } })] });
		expect(await screen.findByTestId("harness-discussion-lost")).toHaveTextContent("no longer in the reply");
	});

	it("finds its words again when the reply is drawn anew inside the same block, as a theme change does", async () => {
		vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
			return (this.collapsed ? [] : [new DOMRect(-100, 0, 100, 20)]) as unknown as DOMRectList;
		});
		const made = vi.spyOn(document, "createRange");
		await show({ discussions: [thread()] });
		await screen.findByTestId("harness-discussion");
		expect(screen.queryByTestId("harness-discussion-lost")).toBeNull();
		const block = screen.getByText(QUOTE, { selector: "[data-reply-entry] *" });
		await act(async () => {
			// happy-dom leaves ranges on the removed node; a browser folds them onto the block, which stays connected.
			for (const { value } of made.mock.results) (value as Range).setStart(block, 0), (value as Range).collapse(true);
			block.replaceChildren(document.createTextNode(QUOTE));
			for (const run of [...resized]) run();
			await new Promise((done) => requestAnimationFrame(done));
		});
		expect(screen.queryByTestId("harness-discussion-lost")).toBeNull();
	});

	it("waits for the page its reply is on", async () => {
		await show({ discussions: [thread({ anchor: { ...thread().anchor, entryId: "older" } })] });
		expect(screen.queryByTestId("harness-discussion")).toBeNull();
	});
});

describe("the main conversation", () => {
	const parts = [{ kind: "discussion", id: "d-1", messageId: "m1", entryId: "a1", quote: QUOTE, text: "Why 30?" }] as const;
	const call = { kind: "tool", id: "c1", name: DISCUSSION_TOOL, args: { discussionId: "d-1", text: "x" }, result: { text: "ok", isError: false } };
	const asked = (...blocks: object[]) => [...messages, { id: "u2", at, role: "user", text: "[dev3] Discussion d-1", parts }, { id: "a2", at, role: "assistant", blocks }] as unknown as HarnessTranscriptMessage[];

	it("shows nothing of a turn that only answered a discussion", async () => {
		await show({ messages: asked(call), discussions: [thread()] });
		expect(within(screen.getByTestId("harness-stream")).queryByText(/Discussion d-1|Why 30|reply_in_discussion/)).toBeNull();
		expect(screen.queryByTestId("harness-discussion-trace")).toBeNull();
		expect(screen.getAllByTestId("harness-user-message")).toHaveLength(1);
	});

	it("leaves no trace of a removed discussion above the work it led to, in a window that was open or a fresh one", async () => {
		const work = asked({ kind: "text", text: "I changed the config." }, call);
		await show({ messages: work, discussions: [thread()] });
		expect(screen.getByTestId("harness-discussion-trace")).toBeInTheDocument();
		push({ kind: "discussions", discussions: [] });
		expect(screen.queryByTestId("harness-discussion-trace")).toBeNull();
		expect(screen.getByText("I changed the config.")).toBeInTheDocument();
	});

	it("names the discussion above what else its turn did, and opens it from there", async () => {
		const user = userEvent.setup();
		await show({ messages: asked({ kind: "text", text: "I changed the config." }, call), discussions: [thread({ resolvedAt: at })] });
		expect(screen.getByTestId("harness-discussion-trace")).toHaveTextContent(`From the discussion of “${QUOTE}”`);
		await user.click(screen.getByRole("button", { name: "Show" }));
		expect(await screen.findByTestId("harness-discussion")).toBeInTheDocument();
	});

	it("shows no prompt and no status while the running turn only answers one", async () => {
		await show({ discussions: [thread({ messages: [{ ...thread().messages[0], state: "answering" }] })] });
		push({ kind: "turn-started", runId: "r1", prompt: "[dev3] Discussion d-1", parts, at });
		expect(screen.getAllByTestId("harness-user-message")).toHaveLength(1);
		expect(screen.queryByTestId("harness-turn-status")).toBeNull();
	});
});
