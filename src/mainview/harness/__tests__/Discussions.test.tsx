import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Context } from "cordis";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { DEV3_AGENT_ID } from "../../../shared/dev3-agent";
import type { HarnessConversation, HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import type { HarnessDiscussion } from "../../../shared/harness-discussions";
import type { Project, Task } from "../../../shared/types";
import HarnessConversationView from "../../components/HarnessConversationView";
import { ConfirmHost } from "../../confirm";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import { resetPluginsForTests } from "../../plugins/runtime";
import { TopicsPanel } from "../../task-panels/topics-panel";
import { resetDecisionCounts, topicCount, unreadAnswerTopics } from "../decision-count";
import { _resetDiscussionStore, keepReplyDraft } from "../discussion-store";
import { _resetPickDrafts } from "../question-answer";
import { forgetReplyCommentDrafts } from "../ReplyComments";
import { _resetTopicStore, setCoordinatorQuestions } from "../topic-store";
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
const ANCHOR: NonNullable<HarnessDiscussion["anchor"]> = { entryId: "a1", quote: QUOTE, before: "", after: "", nth: 0 };
const thread = (over: Partial<HarnessDiscussion> = {}): HarnessDiscussion => ({ id: "d-1", at, anchor: ANCHOR, messages: [{ id: "m1", at, from: "user", text: "Why 30?" }, { id: "m2", at, from: "agent", text: "**Peak** latency" }], ...over });
const conversation = (over: Partial<HarnessConversation> = {}) => ({
	messages, truncated: false, sessionId: "s1", runningRunId: null, runningMessage: null, runStarts: {}, runStats: {}, interrupted: false, newerVersion: false, queued: 0,
	queue: { items: [], together: true, held: false, waitsFor: null }, questions: { open: [], settled: [] }, approval: null, unsentTurn: null,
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
	_resetTopicStore();
	resetDecisionCounts();
	setCoordinatorQuestions("both");
	_resetPickDrafts();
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
		expect(within(menu).getByRole("menuitem", { name: "Write in chat" })).toBeInTheDocument();
		await user.click(within(menu).getByRole("menuitem", { name: "Discuss here" }));
		const field = await screen.findByRole("textbox", { name: "Message in this discussion" });
		await waitFor(() => expect(field).toHaveFocus());
		await user.type(field, "Why 30?{Enter}");
		await waitFor(() => expect(request.discussHarnessReply).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", text: "Why 30?", messageId: expect.any(String), anchor: expect.objectContaining({ entryId: "a1", quote: QUOTE, nth: 0 }), draft: expect.anything() }));
		expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("my draft");
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it("keeps the words after a failure and sends them again under the same id", async () => {
		const user = userEvent.setup();
		await show();
		await user.click(within(await openMenu()).getByRole("menuitem", { name: "Discuss here" }));
		request.discussHarnessReply.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
		await user.type(await screen.findByTestId("harness-discussion-field"), "Why?{Enter}");
		expect(await screen.findByRole("alert")).toHaveTextContent("Not sent: offline");
		expect(screen.getByTestId("harness-discussion-field")).toHaveValue("Why?");
		await user.click(screen.getByTestId("harness-discussion-send"));
		await waitFor(() => expect(request.discussHarnessReply).toHaveBeenCalledTimes(2));
		const ids = () => request.discussHarnessReply.mock.calls.map(([params]) => (params as { messageId: string }).messageId);
		const [first, second] = ids();
		expect(second).toBe(first);
		await waitFor(() => expect(screen.getByTestId("harness-discussion-send")).toHaveAttribute("aria-busy", "false"));
		await user.type(screen.getByTestId("harness-discussion-field"), " And why?{Enter}");
		await waitFor(() => expect(ids()).toHaveLength(3));
		expect(ids()[2]).not.toBe(first);
	});

	it("does not take a question on its way along to another passage", async () => {
		const user = userEvent.setup();
		await show({ messages: [messages[0], { id: "a1", at, role: "assistant", blocks: [{ kind: "text", text: `A **${QUOTE}** and a **second passage**.` }] }] });
		await user.click(within(await openMenu()).getByRole("menuitem", { name: "Discuss here" }));
		request.discussHarnessReply.mockImplementation(() => new Promise(() => {}));
		await user.type(await screen.findByTestId("harness-discussion-field"), "Why?{Enter}");
		await user.click(within(await openMenu("second passage")).getByRole("menuitem", { name: /^Discuss here/ }));
		await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
		await user.type(screen.getByTestId("harness-discussion-field"), "{Enter}");
		expect(request.discussHarnessReply.mock.calls.map(([params]) => (params as { anchor: { quote: string } }).anchor.quote)).toEqual([QUOTE]);
	});

	it("keeps a question on its way from being sent again by a chat shown anew, and says why it failed", async () => {
		const user = userEvent.setup();
		const view = await show();
		await user.click(within(await openMenu()).getByRole("menuitem", { name: "Discuss here" }));
		let refuse = () => {};
		request.discussHarnessReply.mockImplementation(() => new Promise((_done, fail) => (refuse = () => fail(new Error("offline")))));
		await user.type(await screen.findByTestId("harness-discussion-field"), "Why?{Enter}");
		view.unmount();
		await show();
		const field = screen.getByTestId("harness-discussion-field");
		expect(field).toHaveAttribute("readonly");
		await user.type(field, "{Enter}");
		expect(request.discussHarnessReply).toHaveBeenCalledTimes(1);
		await act(async () => refuse());
		expect(await screen.findByRole("alert")).toHaveTextContent("Not sent: offline");
		expect(field).toHaveValue("Why?");
	});

	it("leaves the focus in the composer when the user went there before the new discussion was created", async () => {
		const user = userEvent.setup();
		await show({ discussions: [thread()] });
		let create = () => {};
		request.discussHarnessReply.mockImplementationOnce(() => new Promise((done) => (create = () => done({ discussionId: "d-1" }))));
		await user.click(within(await openMenu()).getByRole("menuitem", { name: "Discuss here" }));
		await user.type(within(await screen.findByTestId("harness-discussion-new")).getByRole("textbox"), "Why?{Enter}");
		const composer = screen.getByRole("textbox", { name: "Message" });
		await user.click(composer);
		create();
		await waitFor(() => expect(screen.queryByTestId("harness-discussion-new")).toBeNull());
		await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
		expect(composer).toHaveFocus();
	});

	it("keeps the view held as a new discussion becomes its saved thread, and follows again once it is folded", async () => {
		const user = userEvent.setup();
		await show();
		const scroller = screen.getByTestId("harness-transcript");
		let height = 1_000;
		let top = 0;
		Object.defineProperties(scroller, {
			clientHeight: { get: () => 400 },
			scrollHeight: { get: () => height },
			scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, height - 400)); } },
		});
		const settle = () => act(() => {
			for (const run of [...resized]) run();
		});
		settle();
		expect(top).toBe(600);
		let create = () => {};
		request.discussHarnessReply.mockImplementationOnce(() => new Promise((done) => (create = () => done({ discussionId: "d-1" }))));
		await user.click(within(await openMenu()).getByRole("menuitem", { name: "Discuss here" }));
		await user.type(await screen.findByTestId("harness-discussion-field"), "Why 30?{Enter}");
		await waitFor(() => expect(request.discussHarnessReply).toHaveBeenCalled());
		const { messageId } = request.discussHarnessReply.mock.calls[0][0] as { messageId: string };
		push({ kind: "discussions", discussions: [thread({ messages: [{ id: messageId, at, from: "user", text: "Why 30?" }] })] });
		await act(async () => create());
		await act(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
		expect(screen.queryByTestId("harness-discussion-new")).toBeNull();
		act(() => window.getSelection()!.removeAllRanges());
		height = 1_500;
		push({ runId: "run-2", kind: "turn-started", prompt: "Go on", at: "2026-12-22T11:00:00.000Z" });
		push({ runId: "run-2", kind: "assistant-delta", delta: "It goes on." });
		settle();
		expect(top).toBe(600);
		await user.click(screen.getByTestId("harness-discussion-fold"));
		expect(top).toBe(1_100);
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
		await user.click(within(await openMenu(LIVE)).getByRole("menuitem", { name: "Discuss here" }));
		await user.type(await screen.findByTestId("harness-discussion-field"), "Why twice?{Enter}");
		await waitFor(() => expect(request.discussHarnessReply).toHaveBeenCalledWith(expect.objectContaining({ text: "Why twice?", anchor: expect.objectContaining({ entryId: "a2", quote: LIVE, before: "Itretrieswith" }) })));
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

describe("an answer still being written", () => {
	const run = (event: object) => push({ runId: "run-2", ...event });
	const writes = (toolCallId: string, from: number, text: string, discussionId = "d-1") => run({ kind: "discussion-preview", toolCallId, discussionId, from, text });
	const asked: HarnessDiscussion["messages"][number] = { id: "m1", at, from: "user", text: "Why 30?", state: "answering" };
	const other = thread({ id: "d-2", messages: [{ ...asked, id: "m9", text: "And here?" }] });
	const card = (id: string) => screen.getAllByTestId("harness-discussion").find((each) => each.dataset.discussionId === id) as HTMLElement;

	it("grows in its own thread, is no message of it, and becomes the answer once", async () => {
		await show({ runningRunId: "run-2", discussions: [thread({ messages: [asked] }), other] });
		writes("c1", 0, "Peak");
		writes("c1", 4, " latency");
		writes("c1", 4, " latency");
		expect(await within(card("d-1")).findByText("Peak latency")).toBeInTheDocument();
		expect(within(card("d-1")).getAllByTestId("harness-discussion-message")).toHaveLength(1);
		expect(within(card("d-2")).queryByTestId("harness-discussion-writing")).toBeNull();
		run({ kind: "discussions", discussions: [thread({ messages: [{ ...asked, state: undefined }, { id: "run-2:c1", at, from: "agent", text: "Peak latency" }] }), other] });
		expect(within(card("d-1")).getAllByText("Peak latency")).toHaveLength(1);
		expect(within(card("d-1")).queryByTestId("harness-discussion-writing")).toBeNull();
	});

	it("goes when its call fails, and with its turn", async () => {
		await show({ runningRunId: "run-2", discussions: [thread({ messages: [asked] })] });
		writes("c1", 0, "Half an ans");
		await screen.findByText("Half an ans");
		run({ kind: "discussion-preview-dropped", toolCallIds: ["c1"] });
		writes("c1", 11, "wer");
		expect(screen.queryByTestId("harness-discussion-writing")).toBeNull();
		writes("c2", 0, "Another half");
		await screen.findByText("Another half");
		run({ kind: "turn-ended", outcome: "aborted" });
		expect(screen.queryByTestId("harness-discussion-writing")).toBeNull();
	});
});

describe("a discussion's card", () => {
	it("is read only once its answer is on screen", async () => {
		vi.spyOn(document, "hasFocus").mockReturnValue(true);
		request.readHarnessDiscussion.mockClear();
		// happy-dom's observer never intersects: the card is open and out of sight.
		const away = await show({ discussions: [thread()] });
		expect(screen.getByTestId("harness-discussion")).toBeInTheDocument();
		expect(request.readHarnessDiscussion).not.toHaveBeenCalled();
		away.unmount();
		vi.stubGlobal("IntersectionObserver", class {
			private readonly callback: IntersectionObserverCallback;
			constructor(callback: IntersectionObserverCallback) {
				this.callback = callback;
			}
			observe(target: Element) {
				this.callback([{ isIntersecting: target.getAttribute("data-testid") === "harness-discussion-message", target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
			}
			unobserve() {}
			disconnect() {}
		});
		await show({ discussions: [thread()] });
		await waitFor(() => expect(request.readHarnessDiscussion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", discussionId: "d-1", to: at, merges: 0 }));
	});

	it("lets an extension's block answer its own chat once and load the chat's files, and stays off while the task sleeps", async () => {
		onTestFinished(resetPluginsForTests);
		request.sendHarnessButtonReply.mockReset().mockResolvedValue({ sent: true });
		request.readHarnessImage.mockReset().mockResolvedValue({ dataUrl: null });
		await act(async () => {
			await getAppRoot().plugin({
				name: "test-pick",
				inject: ["harnessMarkdownBlocks"],
				apply: (ctx: Context) => {
					ctx.harnessMarkdownBlocks.register({
						id: "x:pick",
						languages: ["pick"],
						render: (block) => <button type="button" disabled={!block.canReply} onClick={() => void Promise.all([block.reply("this one"), block.mediaUrl("shots/door.png")])}>Pick</button>,
					});
				},
			});
		});
		const discussions = [thread({ messages: [{ id: "m1", at, from: "agent", text: "```pick\na\n```" }] })];
		const awake = await show({ discussions });
		const press = new MouseEvent("click", { bubbles: true, cancelable: true });
		Object.defineProperty(press, "isTrusted", { value: true });
		const button = await within(screen.getByTestId("harness-discussion")).findByText("Pick");
		await act(async () => void button.dispatchEvent(press));
		expect(request.sendHarnessButtonReply.mock.calls.map(([params]) => params)).toEqual([expect.objectContaining({ projectId: "p1", taskId: "t1", itemId: "x:pick", text: "this one" })]);
		expect(request.readHarnessImage).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", src: "shots/door.png" });
		awake.unmount();
		await show({ discussions }, { hibernated: true });
		expect(await within(screen.getByTestId("harness-discussion")).findByText("Pick")).toBeDisabled();
	});

	it("has its field at once, keeps the words after a failure and stays in the field after a send", async () => {
		const user = userEvent.setup();
		await show({ discussions: [thread()] });
		const field = screen.getByRole("textbox", { name: "Message in this discussion" });
		request.replyHarnessDiscussion.mockRejectedValueOnce(new Error("offline"));
		await user.type(field, "Why not 60?{Enter}");
		expect(await screen.findByRole("alert")).toHaveTextContent("Not sent: offline");
		expect(field).toHaveValue("Why not 60?");
		await user.click(screen.getByTestId("harness-discussion-send"));
		await waitFor(() => expect(field).toHaveValue(""));
		expect(field).toHaveFocus();
		expect(request.replyHarnessDiscussion).toHaveBeenCalledTimes(2);
	});

	it("keeps the field of a reply on its way read-only, also after the card was folded and opened again", async () => {
		const user = userEvent.setup();
		await show({ discussions: [thread()] });
		let deliver = () => {};
		request.replyHarnessDiscussion.mockImplementationOnce(() => new Promise((done) => (deliver = () => done({ ok: true }))));
		await user.type(screen.getByTestId("harness-discussion-field"), "First{Enter}");
		await user.click(screen.getByTestId("harness-discussion-fold"));
		await user.click(await screen.findByTestId("harness-discussion-marker"));
		const field = await screen.findByTestId("harness-discussion-field");
		expect(field).toHaveAttribute("readonly");
		await user.type(field, "{Enter}");
		await act(async () => {
			deliver();
			await new Promise((done) => setTimeout(done));
		});
		expect(field).toHaveValue("");
		expect(field).not.toHaveAttribute("readonly");
		expect(request.replyHarnessDiscussion).toHaveBeenCalledTimes(1);
	});

	it("keeps words another window saved while a reply was on its way", async () => {
		const user = userEvent.setup();
		await show({ discussions: [thread()] });
		let deliver = () => {};
		request.replyHarnessDiscussion.mockImplementationOnce(() => new Promise((done) => (deliver = () => done({ ok: true }))));
		const field = screen.getByTestId("harness-discussion-field");
		await user.type(field, "First{Enter}");
		expect(field).toHaveAttribute("readonly");
		act(() => keepReplyDraft("t1", "d-1", "From another window"));
		await act(async () => deliver());
		await waitFor(() => expect(field).not.toHaveAttribute("readonly"));
		expect(field).toHaveValue("From another window");
	});

	it("leaves a card where it stands when its words are scrolled off the screen", async () => {
		const user = userEvent.setup();
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(300);
		vi.spyOn(Element.prototype, "scrollTop", "get").mockReturnValue(1000);
		vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([new DOMRect(-100, -500, 100, 20)] as unknown as DOMRectList);
		await show({ discussions: [thread(), thread({ id: "d-2" })] });
		const lower = screen.getAllByTestId("harness-discussion").find((each) => each.dataset.discussionId === "d-2") as HTMLElement;
		const { top } = lower.parentElement!.style;
		expect(top).toBe("798px");
		await user.click(within(lower).getByTestId("harness-discussion-field"));
		expect(lower.parentElement!.style.top).toBe(top);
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
});

describe("a coordinator's chat", () => {
	const questions = { open: [{ id: "q1", toolCallId: "c9", question: "Open the PR?", options: ["Yes", "No"] }], settled: [] };

	const showTopics = () => {
		const task = { id: "t1", projectId: "p1", seq: 1, agentId: DEV3_AGENT_ID, taskType: "coordinator", title: "Coordinator" } as Task;
		render(<I18nProvider><TopicsPanel ctx={{} as Context} taskId="t1" task={task} project={{ id: "p1" } as Project} tasks={[task]} presentation="docked" close={() => {}} /></I18nProvider>);
	};

	it("keeps one draft for a sheet drawn twice: a pick in Topics is what Send above the composer sends", async () => {
		request.answerHarnessQuestion.mockResolvedValue({ answered: true });
		await show({ questions: { open: [{ ...questions.open[0], items: [{ question: "Deploy?", options: ["Yes", "No"] }] }], settled: [] } }, { topicsTab: "shown" });
		showTopics();
		const card = await screen.findByTestId("topic-card");
		const dock = screen.getByTestId("harness-dock-scroll");
		fireEvent.click(within(card).getAllByTestId("topic-option")[1]);
		expect(within(dock).getAllByTestId("harness-sheet-option")[1]).toBeChecked();
		// Separate radio groups: the copy it was picked in still shows it.
		expect(within(card).getAllByTestId("topic-option")[1]).toBeChecked();
		fireEvent.click(within(dock).getByTestId("harness-sheet-send"));
		await waitFor(() => expect(request.answerHarnessQuestion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", questionId: "q1", picks: [{ options: [1] }], draft: expect.anything() }));
	});

	it("sends the words as edited in Topics from the question's card above the composer that was open all along", async () => {
		request.answerHarnessQuestion.mockResolvedValue({ answered: true });
		await show({ questions }, { topicsTab: "shown" });
		showTopics();
		const card = await screen.findByTestId("topic-card");
		const dock = within(screen.getByTestId("harness-dock-scroll"));
		const typed = (value: string) => ({ target: { value } });
		fireEvent.click(dock.getByTestId("harness-question-other"));
		fireEvent.change(dock.getByRole("textbox"), typed("Now"));
		fireEvent.change(within(card).getByTestId("topic-question-words"), typed("After the release"));
		expect(dock.getByRole("textbox")).toHaveValue("After the release");
		fireEvent.click(dock.getByTestId("harness-question-send"));
		await waitFor(() => expect(request.answerHarnessQuestion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", questionId: "q1", text: "After the release", draft: expect.anything() }));
	});

	it("counts a late answer apart from what waits, and drops it once read in another window", async () => {
		const late = (id: string, minute: number): HarnessDiscussion => {
			const said = `2026-12-27T10:0${minute}:00.000Z`;
			return { id, at: said, turn: "none", startedBy: "chat", messages: [{ id: `${id}-m`, at: said, from: "agent", text: "Merged" }] };
		};
		const [older, newer] = [late("d-2", 1), late("d-3", 2)];
		await show({ discussions: [older, newer] }, { topicsTab: "shown" });
		await waitFor(() => expect([topicCount("t1"), unreadAnswerTopics("t1")]).toEqual([0, ["d-3", "d-2"]]));
		push({ kind: "discussions", discussions: [older, { ...newer, readTo: newer.at }] });
		expect(unreadAnswerTopics("t1")).toEqual(["d-2"]);
	});

	it("counts the waiting topics while the Topics tab is hidden, and keeps the question above the composer", async () => {
		await show({ questions }, { topicsTab: "hidden" });
		expect(await screen.findByTestId("topics-waiting")).toBeTruthy();
		expect(screen.getByTestId("harness-question")).toBeTruthy();
	});

	it("asks above the composer and in Topics when set to both, and one answer closes both", async () => {
		request.answerHarnessQuestion.mockResolvedValue({ answered: true });
		await show({ questions }, { topicsTab: "shown" });
		showTopics();
		expect(await screen.findAllByTestId("topic-option")).toHaveLength(2);
		expect(screen.queryByTestId("topics-waiting")).toBeNull();
		fireEvent.click(within(screen.getByTestId("harness-question")).getByRole("button", { name: "Yes" }));
		await waitFor(() => expect(request.answerHarnessQuestion).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", questionId: "q1", option: 0, draft: expect.anything() }));
		push({ kind: "questions", questions: { open: [], settled: [{ id: "q1", toolCallId: "c9", outcome: "answered", at, answer: "Yes", question: "Open the PR?" }] } });
		await waitFor(() => expect(screen.queryByTestId("harness-question")).toBeNull());
		expect(screen.queryByTestId("topic-option")).toBeNull();
	});
});
