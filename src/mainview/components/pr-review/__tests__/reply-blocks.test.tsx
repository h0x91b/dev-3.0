import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { HarnessReplyMarkdown, TaskDescriptionMarkdown } from "../markdown";
import { codeLanguageName, fenceOf, proseColumns } from "../reply-blocks";
import { I18nProvider } from "../../../i18n";

const clipboard = vi.hoisted(() => ({ copyTextToClipboard: vi.fn(async (_text: string) => true) }));
vi.mock("../../../utils/clipboard", () => clipboard);
vi.mock("../../../rpc", () => ({ api: { request: { readHarnessImage: vi.fn(async () => ({ dataUrl: null })) } }, isElectrobun: false }));

function renderReply(body: string) {
	render(
		<I18nProvider>
			<HarnessReplyMarkdown body={body} projectId="p1" taskId="t1" />
		</I18nProvider>,
	);
	return screen.getByTestId("harness-reply-markdown");
}

beforeEach(() => {
	clipboard.copyTextToClipboard.mockReset();
	clipboard.copyTextToClipboard.mockResolvedValue(true);
});

afterEach(() => vi.useRealTimers());

describe("reply code blocks", () => {
	it("frames a fence with its spelled-out language and a Copy button over the code", () => {
		const reply = renderReply("Intro\n\n```ts\nconst a = 1;\nconst b = 2;\n```");
		const frame = within(reply).getByTestId("harness-reply-code");

		expect(frame).toHaveAttribute("data-language", "typescript");
		expect(frame.querySelector(".dev3-reply-code-lang")).toHaveTextContent("typescript");
		expect(frame.querySelector("pre")).toHaveTextContent("const a = 1;");
		expect(within(frame).getByRole("button", { name: "Copy typescript code" })).toBeInTheDocument();
	});

	it("copies the fence's source and says so until the moment passes", async () => {
		vi.useFakeTimers();
		const reply = renderReply("```sh\nbun run lint\nbun run test\n```");
		const button = within(reply).getByTestId("harness-reply-code-copy");

		await act(async () => void fireEvent.click(button));

		expect(clipboard.copyTextToClipboard).toHaveBeenCalledWith("bun run lint\nbun run test");
		const shown = () => button.querySelector("[data-on]");
		expect(button).toHaveAttribute("data-state", "copied");
		expect(shown()).toHaveTextContent(/^Copied$/);
		// The name holds still on the focused button; only the status line announces the copy, once.
		expect(button).toHaveAccessibleName("Copy shell code");
		expect(screen.getByRole("status")).toHaveTextContent("Copied");

		await act(async () => void vi.advanceTimersByTime(1600));
		expect(button).not.toHaveAttribute("data-state");
		expect(shown()).toHaveTextContent(/^Copy$/);
		expect(screen.getByRole("status")).toBeEmptyDOMElement();
	});

	it("says when the copy failed", async () => {
		clipboard.copyTextToClipboard.mockResolvedValue(false);
		const reply = renderReply("```\nplain\n```");
		const button = within(reply).getByTestId("harness-reply-code-copy");

		expect(button).toHaveAccessibleName("Copy code");
		await act(async () => void fireEvent.click(button));

		expect(button).toHaveAttribute("data-state", "failed");
		expect(button.querySelector("[data-on]")).toHaveTextContent(/^Failed$/);
		// All three labels sit in one cell, so the button keeps one width through every state.
		expect([...button.querySelectorAll(".dev3-reply-code-label > span")].map((label) => label.textContent)).toEqual(["Copy", "Copied", "Failed"]);
		expect(button).toHaveAccessibleName("Copy code");
		expect(screen.getByRole("status")).toHaveTextContent("Could not copy");
	});

	it("names a fence without a language plainly", () => {
		const reply = renderReply("```\nplain\n```");
		expect(within(reply).getByTestId("harness-reply-code").querySelector(".dev3-reply-code-lang")).toHaveTextContent("code");
	});

	it("names a streamed fence only once its opening line is complete, never by a half-typed tag", () => {
		const { rerender } = render(<I18nProvider><HarnessReplyMarkdown body={"Hi\n\n```typ"} projectId="p1" taskId="t1" streaming /></I18nProvider>);
		const label = () => screen.getByTestId("harness-reply-code").querySelector(".dev3-reply-code-lang");
		expect(label()).toHaveTextContent(/^code$/);

		rerender(<I18nProvider><HarnessReplyMarkdown body={"Hi\n\n```typescript"} projectId="p1" taskId="t1" streaming /></I18nProvider>);
		expect(label()).toHaveTextContent(/^code$/);

		rerender(<I18nProvider><HarnessReplyMarkdown body={"Hi\n\n```typescript\n"} projectId="p1" taskId="t1" streaming /></I18nProvider>);
		expect(label()).toHaveTextContent("typescript");
	});

	it("frames every fence of a reply, and leaves inline code and tables unframed", () => {
		const reply = renderReply("Use `x`.\n\n```js\na\n```\n\n| A | B |\n| --- | ---: |\n| 1 | 2 |\n\n```py\nb\n```");

		expect(within(reply).getAllByTestId("harness-reply-code").map((frame) => frame.dataset.language)).toEqual(["javascript", "python"]);
		expect(reply.querySelector("[data-streamdown='inline-code']")?.closest("[data-testid='harness-reply-code']")).toBeNull();
		const table = reply.querySelector("[data-streamdown='table-wrapper'] table");
		expect(table).not.toBeNull();
		// The fence's `---:` reaches the cell as an inline style, which outranks the reply's `text-align: start`.
		expect((table?.querySelector("td:last-child") as HTMLElement | null)?.style.textAlign).toBe("right");
	});

	it("keeps the frame to agent replies: a task description's fence stays as it was", () => {
		render(
			<I18nProvider>
				<TaskDescriptionMarkdown body={"```ts\nconst a = 1;\n```"} projectId="p1" taskId="t1" />
			</I18nProvider>,
		);
		const description = screen.getByTestId("task-description-markdown");
		expect(description.querySelector("pre")).not.toBeNull();
		expect(within(description).queryByTestId("harness-reply-code")).toBeNull();
	});
});

