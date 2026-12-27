import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import type { ReviewComment } from "../../../shared/review";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { forgetReplyCommentDrafts, useReplyComments } from "../ReplyComments";
import { setChatAutoCopy } from "../selection-autocopy";

vi.mock("../../rpc", () => ({ api: { request: {} } }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("../../toast", () => ({ toast }));

const request = api.request as unknown as Record<string, ReturnType<typeof vi.fn>>;
const writeText = vi.fn();
const BOLD = "Data on real sales from marketplaces.";

function Conversation({ review, long, taskId = "t1" }: { review?: ReviewComment[]; long?: string[]; taskId?: string }) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const composerInput = useRef<HTMLTextAreaElement>(null);
	const { menu, dock } = useReplyComments({ projectId: "p1", taskId, review, scrollRef, composerInput });
	return (
		<div>
			<div ref={scrollRef} data-testid="scroller" style={{ position: "relative" }}>
				<div>
					<p data-testid="user-message" data-chat-text="">My own question</p>
					<div data-chat-text="" data-reply-quote="" data-reply-streaming="false">
						<ol>
							<li><strong>{BOLD}</strong> Shows what really sells.</li>
							<li>Second line of the reply</li>
						</ol>
					</div>
					<div data-chat-text="" data-reply-quote="" data-reply-streaming="true"><p>Streaming words</p></div>
					<div data-testid="tool-output"><p>Tool output text</p></div>
					{long && <div data-chat-text="" data-reply-quote="" data-reply-streaming="false">{long.map((line) => <p key={line}>{line}</p>)}</div>}
				</div>
				{menu}
			</div>
			{dock}
			<textarea ref={composerInput} aria-label="Message" defaultValue="Half-written draft" />
		</div>
	);
}

function renderConversation(review?: ReviewComment[], long?: string[]) {
	return render(<I18nProvider><Conversation review={review} long={long} /></I18nProvider>);
}

function selectText(startText: string, startOffset: number, endText: string, endOffset: number) {
	const find = (text: string) => {
		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue?.includes(text)) return node;
		throw new Error(text);
	};
	const range = document.createRange();
	const start = find(startText);
	range.setStart(start, startOffset);
	range.setEnd(find(endText), endOffset);
	act(() => {
		fireEvent.pointerDown(start.parentElement!);
		const selection = window.getSelection()!;
		selection.removeAllRanges();
		selection.addRange(range);
		document.dispatchEvent(new Event("selectionchange"));
		fireEvent.pointerUp(document);
	});
}

function selectBold() {
	selectText(BOLD, 0, BOLD, BOLD.length);
}

async function openComposer(user: ReturnType<typeof userEvent.setup>) {
	selectBold();
	await user.click(await screen.findByTestId("chat-text-comment"));
	return screen.getByTestId("reply-comment-composer");
}

beforeEach(() => {
	for (const name of ["addReviewComment", "updateReviewComment", "deleteReviewComment", "markReviewCommentsSent", "reopenReviewComment"]) request[name] = vi.fn().mockResolvedValue(undefined);
	request.sendAgentMessageNow = vi.fn().mockResolvedValue({ status: "held", spilledPath: null });
	toast.success.mockClear();
	toast.error.mockClear();
	writeText.mockReset().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	setChatAutoCopy(true);
	window.getSelection()?.removeAllRanges();
	forgetReplyCommentDrafts();
});

