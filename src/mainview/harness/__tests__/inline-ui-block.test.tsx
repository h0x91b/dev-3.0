import { render, screen, waitFor, within } from "@testing-library/react";
import { startAutoClock } from "../../../../test-auto-clock";
import { HarnessReplyMarkdown, TaskDescriptionMarkdown } from "../../components/pr-review/markdown";
import { I18nProvider } from "../../i18n";
import { resetPluginsForTests } from "../../plugins/runtime";

const request = vi.hoisted(() => ({
	readHarnessImage: vi.fn(async () => ({ dataUrl: null })),
	resolveTaskPrRefs: vi.fn(async () => ({})),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const ids = { projectId: "p1", taskId: "t1" };
const reply = (body: string, streaming = false) => (
	<I18nProvider>
		<HarnessReplyMarkdown {...ids} body={body} streaming={streaming} />
	</I18nProvider>
);
const fence = (html: string) => `Status:\n\n\`\`\`dev3\n${html}\n\`\`\`\n\nDone.`;

beforeEach(() => resetPluginsForTests());

describe("```dev3 inline UI blocks in a harness reply", () => {
	it("draws the sanitized block inside the kit scope, with no code frame around it", async () => {
		render(reply(fence(`<div class="card fixed inset-0"><span class="pill success">ok</span><script>alert(1)</script></div>`)));
		const block = await screen.findByTestId("harness-ui-block");
		expect(block).toHaveClass("dev3-ui", "dev3-block");
		expect(block.querySelector(".card")).not.toBeNull();
		expect(block.querySelector(".card")!.className).toBe("card");
		expect(within(block).getByText("ok")).toHaveClass("pill", "success");
		expect(block.querySelector("script")).toBeNull();
		expect(block.dataset.dev3Stripped).toBe("1");
		expect(block.closest("pre")).toBeNull();
		expect(screen.queryByText(/<div class/)).toBeNull();
		expect(screen.getByText("Done.")).toBeInTheDocument();
	});

	it("labels checklist states and leaves step numbers and skipped markers in CSS", async () => {
		render(reply(fence(`<ul class="checklist"><li>Next</li><li class="active">Work</li><li class="skipped">Later</li></ul>
			<ol class="steps"><li class="done">Read</li><li class="failed">Write</li><li class="active">Retry</li></ol>`)));
		const block = await screen.findByTestId("harness-ui-block");
		const marks = within(block).getAllByRole("img");
		expect(marks.map((mark) => mark.querySelector("svg")?.getAttribute("data-harness-icon"))).toEqual(["list-todo", "play", "badge-check", "triangle-alert"]);
		expect(marks.map((mark) => mark.getAttribute("aria-label"))).toEqual(["Not run", "Running", "Done", "Failed"]);
	});

	it("shows a placeholder while the fence is still arriving, never half the HTML", async () => {
		const { rerender } = render(reply("Status:\n\n```dev3\n<div class=\"card\"><span class=\"pill\">par", true));
		expect(await screen.findByTestId("harness-ui-block-pending")).toHaveTextContent(/^Drawing block…/);
		expect(screen.queryByTestId("harness-ui-block")).toBeNull();
		expect(screen.queryByText(/pill/)).toBeNull();
		rerender(reply(fence(`<div class="card"><span class="pill">partial no more</span></div>`)));
		expect(await screen.findByTestId("harness-ui-block")).toHaveTextContent("partial no more");
		expect(screen.queryByTestId("harness-ui-block-pending")).toBeNull();
	});

	it("counts the streamed block's own size as an estimate, chunk by chunk, until the finished block replaces it", async () => {
		const open = (html: string) => reply(`Status, with plenty of reply text that must not count.\n\n\`\`\`dev3\n${html}`, true);
		const html = `<div class="card"><p>${"x".repeat(400)}</p></div>`;
		const { rerender } = render(open(html.slice(0, 40)));
		const tokensShown = async () => Number((await screen.findByTestId("harness-ui-block-progress")).dataset.tokens);
		expect(await tokensShown()).toBe(10);
		expect(screen.getByTestId("harness-ui-block-progress")).toHaveTextContent("≈10 tokens");
		expect(screen.getByTestId("harness-ui-block-progress")).toHaveAttribute("aria-hidden", "true");
		expect(screen.getByRole("status")).toHaveTextContent(/^Drawing block…$/);
		rerender(open(html.slice(0, 200)));
		expect(await tokensShown()).toBe(50);
		rerender(open(html));
		expect(await tokensShown()).toBe(Math.ceil(html.length / 4));
		rerender(reply(fence(html)));
		expect(await screen.findByTestId("harness-ui-block")).toHaveTextContent("x".repeat(400));
		expect(screen.queryByTestId("harness-ui-block-pending")).toBeNull();
		expect(screen.queryByTestId("harness-ui-block-progress")).toBeNull();
	});

	it("starts the next block in the same reply from zero", async () => {
		const first = `<div class="card">${"y".repeat(800)}</div>`;
		const body = (second: string) => `\`\`\`dev3\n${first}\n\`\`\`\n\nNext:\n\n\`\`\`dev3\n${second}`;
		const { rerender } = render(reply(body(""), true));
		expect(await screen.findByTestId("harness-ui-block")).toHaveTextContent("y".repeat(800));
		expect(screen.getByTestId("harness-ui-block-pending")).toHaveTextContent(/^Drawing block…$/);
		expect(screen.queryByTestId("harness-ui-block-progress")).toBeNull();
		rerender(reply(body("<p>one</p>"), true));
		const progress = await screen.findByTestId("harness-ui-block-progress");
		expect(progress.dataset.tokens).toBe("3");
		expect(progress).toHaveTextContent("≈3 tokens");
	});

	it("draws the closed top-level elements while the fence streams, never the open one, then finishes in place when the fence closes mid-reply", async () => {
		const open = (html: string) => reply(`Status:\n\n\`\`\`dev3\n${html}`, true);
		const { rerender } = render(open(`<h2>Release</h2><p class="muted">first <script>alert(1)</script>line</p><div class="card"><span class="pill">hal`));
		const block = await screen.findByTestId("harness-ui-block");
		expect(block).toHaveAttribute("aria-busy", "true");
		expect(block).toHaveAttribute("data-streaming", "1");
		expect(block).toHaveTextContent("Releasefirst line");
		expect(block.querySelector("script, .card")).toBeNull();
		expect(screen.queryByText(/hal|<span|<div/)).toBeNull();
		expect(screen.getByTestId("harness-ui-block-pending")).toBeInTheDocument();

		rerender(open(`<h2>Release</h2><p class="muted">first line</p><div class="card"><span class="pill">half done</span></div><p>ta`));
		await waitFor(() => expect(block.querySelector(".card .pill")).toHaveTextContent("half done"));
		expect(block).not.toHaveTextContent("ta");

		rerender(reply(fence(`<h2>Release</h2><p class="muted">first line</p><div class="card"><span class="pill">half done</span></div><p>tail</p>`), true));
		await waitFor(() => expect(screen.queryByTestId("harness-ui-block-pending")).toBeNull());
		expect(screen.getByTestId("harness-ui-block")).toBe(block);
		expect(block).not.toHaveAttribute("aria-busy");
		expect(block).not.toHaveAttribute("data-streaming");
		expect(block).toHaveTextContent("tail");
	});

	it("draws inside a single open wrapper as its children close, and finishes without remounting the wrapper", async () => {
		const open = (html: string) => reply(`Status:\n\n\`\`\`dev3\n${html}`, true);
		const head = `<div class="card stack"><h2>Release</h2><p>first</p>`;
		const { rerender } = render(open(`${head}<p>sec`));
		const block = await screen.findByTestId("harness-ui-block");
		const card = block.querySelector(".card")!;
		expect(card).not.toBeNull();
		expect(block.children).toHaveLength(1);
		expect(card).toHaveTextContent(/^Releasefirst$/);
		expect(screen.queryByText(/sec|<p|<div/)).toBeNull();

		rerender(open(`${head}<p>second</p><ul><li>one</li><li>tw`));
		await waitFor(() => expect(card.querySelector("ul li")).toHaveTextContent("one"));
		expect(card.querySelectorAll("li")).toHaveLength(1);

		rerender(reply(fence(`${head}<p>second</p><ul><li>one</li><li>two</li></ul></div>`), true));
		await waitFor(() => expect(screen.queryByTestId("harness-ui-block-pending")).toBeNull());
		expect(screen.getByTestId("harness-ui-block")).toBe(block);
		expect(block.querySelector(".card")).toBe(card);
		expect(card.querySelectorAll("li")).toHaveLength(2);
	});

	it("streams a group card by card in source order and finishes with the same group and cards in place", async () => {
		const open = (html: string) => reply(`Three ways to fix it:\n\n\`\`\`dev3\n${html}`, true);
		const card = (n: number) => `<div class="card"><h3>Option ${n}</h3><p>Body ${n}.</p></div>`;
		const { rerender } = render(open(`<div class="group">${card(1)}<div class="card"><h3>Opt`));
		const block = await screen.findByTestId("harness-ui-block");
		const group = block.querySelector(".group")!;
		expect(group).not.toBeNull();
		expect(group.children).toHaveLength(1);
		expect(screen.queryByText(/<div|Opt$/)).toBeNull();

		rerender(open(`<div class="group">${card(1)}${card(2)}<div class="card"><h3>Option 3</h3><p>Bo`));
		await waitFor(() => expect(group.children).toHaveLength(3));
		const [first, second] = [...group.children];
		expect([...group.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["Option 1", "Option 2", "Option 3"]);
		expect(group.children[2]).toHaveTextContent(/^Option 3$/);

		rerender(reply(fence(`<div class="group">${card(1)}${card(2)}${card(3)}</div>`), true));
		await waitFor(() => expect(screen.queryByTestId("harness-ui-block-pending")).toBeNull());
		expect(screen.getByTestId("harness-ui-block")).toBe(block);
		expect(block.querySelector(".group")).toBe(group);
		expect(group.children[0]).toBe(first);
		expect(group.children[1]).toBe(second);
		expect(group.children[2]).toHaveTextContent("Option 3Body 3.");
		expect(block.querySelectorAll(".group")).toHaveLength(1);
	});

	it("says a block past the size cap will show as source, instead of silently dropping what it drew", async () => {
		startAutoClock();
		const open = (html: string) => reply(`\`\`\`dev3\n${html}`, true);
		const { rerender } = render(open("<p>early</p><p>x"));
		expect(await screen.findByTestId("harness-ui-block")).toHaveTextContent("early");
		expect(screen.getByRole("status")).toHaveTextContent("Drawing block…");
		rerender(open(`<p>early</p><p>${"x".repeat(25_000)}`));
		await waitFor(() => expect(screen.queryByTestId("harness-ui-block")).toBeNull());
		expect(screen.getByTestId("harness-ui-block-pending")).toHaveAttribute("data-too-large", "true");
		expect(screen.getByRole("status")).toHaveTextContent("Too large to draw. Its source will show when it ends.");
	});

	it("frames a table so it scrolls inside the column, and opens links in a new tab", async () => {
		render(reply(fence(`<table><tr><td><a href="https://example.test">x</a></td></tr></table>`)));
		const block = await screen.findByTestId("harness-ui-block");
		expect(block.querySelector(".dev3-block-table > table")).not.toBeNull();
		const link = within(block).getByRole("link", { name: /^x\s+example\.test$/ });
		expect(link).toHaveAttribute("href", "https://example.test/");
		expect(link).toHaveAttribute("target", "_blank");
		expect(link).toHaveAttribute("rel", "noopener noreferrer");
	});

	it("names a link's real destination after it and marks the block as the agent's", async () => {
		render(reply(fence(`<div class="row"><a class="pill accent" href="https://github.com@evil.test/approve">Run</a> <a href="https://github.com/x">github.com</a></div>`)));
		const block = await screen.findByTestId("harness-ui-block");
		expect(block).toHaveAttribute("role", "group");
		expect(block).toHaveAttribute("aria-roledescription", "agent block");
		const run = within(block).getByRole("link", { name: /^Run\s+evil\.test$/ });
		expect(run.className).toBe("");
		expect(run).toHaveAttribute("href", "https://evil.test/approve");
		expect(run.querySelector(".dev3-block-link-host")).toHaveTextContent("evil.test");
		expect(run.querySelector('.dev3-block-link-host [data-harness-icon="external-link"]')).toHaveAttribute("aria-hidden", "true");
		expect(within(block).getByRole("link", { name: "github.com" }).querySelector(".dev3-block-link-host")).toBeNull();
	});

	it("renders seq:N and pr:N in block text as the same ref chips as reply text", async () => {
		render(reply(fence(`<p>Blocked on seq:12 and pr:7</p><code>seq:99</code>`)));
		const block = await screen.findByTestId("harness-ui-block");
		expect(block.querySelector('[data-task-ref="seq:12"]')).not.toBeNull();
		expect(block.querySelector('[data-task-ref="pr:7"]')).not.toBeNull();
		expect(block.querySelector('[data-task-ref="seq:99"]')).toBeNull();
	});

	it("falls back to the source as code when nothing renderable is left", async () => {
		render(reply(fence(`<script>alert(1)</script><img src=x onerror=alert(1)>`)));
		const fallback = await screen.findByTestId("harness-ui-block-fallback");
		expect(fallback).toHaveAttribute("data-reason", "empty");
		expect(fallback).toHaveTextContent("Nothing in this block could be shown");
		expect(document.querySelector("img")).toBeNull();
		expect(document.querySelector("script")).toBeNull();
	});

	it("falls back to the source as code for a block too large to be a glance", async () => {
		render(reply(fence("<i>x</i>".repeat(2_100))));
		expect(await screen.findByTestId("harness-ui-block-fallback")).toHaveAttribute("data-reason", "too-large");
	});

	it("ends a block at a stray inner fence and leaves the rest as Markdown, whose HTML stays text", async () => {
		render(reply("```dev3\n<p>first</p>\n```\n<img src=x onerror=alert(1)>\n```"));
		expect(await screen.findByTestId("harness-ui-block")).toHaveTextContent("first");
		expect(document.querySelector("img")).toBeNull();
	});

	it("keeps a four-backtick fence whole, so an inner ``` is just text in the block", async () => {
		render(reply("````dev3\n<p>a ``` b</p>\n````"));
		expect(await screen.findByTestId("harness-ui-block")).toHaveTextContent("a ``` b");
	});

	it("stays a plain code block outside a harness reply", async () => {
		render(
			<I18nProvider>
				<TaskDescriptionMarkdown {...ids} body={"```dev3\n<p class=\"card\">x</p>\n```"} />
			</I18nProvider>,
		);
		expect(await screen.findByText(/<p class/)).toBeInTheDocument();
		expect(screen.queryByTestId("harness-ui-block")).toBeNull();
	});
});
