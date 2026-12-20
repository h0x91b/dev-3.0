import { act, render, screen, waitFor, within } from "@testing-library/react";
import { HarnessReplyMarkdown, TaskDescriptionMarkdown } from "../markdown";
import { cachedSyntaxChars, highlightReply, replyCodeHighlighter, resetReplyHighlighter, tokenLines } from "../reply-syntax";
import { I18nProvider } from "../../../i18n";

vi.mock("../../../rpc", () => ({ api: { request: { readHarnessImage: vi.fn(async () => ({ dataUrl: null })) } }, isElectrobun: false }));

const highlight = (code: string, language: string) => replyCodeHighlighter.highlight({ code, language: language as never, themes: ["github-light", "github-dark"] });

describe("replyCodeHighlighter", () => {
	it("colours each role from the theme's syntax tokens, line by line", () => {
		const result = highlight("const a = 'x'; // note\nreturn 42;", "ts");
		const [first, second] = result?.tokens ?? [];

		expect(first).toContainEqual({ content: "const", color: "rgb(var(--syntax-keyword))" });
		expect(first).toContainEqual({ content: "'x'", color: "rgb(var(--syntax-string))" });
		expect(first).toContainEqual({ content: "// note", color: "rgb(var(--syntax-comment))" });
		expect(second).toContainEqual({ content: "42", color: "rgb(var(--syntax-number))" });
		expect(result?.tokens.flat().map((token) => token.color).filter((color) => color && !color.startsWith("rgb(var(--"))).toEqual([]);
	});

	it("reads the short tags agents write, and colours diff lines as additions and deletions", () => {
		expect(highlight("echo hi", "sh")).not.toBeNull();
		expect(highlight("key: 1", "yml")).not.toBeNull();
		const diff = highlight("+added\n-removed", "diff")?.tokens ?? [];
		expect(diff[0]).toContainEqual({ content: "+added", color: "rgb(var(--success-strong))" });
		expect(diff[1]).toContainEqual({ content: "-removed", color: "rgb(var(--danger-strong))" });
	});

	it("returns plain lines, never null, for an unknown language, no language and an oversized block", () => {
		const plain = { tokens: [[{ content: "one" }], [], [{ content: "two" }]] };
		expect(highlight("one\n\ntwo", "not-a-language")).toEqual(plain);
		expect(highlight("one\n\ntwo", "")).toEqual(plain);
		expect(highlight("x".repeat(10_001), "ts")).toEqual({ tokens: [[{ content: "x".repeat(10_001) }]] });
	});

	it("bounds its cache by the code it holds, however many prefixes a streamed block passes through", () => {
		const block = Array.from({ length: 800 }, (_, i) => `const value${i} = ${i}; // line ${i}`).join("\n");
		for (let end = 500; end <= block.length; end += 500) highlight(block.slice(0, end), "ts");
		expect(cachedSyntaxChars()).toBeLessThanOrEqual(256 * 1024);
	});

	it("keeps empty lines as their own lines", () => {
		const root = { type: "root", children: [{ type: "element", properties: { className: ["hljs-title", "class_"] }, children: [{ type: "text", value: "A\n\nB" }] }] };
		expect(tokenLines(root)).toEqual([
			[{ content: "A", color: "rgb(var(--syntax-type))" }],
			[],
			[{ content: "B", color: "rgb(var(--syntax-type))" }],
		]);
	});
});

