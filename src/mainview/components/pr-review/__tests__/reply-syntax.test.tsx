import { render, screen, waitFor, within } from "@testing-library/react";
import { HarnessReplyMarkdown, TaskDescriptionMarkdown } from "../markdown";
import { replyCodeHighlighter, tokenLines } from "../reply-syntax";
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

	it("leaves an unknown language, no language and an oversized block plain instead of guessing", () => {
		expect(highlight("whatever", "not-a-language")).toBeNull();
		expect(highlight("whatever", "")).toBeNull();
		expect(highlight("x".repeat(10_001), "ts")).toBeNull();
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
