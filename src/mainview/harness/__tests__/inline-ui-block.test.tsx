import { render, screen, waitFor, within } from "@testing-library/react";
import { HarnessReplyMarkdown } from "../../components/pr-review/markdown";
import { OPEN_SETTINGS_SECTION_EVENT } from "../../state";
import { I18nProvider } from "../../i18n";
import { resetPluginsForTests } from "../../plugins/runtime";
import { OWN_AGENT_NAME } from "../../../shared/own-agent-name";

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

	it("opens the named place in Settings under dev3's own label, and leaves an unknown name as text", async () => {
		const opened = vi.fn();
		const listen = (event: Event) => opened((event as CustomEvent).detail);
		window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, listen);
		try {
			render(reply(`Turn it on in [free money](settings:harness-mcp-servers) or <settings:no-such-page>.\n\n${fence("<p>See <settings:accounts> now</p>")}`));
			const row = screen.getByRole("button", { name: `Open Settings → ${OWN_AGENT_NAME} → MCP servers` });
			expect(row).toHaveTextContent(`Settings → ${OWN_AGENT_NAME} → MCP servers`);
			expect(screen.queryByText(/free money/)).toBeNull();
			row.click();
			expect(opened).toHaveBeenLastCalledWith({ section: "agents", anchor: "harness-mcp-servers" });
			(await screen.findByRole("button", { name: "Open Settings → Accounts" })).click();
			expect(opened).toHaveBeenLastCalledWith({ section: "accounts" });
			expect(screen.getAllByRole("button")).toHaveLength(2);
			expect(screen.getByText(/settings:no-such-page/)).toBeInTheDocument();
		} finally {
			window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, listen);
		}
	});

	it("ends a block at a stray inner fence and leaves the rest as Markdown, whose HTML stays text", async () => {
		render(reply("```dev3\n<p>first</p>\n```\n<img src=x onerror=alert(1)>\n```"));
		expect(await screen.findByTestId("harness-ui-block")).toHaveTextContent("first");
		expect(document.querySelector("img")).toBeNull();
	});
});
