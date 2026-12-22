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
	it("offers the text menu for a reply selection and nothing until then", async () => {
		renderConversation();
		expect(screen.queryByTestId("chat-text-menu")).not.toBeInTheDocument();
		expect(screen.queryByTestId("reply-comments-dock")).not.toBeInTheDocument();
		selectBold();
		const menu = await screen.findByRole("menu", { name: "Text actions" });
		expect(Array.from(menu.querySelectorAll("[role=menuitem]"), (item) => item.textContent)).toEqual(["CopyAlready copied", "Copy as Markdown", "Comment on this text"]);
		expect(menu).not.toContainElement(document.activeElement as HTMLElement);
	});

	it("offers Copy without Comment for the user's own words, and nothing for a streaming reply, tool output, a selection across messages, or the composer", async () => {
		renderConversation();
		selectText("My own question", 0, "My own question", 6);
		expect(await screen.findByTestId("chat-text-copy")).toBeInTheDocument();
		expect(screen.queryByTestId("chat-text-comment")).not.toBeInTheDocument();
		for (const [from, to] of [["Streaming words", "Streaming words"], ["Tool output", "Tool output"], [BOLD, "Streaming words"]]) {
			selectText(from, 0, to, 9);
			await new Promise((resolve) => setTimeout(resolve, 10));
			expect(screen.queryByTestId("chat-text-menu"), from).not.toBeInTheDocument();
		}
		const composer = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
		act(() => {
			fireEvent.pointerDown(composer);
			composer.focus();
			composer.setSelectionRange(0, 5);
			document.dispatchEvent(new Event("selectionchange"));
			fireEvent.pointerUp(document);
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(screen.queryByTestId("chat-text-menu")).not.toBeInTheDocument();
	});

	it("drops the menu once the selection is gone", async () => {
		renderConversation();
		selectBold();
		await screen.findByTestId("chat-text-menu");
		act(() => {
			window.getSelection()!.removeAllRanges();
			document.dispatchEvent(new Event("selectionchange"));
		});
		expect(screen.queryByTestId("chat-text-menu")).not.toBeInTheDocument();
	});

	it("keeps a focused menu and its quote when focusing it drops the selection, as WebKit does", async () => {
		const user = userEvent.setup();
		renderConversation();
		selectBold();
		const comment = await screen.findByTestId("chat-text-comment");
		act(() => {
			comment.focus();
			window.getSelection()!.removeAllRanges();
			document.dispatchEvent(new Event("selectionchange"));
		});
		expect(comment).toBeInTheDocument();
		await user.keyboard("{Enter}");
		expect(screen.getByTestId("reply-comment-quote").textContent).toBe(BOLD);
	});

	it("drops a focused menu once focus leaves it with nothing selected", async () => {
		renderConversation();
		selectBold();
		const copy = await screen.findByTestId("chat-text-copy");
		act(() => {
			copy.focus();
			window.getSelection()!.removeAllRanges();
			document.dispatchEvent(new Event("selectionchange"));
		});
		act(() => screen.getByRole("textbox", { name: "Message" }).focus());
		expect(screen.queryByTestId("chat-text-menu")).not.toBeInTheDocument();
	});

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

	it("keeps a multi-line quote's line breaks", async () => {
		const user = userEvent.setup();
		renderConversation();
		selectText(BOLD, 5, "Second line of the reply", 11);
		await user.click(await screen.findByTestId("chat-text-comment"));
		expect(screen.getByTestId("reply-comment-quote").textContent).toBe("on real sales from marketplaces. Shows what really sells.\nSecond line");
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

	it("collects comments and sends them together once with Send all", async () => {
		const user = userEvent.setup();
		renderConversation();
		await openComposer(user);
		await user.type(screen.getByRole("textbox", { name: "Ask about this text or request a change" }), "First");
		await user.click(screen.getByRole("button", { name: "Add comment" }));
		await openComposer(user);
		await user.type(screen.getByRole("textbox", { name: "Ask about this text or request a change" }), "Second");
		await user.click(screen.getByRole("button", { name: "Add comment" }));

		expect(screen.getAllByTestId("reply-comment-thread")).toHaveLength(2);
		expect(request.sendAgentMessageNow).not.toHaveBeenCalled();
		const sendAll = screen.getByTestId("reply-comments-send-all");
		expect(sendAll).toHaveTextContent("Send 2 to agent");
		await user.dblClick(sendAll);

		await waitFor(() => expect(request.markReviewCommentsSent).toHaveBeenCalled());
		expect(request.sendAgentMessageNow).toHaveBeenCalledTimes(1);
		const { text } = request.sendAgentMessageNow.mock.calls[0][0] as { text: string };
		expect(text.match(/<quote>\n/g)).toHaveLength(2);
		expect(text).toContain("<comment>First</comment>");
		expect(text).toContain("<comment>Second</comment>");
		expect(screen.queryByTestId("reply-comments-dock")).not.toBeInTheDocument();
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

	it("takes a multi-line quote of exactly the limit whole and sends it uncut", async () => {
		const user = userEvent.setup();
		const first = "A".repeat(1000);
		const second = "B".repeat(998);
		renderConversation(undefined, [first, second]);
		selectText(first, 0, second, second.length);
		await user.click(await screen.findByTestId("chat-text-comment"));
		expect(screen.getByTestId("reply-comment-quote").textContent).toBe(`${first}\n\n${second}`);
		await user.type(screen.getByRole("textbox", { name: "Ask about this text or request a change" }), "All of it");
		await user.click(screen.getByRole("button", { name: /Send now/ }));
		await waitFor(() => expect(request.sendAgentMessageNow).toHaveBeenCalledTimes(1));
		const { text } = request.sendAgentMessageNow.mock.calls[0][0] as { text: string };
		expect(text).toContain(`<quote>\n${first}\n\n${second}\n</quote>`);
		expect(text).not.toContain("…");
	});

	it("says how much to select instead of cutting a quote one character over the limit", async () => {
		const user = userEvent.setup();
		const first = "A".repeat(1000);
		const second = "B".repeat(999);
		renderConversation(undefined, [first, second]);
		selectText(first, 0, second, second.length);
		const notice = await screen.findByTestId("reply-comment-too-long");
		expect(notice).toHaveTextContent("Select up to 2,000 characters to comment (2,001 selected)");
		const comment = screen.getByTestId("chat-text-comment");
		expect(comment).toHaveAttribute("aria-disabled", "true");
		await user.click(comment);
		expect(screen.getByTestId("chat-text-copy")).toBeInTheDocument();
		await user.keyboard("{Escape}");
		expect(screen.queryByTestId("chat-text-menu")).not.toBeInTheDocument();
		expect(screen.queryByTestId("reply-comment-composer")).not.toBeInTheDocument();
		expect(request.addReviewComment).not.toHaveBeenCalled();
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

		it.each([
			["Escape", async (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}")],
			["Cancel", async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Cancel" }))],
			["Add comment", async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Add comment" }))],
		])("is not brought back after %s", async (_name, finish) => {
			const user = userEvent.setup();
			const { rerender } = await typeInA(user);
			await finish(user);
			rerender(view("B"));
			rerender(view("A"));
			expect(screen.queryByTestId("reply-comment-composer")).not.toBeInTheDocument();
			expect(request.sendAgentMessageNow).not.toHaveBeenCalled();
		});
	});

	it("lists only this view's unsent comments", () => {
		const at = "2026-12-21T00:00:00.000Z";
		renderConversation([
			{ id: "a", body: "open reply note", createdAt: at, anchor: { kind: "chat-text", excerpt: "quoted" } },
			{ id: "b", body: "already sent", createdAt: at, sentAt: at, anchor: { kind: "chat-text", excerpt: "quoted" } },
			{ id: "c", body: "diff note", createdAt: at, anchor: { kind: "diff-line", fileId: "f", filePath: "a.ts", side: "newFile", startLine: 1, endLine: 1 } },
		]);
		const threads = screen.getAllByTestId("reply-comment-thread");
		expect(threads).toHaveLength(1);
		expect(threads[0]).toHaveTextContent("open reply note");
	});
});