describe("a large block while it streams", () => {
	beforeEach(() => {
		resetReplyHighlighter();
		vi.useFakeTimers();
	});
	afterEach(() => vi.useRealTimers());

	const lines = (count: number) => Array.from({ length: count }, (_, i) => `const value${i} = ${i};`).join("\n");

	it("shows new lines plain at once and colours them in at most every 200ms, with the latest code", () => {
		const done = vi.fn();
		highlightReply({ code: lines(300), language: "ts" as never }, done);

		const grown = highlightReply({ code: `${lines(300)}\nconst late = 1;`, language: "ts" as never }, done);
		const newest = `${lines(300)}\nconst late = 1;\nconst later = 2;`;
		const again = highlightReply({ code: newest, language: "ts" as never }, done);

		expect(grown.tokens[0]).toContainEqual({ content: "const", color: "rgb(var(--syntax-keyword))" });
		expect(again.tokens[again.tokens.length - 1]).toEqual([{ content: "const later = 2;" }]);
		expect(done).not.toHaveBeenCalled();

		vi.advanceTimersByTime(200);
		expect(done).toHaveBeenCalledTimes(1);
		const coloured = done.mock.calls[0][0] as { tokens: { content: string; color?: string }[][] };
		expect(coloured.tokens).toHaveLength(newest.split("\n").length);
		expect(coloured.tokens[coloured.tokens.length - 1]).toContainEqual({ content: "const", color: "rgb(var(--syntax-keyword))" });
	});

	it("still colours a small block, or one with no callback to answer later, on the spot", () => {
		highlightReply({ code: "const a = 1;", language: "ts" as never }, vi.fn());
		expect(highlightReply({ code: "const a = 1;\nlet b = 2;", language: "ts" as never }, vi.fn()).tokens[1]).toContainEqual({ content: "let", color: "rgb(var(--syntax-keyword))" });
		highlightReply({ code: lines(300), language: "ts" as never });
		const tail = highlightReply({ code: `${lines(300)}\nlet c = 3;`, language: "ts" as never }).tokens;
		expect(tail[tail.length - 1]).toContainEqual({ content: "let", color: "rgb(var(--syntax-keyword))" });
	});
});

describe("highlighting in a reply", () => {
	it("colours a reply's fence through Streamdown and still copies the raw source", async () => {
		render(
			<I18nProvider>
				<HarnessReplyMarkdown body={"```ts\nconst a = 1;\n```"} projectId="p1" taskId="t1" />
			</I18nProvider>,
		);
		const frame = screen.getByTestId("harness-reply-code");

		await waitFor(() => {
			const keyword = within(frame).getByText("const");
			expect(keyword.getAttribute("style")).toContain("--sdm-c: rgb(var(--syntax-keyword))");
		});
		expect(frame.querySelector("pre")).toHaveTextContent("const a = 1;");
	});

	it("keeps an unlabeled fence growing while the reply streams", async () => {
		const reply = (body: string) => (
			<I18nProvider>
				<HarnessReplyMarkdown body={body} projectId="p1" taskId="t1" streaming />
			</I18nProvider>
		);
		// Streamdown loads its highlighted body lazily; until then a fallback that follows the code is on screen.
		const { rerender } = render(reply("```ts\nconst warm = 1;\n```"));
		await waitFor(() => expect(within(screen.getByTestId("harness-reply-code")).getByText("const").getAttribute("style")).toContain("--syntax-keyword"));
		await act(async () => void rerender(reply("```\nalpha_one")));
		const pre = () => screen.getByTestId("harness-reply-code").querySelector("pre");
		await waitFor(() => expect(pre()).toHaveTextContent("alpha_one"));

		for (const body of ["```\nalpha_one\nbeta_two", "```\nalpha_one\nbeta_two\ngamma"]) {
			await act(async () => void rerender(reply(body)));
		}
		await waitFor(() => expect(pre()).toHaveTextContent("alpha_onebeta_twogamma"));
	});

	it("leaves a task description's fence monochrome", async () => {
		render(
			<I18nProvider>
				<TaskDescriptionMarkdown body={"```ts\nconst a = 1;\n```"} projectId="p1" taskId="t1" />
			</I18nProvider>,
		);
		const pre = await screen.findByText(/const a = 1;/);
		expect(screen.getByTestId("task-description-markdown").innerHTML).not.toContain("--syntax-");
		expect(pre).toBeInTheDocument();
	});
});
