import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { startAutoClock } from "../../../../test-auto-clock";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { I18nProvider } from "../../i18n";
import { forgetReplyCommentDrafts, useReplyComments } from "../ReplyComments";
import { setChatAutoCopy } from "../selection-autocopy";

vi.mock("../../rpc", () => ({ api: { request: {} } }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("../../toast", () => ({ toast }));

const writeText = vi.fn();

/** user-event installs its own clipboard on setup; the copies here are read from this mock instead. */
function setupUser() {
	const user = userEvent.setup();
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	return user;
}

function Conversation({ taskId = "t1", loading = false }: { taskId?: string; loading?: boolean }) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const composerInput = useRef<HTMLTextAreaElement>(null);
	const { menu, dock } = useReplyComments({ projectId: "p1", taskId, review: undefined, scrollRef, composerInput });
	if (loading) return <p>Loading</p>;
	return (
		<div>
			<div ref={scrollRef} data-testid="scroller" style={{ position: "relative" }}>
				<div>
					<p data-chat-text="">My **own** words</p>
					<div data-chat-text="" data-reply-quote="" data-reply-streaming="false">
						<p>Need <strong>sales data</strong> and <a href="https://example.com/docs">the docs</a>.</p>
						<ol>
							<li>Export <strong>90 days</strong>.</li>
							<li>Compare categories.</li>
						</ol>
						<div className="dev3-reply-code"><div data-quote-skip=""><button type="button">Copy code</button></div><div data-streamdown="code-block" data-language="ts"><pre><code>{"const a = 1;\nconst b = 2;"}</code></pre></div></div>
					</div>
				</div>
				{menu}
			</div>
			{dock}
			<textarea ref={composerInput} aria-label="Message" defaultValue="draft" />
		</div>
	);
}

const view = (taskId = "t1", loading = false) => <I18nProvider><Conversation key={taskId} taskId={taskId} loading={loading} /></I18nProvider>;

function textNode(text: string): Text {
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue?.includes(text)) return node as Text;
	throw new Error(text);
}

function rangeOf(from: string, to: string): Range {
	const start = textNode(from);
	const end = textNode(to);
	const range = document.createRange();
	range.setStart(start, start.nodeValue!.indexOf(from));
	range.setEnd(end, end.nodeValue!.indexOf(to) + to.length);
	return range;
}

function setSelection(range: Range | null) {
	const selection = window.getSelection()!;
	selection.removeAllRanges();
	if (range) selection.addRange(range);
	document.dispatchEvent(new Event("selectionchange"));
}

/** A drag with the mouse: press in the text, select, release. */
function dragSelect(from: string, to: string, pointerType = "mouse") {
	act(() => {
		fireEvent.pointerDown(textNode(from).parentElement!, { button: 0, pointerType });
		setSelection(rangeOf(from, to));
		fireEvent.pointerUp(document, { button: 0, pointerType });
	});
}

async function settle(ms = 0) {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});
}

function rightClick(target: Element, { inSelection = false, shift = false, webkitWord = false } = {}) {
	vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([{ left: 0, right: 500, top: 0, bottom: 500 }] as unknown as DOMRectList);
	const point = inSelection ? { clientX: 10, clientY: 10 } : { clientX: 900, clientY: 900 };
	let event!: MouseEvent;
	act(() => {
		fireEvent.pointerDown(target, { button: 2, ...point });
		// WebKit selects the word under the pointer before it sends contextmenu.
		if (webkitWord) setSelection(rangeOf(target.textContent!.slice(0, 4), target.textContent!.slice(0, 4)));
		event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, shiftKey: shift, ...point });
		target.dispatchEvent(event);
	});
	return event;
}

beforeEach(() => {
	writeText.mockReset().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	toast.error.mockClear();
	setChatAutoCopy(true);
	window.getSelection()?.removeAllRanges();
	forgetReplyCommentDrafts();
});

afterEach(() => vi.restoreAllMocks());

