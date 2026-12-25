import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { CommentMarkdown, MarkdownDocument, TaskDescriptionMarkdown } from "../markdown";
import { I18nProvider } from "../../../i18n";
import { installImmediateIntersectionObserver } from "../../../test-utils/immediate-intersection";

const mermaid = vi.hoisted(() => ({
	initialize: vi.fn(),
	render: vi.fn(),
}));

vi.mock("@streamdown/mermaid", () => ({
	createMermaidPlugin: () => ({
		name: "mermaid",
		type: "diagram",
		language: "mermaid",
		getMermaid: (config?: unknown) => {
			if (config) mermaid.initialize(config);
			return mermaid;
		},
	}),
}));

installImmediateIntersectionObserver();

beforeEach(() => {
	vi.clearAllMocks();
	mermaid.render.mockResolvedValue({
		svg: '<svg data-testid="rendered-mermaid" role="graphics-document"></svg>',
		diagramType: "flowchart-v2",
	});
});

describe("CommentMarkdown", () => {
	it("sanitizes scripts, event handlers, and styles", () => {
		render(
			<CommentMarkdown
				body={'hello <script>alert(1)</script> <style>body{display:none}</style><img src="x" onerror="alert(2)" style="color:red">'}
			/>,
		);
		const container = screen.getByTestId("pr-comment-markdown");

		expect(container.querySelector("script")).toBeNull();
		expect(container.querySelector("style")).toBeNull();
		expect(container.querySelector("[onerror]")).toBeNull();
		expect(container.querySelector("[style]")).toBeNull();
	});

	it("neutralizes javascript links and opens safe links externally", () => {
		render(<CommentMarkdown body={"[unsafe](javascript:alert(1)) [docs](https://example.com)"} />);

		expect(screen.getByText(/unsafe/).closest("a")).toBeNull();
		expect(screen.getByRole("link", { name: "docs" })).toHaveAttribute("href", "https://example.com/");
		expect(screen.getByRole("link", { name: "docs" })).toHaveAttribute("target", "_blank");
		expect(screen.getByRole("link", { name: "docs" })).toHaveAttribute("rel", "noopener noreferrer");
	});

	it("keeps unsafe schemes out of href, written plainly or wrapped as a token", () => {
		const unsafe = [
			"data:text/html,<script>alert(1)</script>",
			"vbscript:msgbox(1)",
			"file:///etc/passwd",
			"views://mainview/index.html",
		];
		const body = unsafe
			.flatMap((url, index) => [
				`[plain${index}](${url})`,
				`[wrapped${index}](https://dev3.invalid/0/${encodeURIComponent(url)})`,
			])
			.join(" ");
		render(<CommentMarkdown body={body} />);

		for (const link of screen.getByTestId("pr-comment-markdown").querySelectorAll("a")) {
			expect(link.getAttribute("href") ?? "").not.toMatch(/^(?:data|vbscript|file|views|javascript):/i);
		}
	});
});

describe("MarkdownDocument", () => {
	it("renders Mermaid fences with the secure Neo configuration", async () => {
		render(<MarkdownDocument body={"```mermaid\nflowchart LR\nA --> B\n```"} />);

		await waitFor(() => expect(mermaid.render).toHaveBeenCalled());
		expect(await screen.findByRole("img", { name: "Mermaid chart" })).toBeInTheDocument();
		expect(screen.getByTestId("rendered-mermaid")).toBeInTheDocument();
		expect(mermaid.initialize).toHaveBeenCalledWith(expect.objectContaining({
			look: "neo",
			securityLevel: "strict",
			sequence: {
				useMaxWidth: false,
				wrap: true,
			},
			startOnLoad: false,
			suppressErrorRendering: true,
		}));
		expect(screen.queryByText("flowchart LR")).not.toBeInTheDocument();
	});
});

describe("TaskDescriptionMarkdown", () => {
	function renderDescription(body: string) {
		render(
			<I18nProvider>
				<TaskDescriptionMarkdown body={body} projectId="p1" taskId="t1" />
			</I18nProvider>,
		);
		return screen.getByTestId("task-description-markdown");
	}

	it("shows raw HTML as literal text and never executes it", () => {
		const container = renderDescription(
			'Fix <TaskCard> now <img src="x" onerror="alert(1)">\n\n<script>alert(2)</script>\n\n<div onclick="x()">block</div>',
		);

		expect(container.querySelector("script, img, div[onclick], taskcard")).toBeNull();
		expect(container.textContent).toContain("Fix <TaskCard> now");
		expect(container.textContent).toContain("<script>alert(2)</script>");
	});
});