describe("comments on selected reply text", () => {
	it("quotes exactly the selection and sends it once, apart from the comment, on Send now", async () => {
		const user = userEvent.setup();
		renderConversation();
		const composer = await openComposer(user);
		expect(screen.getByTestId("reply-comment-quote")).toHaveTextContent(BOLD);
		expect(screen.getByTestId("reply-comment-quote").textContent).toBe(BOLD);
		await user.type(screen.getByRole("textbox", { name: "Ask about this text or request a change" }), "Where does this data come from?");
		await user.click(screen.getByRole("button", { name: /Send now/ }));

		expect(request.addReviewComment).toHaveBeenCalledWith(expect.objectContaining({
			taskId: "t1",
			comment: expect.objectContaining({ body: "Where does this data come from?", anchor: { kind: "chat-text", excerpt: BOLD } }),
		}));
		await waitFor(() => expect(request.sendAgentMessageNow).toHaveBeenCalledTimes(1));
		const { text } = request.sendAgentMessageNow.mock.calls[0][0] as { text: string };
		expect(text).toContain(`<quote>\n${BOLD}\n</quote>\n<comment>Where does this data come from?</comment>`);
		expect(text).not.toContain("Shows what really sells");
		expect(text).not.toContain("Second line");
		expect(composer).not.toBeInTheDocument();
		await waitFor(() => expect(request.markReviewCommentsSent).toHaveBeenCalledTimes(1));
		expect(screen.queryByTestId("reply-comments-dock")).not.toBeInTheDocument();
	});

	it("sends a comment to the chat it was written in, not to the task's main agent", async () => {
		const user = userEvent.setup();
		render(<I18nProvider><Conversation taskId="t1_chat_second" /></I18nProvider>);
		await openComposer(user);
		await user.type(screen.getByRole("textbox", { name: "Ask about this text or request a change" }), "Why?");
		await user.click(screen.getByRole("button", { name: /Send now/ }));
		await waitFor(() => expect(request.sendAgentMessageNow).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", conversation: "t1_chat_second" })));
	});

	it("adds and sends once when Send now is clicked twice before a re-render", async () => {
		const user = userEvent.setup();
		renderConversation();
		await openComposer(user);
		await user.type(screen.getByRole("textbox", { name: "Ask about this text or request a change" }), "Once");
		const sendNow = screen.getByRole("button", { name: /Send now/ });
		act(() => {
			sendNow.click();
			sendNow.click();
		});
		await waitFor(() => expect(request.markReviewCommentsSent).toHaveBeenCalledTimes(1));
		expect(request.addReviewComment).toHaveBeenCalledTimes(1);
		expect(request.sendAgentMessageNow).toHaveBeenCalledTimes(1);
	});

	it("sends a batch once when Send all is clicked twice before a re-render", async () => {
		const at = "2026-12-21T00:00:00.000Z";
		renderConversation([
			{ id: "a", body: "one", createdAt: at, anchor: { kind: "chat-text", excerpt: "x" } },
			{ id: "b", body: "two", createdAt: at, anchor: { kind: "chat-text", excerpt: "y" } },
		]);
		const sendAll = screen.getByTestId("reply-comments-send-all");
		act(() => {
			sendAll.click();
			sendAll.click();
		});
		await waitFor(() => expect(request.markReviewCommentsSent).toHaveBeenCalledTimes(1));
		expect(request.sendAgentMessageNow).toHaveBeenCalledTimes(1);
	});

	it("cancels on Escape without touching the chat draft, and focuses the draft again", async () => {
		const user = userEvent.setup();
		renderConversation();
		await openComposer(user);
		await user.type(screen.getByRole("textbox", { name: "Ask about this text or request a change" }), "never mind");
		await user.keyboard("{Escape}");
		expect(screen.queryByTestId("reply-comment-composer")).not.toBeInTheDocument();
		const draft = screen.getByRole("textbox", { name: "Message" });
		expect(draft).toHaveValue("Half-written draft");
		expect(draft).toHaveFocus();
		expect(request.addReviewComment).not.toHaveBeenCalled();
		expect(request.sendAgentMessageNow).not.toHaveBeenCalled();
	});

	it("keeps a comment whose send failed, so it can be sent again", async () => {
		const user = userEvent.setup();
		request.sendAgentMessageNow.mockRejectedValueOnce(new Error("Could not deliver"));
		renderConversation();
		await openComposer(user);
		await user.type(screen.getByRole("textbox", { name: "Ask about this text or request a change" }), "Retry me");
		await user.click(screen.getByRole("button", { name: /Send now/ }));

		await waitFor(() => expect(toast.error).toHaveBeenCalled());
		expect(request.markReviewCommentsSent).not.toHaveBeenCalled();
		expect(screen.getByTestId("reply-comment-thread")).toHaveTextContent("Retry me");
		await user.click(screen.getByTestId("inline-comment-send"));
		await waitFor(() => expect(request.markReviewCommentsSent).toHaveBeenCalledTimes(1));
		expect(request.sendAgentMessageNow).toHaveBeenCalledTimes(2);
	});

	describe("an open comment across task switches", () => {
		// The conversation is keyed by task, as TaskConversation is: a switch unmounts it.
		const view = (taskId: string) => <I18nProvider><Conversation key={taskId} taskId={taskId} /></I18nProvider>;
		const field = () => screen.getByRole("textbox", { name: "Ask about this text or request a change" });

		async function typeInA(user: ReturnType<typeof userEvent.setup>) {
			const rendered = render(view("A"));
			await openComposer(user);
			await user.type(field(), "Typed before switching");
			return rendered;
		}

		it("comes back with the exact quote and text, and nowhere else", async () => {
			const user = userEvent.setup();
			const { rerender } = await typeInA(user);
			rerender(view("B"));
			expect(screen.queryByTestId("reply-comment-composer")).not.toBeInTheDocument();
			expect(screen.queryByTestId("reply-comment-quote")).not.toBeInTheDocument();
			rerender(view("A"));
			expect(screen.getByTestId("reply-comment-quote").textContent).toBe(BOLD);
			expect(field()).toHaveValue("Typed before switching");
			await user.type(field(), ", then finished");
			await user.click(screen.getByRole("button", { name: /Send now/ }));
			await waitFor(() => expect(request.markReviewCommentsSent).toHaveBeenCalledTimes(1));
			expect(request.addReviewComment).toHaveBeenCalledTimes(1);
			expect(request.addReviewComment).toHaveBeenCalledWith(expect.objectContaining({
				taskId: "A",
				comment: expect.objectContaining({ body: "Typed before switching, then finished", anchor: { kind: "chat-text", excerpt: BOLD } }),
			}));
			expect(request.sendAgentMessageNow).toHaveBeenCalledTimes(1);
			expect(request.sendAgentMessageNow.mock.calls[0][0]).toEqual(expect.objectContaining({ taskId: "A" }));
			rerender(view("B"));
			rerender(view("A"));
			expect(screen.queryByTestId("reply-comment-composer")).not.toBeInTheDocument();
			expect(request.sendAgentMessageNow).toHaveBeenCalledTimes(1);
		});
	});
});