describe("automatic copy of a finished selection", () => {
	it("copies a finished mouse selection once, as plain text, and says so in the menu", async () => {
		render(view());
		dragSelect("sales", "the do");
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("sales data and the do"));
		expect(await screen.findByTestId("chat-text-auto-copied")).toHaveTextContent("Already copied");
		act(() => {
			fireEvent.pointerDown(textNode("sales").parentElement!, { button: 0 });
			fireEvent.pointerUp(document, { button: 0 });
		});
		await settle();
		expect(writeText).toHaveBeenCalledTimes(1);
	});

	it("never writes plain text over an explicit Copy as Markdown", async () => {
		startAutoClock();
		const user = setupUser();
		render(view());
		dragSelect("sales", "the do");
		await screen.findByTestId("chat-text-auto-copied");
		await user.click(screen.getByTestId("chat-text-copy-markdown"));
		await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("**sales data** and [the do](https://example.com/docs)"));
		act(() => {
			fireEvent.pointerUp(document, { button: 0 });
			document.dispatchEvent(new Event("selectionchange"));
		});
		await settle(250);
		expect(writeText).toHaveBeenCalledTimes(2);
		expect(window.getSelection()!.toString()).toBe("sales data and the do");
	});

	it("copies nothing by itself when turned off, while the menu still copies", async () => {
		const user = setupUser();
		setChatAutoCopy(false);
		render(view());
		dragSelect("sales", "the do");
		await screen.findByTestId("chat-text-menu");
		await settle();
		expect(writeText).not.toHaveBeenCalled();
		expect(screen.queryByTestId("chat-text-auto-copied")).not.toBeInTheDocument();
		await user.click(screen.getByTestId("chat-text-copy"));
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("sales data and the do"));
		expect(await screen.findByTestId("chat-text-copy")).toHaveTextContent("Copied");
		// A polite live region, not role=status: the chat already owns status rows.
		expect(screen.getByTestId("chat-text-announcement")).toHaveTextContent("Copied");
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	it("copies a keyboard selection, but never one code made or a touch selection", async () => {
		startAutoClock();
		render(view());
		act(() => {
			fireEvent.keyDown(document.body, { key: "ArrowRight", shiftKey: true });
			setSelection(rangeOf("Compare", "categories"));
		});
		await settle(250);
		expect(writeText).toHaveBeenCalledWith("Compare categories");

		writeText.mockClear();
		act(() => {
			fireEvent.pointerDown(document.body, { button: 0 });
			fireEvent.pointerUp(document, { button: 0 });
		});
		await settle();
		act(() => setSelection(rangeOf("Export", "days")));
		await settle(250);
		expect(writeText).not.toHaveBeenCalled();
		expect(screen.queryByTestId("chat-text-menu")).not.toBeInTheDocument();

		dragSelect("Export", "days", "touch");
		expect(await screen.findByTestId("chat-text-menu")).toBeInTheDocument();
		expect(writeText).not.toHaveBeenCalled();
	});

	it("stays silent when the clipboard refuses an automatic copy", async () => {
		writeText.mockRejectedValue(new Error("denied"));
		render(view());
		dragSelect("sales", "the do");
		await screen.findByTestId("chat-text-menu");
		await settle();
		expect(toast.error).not.toHaveBeenCalled();
		expect(screen.queryByTestId("chat-text-auto-copied")).not.toBeInTheDocument();
	});
});