describe("reply tables", () => {
	function scrollBox(el: HTMLElement, { scrollWidth, clientWidth, scrollLeft }: { scrollWidth: number; clientWidth: number; scrollLeft: number }) {
		Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
		Object.defineProperty(el, "clientWidth", { configurable: true, value: clientWidth });
		el.scrollLeft = scrollLeft;
		fireEvent.scroll(el);
	}

	it("marks short values so they never break, and leaves prose cells to wrap", () => {
		const reply = renderReply("| Option | Risk |\n| --- | --- |\n| Retry rm | Hides the race; slow machines still fail after the budget runs out. |");
		const [short, prose] = [...reply.querySelectorAll("td")];

		expect(short).toHaveAttribute("data-short");
		expect(prose).not.toHaveAttribute("data-short");
		expect(prose).toHaveAttribute("data-streamdown", "table-cell");
	});

	it("counts the columns that hold prose, so a lone one may shrink further", () => {
		const reply = renderReply("| Job | Notes |\n| --- | --- |\n| test:bun | Retries the delete twice while ConPTY lets go of the folder |\n| test:cli | — |");
		expect(reply.querySelector("table")).toHaveAttribute("data-prose-columns", "1");
		const cell = (text: string) => ({ type: "element", tagName: "td", children: [{ type: "text", value: text }] });
		const long = "a sentence that is clearly longer than a value";
		expect(proseColumns({ type: "element", tagName: "table", children: [{ type: "element", tagName: "tr", children: [cell(long), cell("x"), cell(long)] }] })).toBe(2);
		expect(proseColumns(undefined)).toBe(0);
	});

	it("stays out of the tab order while the table fits", () => {
		const reply = renderReply("| A | B |\n| --- | --- |\n| 1 | 2 |");
		const scroller = within(reply).getByTestId("harness-reply-table");

		expect(scroller.querySelector("table")).not.toBeNull();
		expect(scroller).not.toHaveAttribute("tabindex");
		expect(scroller).not.toHaveAttribute("role");
		expect(scroller).not.toHaveAttribute("data-hidden-right");
	});

	it("becomes a focusable region with a faded hidden side once it scrolls sideways", () => {
		const reply = renderReply("| A | B |\n| --- | --- |\n| 1 | 2 |");
		const scroller = within(reply).getByTestId("harness-reply-table");

		act(() => scrollBox(scroller, { scrollWidth: 800, clientWidth: 400, scrollLeft: 0 }));
		expect(scroller).toHaveAttribute("tabindex", "0");
		expect(scroller).toHaveAttribute("role", "region");
		expect(scroller).toHaveAccessibleName("Wide table");
		expect(scroller).toHaveAttribute("data-hidden-right");
		expect(scroller).not.toHaveAttribute("data-hidden-left");

		act(() => scrollBox(scroller, { scrollWidth: 800, clientWidth: 400, scrollLeft: 400 }));
		expect(scroller).toHaveAttribute("data-hidden-left");
		expect(scroller).not.toHaveAttribute("data-hidden-right");
	});
});

describe("fenceOf / codeLanguageName", () => {
	it("reads the source and language off a pre node, without the trailing newline", () => {
		const node = { type: "element", tagName: "pre", children: [{ type: "element", tagName: "code", properties: { className: ["language-rs"] }, children: [{ type: "text", value: "fn main() {}\n" }] }] };
		expect(fenceOf(node)).toEqual({ code: "fn main() {}", language: "rs" });
		expect(fenceOf(undefined)).toEqual({ code: "", language: "" });
	});

	it("holds the language back while the fence has not left its opening line", () => {
		const pre = (endLine: number) => ({ type: "element", tagName: "pre", position: { start: { line: 1 }, end: { line: endLine } }, children: [{ type: "element", tagName: "code", properties: { className: ["language-ty"] }, children: [] }] });
		expect(fenceOf(pre(1)).language).toBe("");
		expect(fenceOf(pre(2)).language).toBe("ty");
	});

	it("spells out common short tags and keeps the rest as written, lowercased", () => {
		expect(codeLanguageName("ts")).toBe("typescript");
		expect(codeLanguageName("YML")).toBe("yaml");
		expect(codeLanguageName("Go")).toBe("go");
		expect(codeLanguageName("")).toBe("");
	});
});