describe("right-click", () => {
	it("on the selection keeps it and acts on it", async () => {
		const user = setupUser();
		render(view());
		dragSelect("sales", "the do");
		await screen.findByTestId("chat-text-menu");
		writeText.mockClear();
		const event = rightClick(textNode("sales").parentElement!, { inSelection: true });
		expect(event.defaultPrevented).toBe(true);
		expect(screen.getByTestId("chat-text-menu")).toHaveAttribute("data-origin", "selection");
		expect(window.getSelection()!.toString()).toBe("sales data and the do");
		expect(screen.getByTestId("chat-text-auto-copied")).toBeInTheDocument();
		await user.click(screen.getByTestId("chat-text-copy-markdown"));
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("**sales data** and [the do](https://example.com/docs)"));
	});

	it("elsewhere acts on the clicked block and drops WebKit's word and any older selection", async () => {
		startAutoClock();
		const user = setupUser();
		render(view());
		dragSelect("sales", "the do");
		await screen.findByTestId("chat-text-menu");
		writeText.mockClear();
		const item = textNode("Export").parentElement!;
		const event = rightClick(item, { webkitWord: true });
		expect(event.defaultPrevented).toBe(true);
		expect(screen.getByTestId("chat-text-menu")).toHaveAttribute("data-origin", "block");
		expect(screen.getByTestId("chat-text-target")).toBeInTheDocument();
		expect(window.getSelection()!.isCollapsed).toBe(true);
		await settle(250);
		expect(writeText).not.toHaveBeenCalled();
		await user.click(screen.getByTestId("chat-text-copy-markdown"));
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("1. Export **90 days**."));
	});

	it("comments on the clicked block's text and on nothing for the user's own words", async () => {
		const user = setupUser();
		render(view());
		rightClick(textNode("Compare").parentElement!);
		await user.click(screen.getByTestId("chat-text-comment"));
		expect(screen.getByTestId("reply-comment-quote").textContent).toBe("Compare categories.");
		expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("draft");

		rightClick(textNode("My **own**").parentElement!);
		expect(screen.getByTestId("chat-text-copy")).toBeInTheDocument();
		expect(screen.queryByTestId("chat-text-comment")).not.toBeInTheDocument();
		await user.click(screen.getByTestId("chat-text-copy-markdown"));
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("My **own** words"));
	});

	it("copies a whole fence as Markdown and leaves the code header's own menu native", async () => {
		const user = setupUser();
		render(view());
		const header = rightClick(screen.getByRole("button", { name: "Copy code" }));
		expect(header.defaultPrevented).toBe(false);
		expect(screen.queryByTestId("chat-text-menu")).not.toBeInTheDocument();
		rightClick(textNode("const a").parentElement!);
		await user.click(screen.getByTestId("chat-text-copy-markdown"));
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("```ts\nconst a = 1;\nconst b = 2;\n```"));
	});

	it("works on a transcript that mounts after a loading state", () => {
		const { rerender } = render(view("t1", true));
		rerender(view("t1", false));
		expect(rightClick(textNode("Compare").parentElement!).defaultPrevented).toBe(true);
		expect(screen.getByTestId("chat-text-menu")).toHaveAttribute("data-origin", "block");
	});

	it("leaves Shift+right-click and the composer to the native menu", () => {
		render(view());
		expect(rightClick(textNode("Compare").parentElement!, { shift: true }).defaultPrevented).toBe(false);
		expect(rightClick(screen.getByRole("textbox", { name: "Message" })).defaultPrevented).toBe(false);
		expect(screen.queryByTestId("chat-text-menu")).not.toBeInTheDocument();
	});

	it("reports a refused copy and closes", async () => {
		const user = setupUser();
		writeText.mockRejectedValue(new Error("denied"));
		render(view());
		rightClick(textNode("Compare").parentElement!);
		await user.click(screen.getByTestId("chat-text-copy"));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not copy"));
		expect(screen.queryByTestId("chat-text-menu")).not.toBeInTheDocument();
	});
});

describe("keyboard and scope", () => {
	it("opens from the menu key with focus on Copy, moves with the arrows and closes on Escape", async () => {
		const user = setupUser();
		render(view());
		dragSelect("sales", "the do");
		await screen.findByTestId("chat-text-menu");
		act(() => {
			screen.getByRole("textbox", { name: "Message" }).focus();
		});
		act(() => {
			textNode("sales").parentElement!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
		});
		expect(screen.getByTestId("chat-text-copy")).toHaveFocus();
		await user.keyboard("{ArrowDown}");
		expect(screen.getByTestId("chat-text-copy-markdown")).toHaveFocus();
		await user.keyboard("{ArrowUp}{ArrowUp}");
		expect(screen.getByTestId("chat-text-comment")).toHaveFocus();
		await user.keyboard("{Escape}");
		expect(screen.queryByTestId("chat-text-menu")).not.toBeInTheDocument();
		expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
	});

	it("never carries a menu into another chat", async () => {
		const { rerender } = render(view("t1"));
		rightClick(textNode("Compare").parentElement!);
		expect(screen.getByTestId("chat-text-menu")).toBeInTheDocument();
		rerender(view("t2"));
		expect(screen.queryByTestId("chat-text-menu")).not.toBeInTheDocument();
		expect(screen.queryByTestId("chat-text-target")).not.toBeInTheDocument();
	});
});
