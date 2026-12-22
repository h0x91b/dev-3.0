import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Context } from "cordis";
import type { Task } from "../../../shared/types";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import type { HarnessContextManifest } from "../../../shared/harness-context";
import { I18nProvider } from "../../i18n";
import { CONTEXT_BUDGET_EVENT, HARNESS_EVENT } from "../../harness/useHarnessConversation";
import { _resetUsageLive } from "../../harness/usage-live";
import { _resetHarnessModels } from "../../harness/model-lists";
import { OPEN_FILE_PREVIEW_EVENT, type OpenFilePreviewDetail } from "../../terminal-path-open";
import { ContextPanel, displayPath } from "../context-panel";
import type { TaskPanelPresentation } from "../registry";

const { request } = vi.hoisted(() => ({
	request: {
		getHarnessContext: vi.fn(),
		getHarnessConversation: vi.fn(),
		getHarnessUsage: vi.fn(),
		listHarnessModels: vi.fn(),
	},
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const TASK = { id: "t1", projectId: "p1", worktreePath: "/Users/me/repo/wt" } as Task;

const MANIFEST: HarnessContextManifest = {
	runId: "r1",
	at: "2026-12-21T14:05:00.000Z",
	model: "anthropic/claude",
	items: [
		{ section: "system", name: "pi-base", part: "pi-base", chars: 8_000 },
		{ section: "system", name: "protocol", part: "protocol", chars: 4_000 },
		{ section: "instructions", name: "AGENTS.md", path: "/Users/me/repo/wt/AGENTS.md", chars: 2_000 },
		{ section: "instructions", name: "AGENTS.md", path: "/Users/me/.agents/AGENTS.md", chars: 0, skipped: "EACCES" },
		{ section: "skills", name: "tdd", path: "/Users/me/.agents/skills/tdd/SKILL.md", detail: "Test first", chars: 100, onDemand: true, onDemandChars: 4_000 },
		{ section: "tools", name: "read", detail: "Read a file", chars: 400 },
		{ section: "mcp", name: "mcp__github__search", group: "github", chars: 200 },
		{ section: "mcp", name: "quiet", group: "quiet", chars: 0 },
		{ section: "agents", name: "scout", chars: 0, onDemand: true },
	],
};

function conversation(): HarnessConversation {
	return { messages: [], runStarts: {}, runStats: {}, queue: { items: [] }, questions: { open: [], settled: [] }, composer: { choice: null } } as unknown as HarnessConversation;
}

function renderPanel(presentation: TaskPanelPresentation = "docked") {
	return render(
		<I18nProvider>
			<ContextPanel ctx={{} as Context} taskId="t1" task={TASK} project={undefined} presentation={presentation} close={() => {}} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	for (const fn of Object.values(request)) fn.mockReset();
	request.getHarnessConversation.mockResolvedValue(conversation());
	request.getHarnessUsage.mockResolvedValue(null);
	request.listHarnessModels.mockResolvedValue([]);
	_resetUsageLive();
	_resetHarnessModels();
});

describe("ContextPanel", () => {
	it("moves to the user's own token limits at once, as the composer's meter does", async () => {
		const limits = { window: 600_000, cleanupAt: 350_000, compactAt: 400_000 };
		const context = { standard: { target: 160_000, cleanup: 350_000, compact: 400_000, ceiling: 600_000 }, most: 600_000, mostFrom: "dev3", pi: { off: false, reserve: null } };
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		request.getHarnessConversation.mockResolvedValue({ ...conversation(), composer: { account: null, choice: { accountId: "acc", model: { provider: "p", id: "m" }, thinkingLevel: null }, contextBudgets: { shared: null, chat: null } } });
		request.listHarnessModels.mockResolvedValue([{ provider: "p", id: "m", contextWindow: 600_000, context, limits }]);
		request.getHarnessUsage.mockResolvedValue({ tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: 150_000, contextFreed: 0, costUsd: null, subscription: true, replies: 1, freedTokens: 0, model: null, limits });
		renderPanel();
		await waitFor(() => expect(screen.getByTestId("context-summary")).toHaveTextContent("150k of 400k"));
		const chat = { target: 100_000, cleanup: 200_000, compact: 300_000, ceiling: 600_000 };
		act(() => void window.dispatchEvent(new CustomEvent(CONTEXT_BUDGET_EVENT, { detail: { taskId: "t1", budgets: { shared: null, chat } } })));
		expect(screen.getByTestId("context-summary")).toHaveTextContent("150k of 300k");
	});

	it("says the list comes with the first reply before any turn ran", async () => {
		request.getHarnessContext.mockResolvedValue(null);
		renderPanel();
		expect(await screen.findByTestId("context-empty")).toHaveTextContent("first reply");
	});

	it("shows every section, with the system prompt and instructions open and memory saying none is loaded", async () => {
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		const system = await screen.findByTestId("context-section-system");
		expect(within(system).getByText("dev3 protocol")).toBeInTheDocument();
		expect(within(system).getByText("≈1.0k")).toBeInTheDocument();
		// 8000 + 4000 + 2000 + 100 + 400 + 200 characters, about four to a token.
		expect(screen.getByTestId("context-loaded")).toHaveTextContent("≈3.7k");
		const instructions = screen.getByTestId("context-section-instructions");
		expect(within(instructions).getByText("~/.agents/AGENTS.md")).toHaveClass("streamer-private");
		expect(within(instructions).getByText("Skipped")).toBeInTheDocument();
		const memory = screen.getByTestId("context-section-memory");
		expect(within(memory).getByRole("button")).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(within(memory).getByRole("button"));
		expect(within(memory).getByText(/No memory is loaded/)).toBeInTheDocument();
	});

	it("opens a row to its description, full path and size on use", async () => {
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		const skills = await screen.findByTestId("context-section-skills");
		fireEvent.click(within(skills).getByRole("button", { expanded: false }));
		const row = within(skills).getByRole("button", { name: /tdd/ });
		expect(row).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(row);
		const detail = within(skills).getByTestId("context-item-detail");
		expect(detail).toHaveTextContent("Test first");
		expect(detail).toHaveTextContent("≈1.0k tokens when used");
		expect(detail).toHaveTextContent("/Users/me/.agents/skills/tdd/SKILL.md");
	});

	it("lists every instruction file under its owner, says why one was left out, and shows a file on click", async () => {
		request.getHarnessContext.mockResolvedValue({
			...MANIFEST,
			items: [
				{ section: "instructions", name: "AGENTS.md", path: "/Users/me/.agents/AGENTS.md", scope: "user", chars: 400, cutDev3Block: true },
				{ section: "instructions", name: "personal-rules.md", path: "/Users/me/.claude/rules/personal-rules.md", scope: "user", chars: 2_800 },
				{ section: "instructions", name: "AGENTS.md", path: "/Users/me/repo/wt/AGENTS.md", scope: "project", chars: 2_000 },
				{ section: "instructions", name: "CLAUDE.md", path: "/Users/me/repo/wt/CLAUDE.md", scope: "project", chars: 0, skipped: "foreign-code" },
			],
		});
		renderPanel();
		const instructions = await screen.findByTestId("context-section-instructions");
		expect(within(instructions).getAllByTestId("context-scope").map((header) => header.textContent)).toEqual(["Yours, in every project", "This project"]);
		const rows = within(instructions).getAllByTestId("context-item");
		expect(rows.map((row) => row.textContent)).toEqual([
			expect.stringContaining("AGENTS.md"),
			expect.stringContaining("personal-rules.md"),
			expect.stringContaining("AGENTS.md"),
			expect.stringContaining("CLAUDE.md"),
		]);
		expect(rows[0]).toHaveTextContent("dev3's terminal-agent block was left out");
		expect(rows[1]).toHaveTextContent("≈700");
		expect(within(rows[1]).getByText("~/.claude/rules/personal-rules.md")).toHaveClass("streamer-private");
		expect(rows[3]).toHaveTextContent("someone else's code");
		expect(within(rows[3]).getByTestId("context-item-note")).toHaveClass("text-fg-3");

		const opened: OpenFilePreviewDetail[] = [];
		const onOpen = (e: Event) => opened.push((e as CustomEvent<OpenFilePreviewDetail>).detail);
		window.addEventListener(OPEN_FILE_PREVIEW_EVENT, onOpen);
		fireEvent.click(rows[1]);
		window.removeEventListener(OPEN_FILE_PREVIEW_EVENT, onOpen);
		expect(opened).toEqual([expect.objectContaining({ path: "/Users/me/.claude/rules/personal-rules.md", taskId: "t1", returnFocus: "opener", note: expect.stringContaining("on disk now") })]);
	});

	it("never opens a skipped link: the row says where it leads instead (review 2851 #1)", async () => {
		request.getHarnessContext.mockResolvedValue({
			...MANIFEST,
			items: [
				{ section: "instructions", name: "AGENTS.md", path: "/Users/me/repo/wt/AGENTS.md", scope: "project", chars: 0, skipped: "outside-checkout", linkTarget: "/Users/me/.ssh/notes.md" },
				{ section: "instructions", name: "CLAUDE.md", path: "/Users/me/repo/wt/CLAUDE.md", scope: "project", chars: 0, skipped: "foreign-code", linkTarget: "/etc/hosts" },
				{ section: "instructions", name: "GEMINI.md", path: "/Users/me/repo/wt/GEMINI.md", scope: "project", chars: 0, skipped: "user-global-link" },
				{ section: "instructions", name: "AGENTS.md", path: "/Users/me/repo/wt/sub/AGENTS.md", scope: "project", chars: 0, skipped: "foreign-code" },
			],
		});
		renderPanel();
		const instructions = await screen.findByTestId("context-section-instructions");
		const rows = within(instructions).getAllByTestId("context-item");
		expect(rows.map((row) => row.tagName)).toEqual(["DIV", "DIV", "DIV", "BUTTON"]);
		const links = within(instructions).getAllByTestId("context-item-link");
		expect(links.map((link) => link.textContent)).toEqual(["Links to~/.ssh/notes.md", "Links to/etc/hosts"]);
		expect(within(links[0]).getByText("~/.ssh/notes.md")).toHaveClass("streamer-private");

		const opened: OpenFilePreviewDetail[] = [];
		const onOpen = (e: Event) => opened.push((e as CustomEvent<OpenFilePreviewDetail>).detail);
		window.addEventListener(OPEN_FILE_PREVIEW_EVENT, onOpen);
		for (const row of rows.slice(0, 3)) fireEvent.click(row);
		window.removeEventListener(OPEN_FILE_PREVIEW_EVENT, onOpen);
		expect(opened).toEqual([]);
	});

	it("groups files from folders above the task's on their own, between yours and this project's (review 2851 #2)", async () => {
		request.getHarnessContext.mockResolvedValue({
			...MANIFEST,
			items: [
				{ section: "instructions", name: "AGENTS.md", path: "/Users/me/repo/wt/AGENTS.md", scope: "project", chars: 2_000 },
				{ section: "instructions", name: "CLAUDE.md", path: "/Users/me/repo/CLAUDE.md", scope: "parent", chars: 1_200 },
				{ section: "instructions", name: "AGENTS.md", path: "/Users/me/.agents/AGENTS.md", scope: "user", chars: 400 },
			],
		});
		renderPanel();
		const instructions = await screen.findByTestId("context-section-instructions");
		expect(within(instructions).getAllByTestId("context-scope").map((header) => header.textContent)).toEqual(["Yours, in every project", "From folders above this task's folder", "This project"]);
		expect(within(instructions).getAllByTestId("context-item")[1]).toHaveTextContent("~/repo/CLAUDE.md");
	});

	it("offers a skill's file from its details", async () => {
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		const skills = await screen.findByTestId("context-section-skills");
		fireEvent.click(within(skills).getByRole("button", { expanded: false }));
		fireEvent.click(within(skills).getByRole("button", { name: /tdd/ }));
		const opened: OpenFilePreviewDetail[] = [];
		const onOpen = (e: Event) => opened.push((e as CustomEvent<OpenFilePreviewDetail>).detail);
		window.addEventListener(OPEN_FILE_PREVIEW_EVENT, onOpen);
		fireEvent.click(within(skills).getByTestId("context-open-file"));
		window.removeEventListener(OPEN_FILE_PREVIEW_EVENT, onOpen);
		expect(opened).toEqual([expect.objectContaining({ path: "/Users/me/.agents/skills/tdd/SKILL.md" })]);
	});

	it("groups MCP tools under their server and names a server that offered none", async () => {
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		const mcp = await screen.findByTestId("context-section-mcp");
		fireEvent.click(within(mcp).getAllByRole("button")[0]);
		expect(within(mcp).getByText("github")).toBeInTheDocument();
		expect(within(mcp).getByText("search")).toBeInTheDocument();
		expect(within(mcp).getByText("Offered no tools")).toBeInTheDocument();
	});

	it("shows a server that failed to start, with its reason, and one still connecting, instead of 'Offered no tools' (review 2844 #3)", async () => {
		request.getHarnessContext.mockResolvedValue({
			...MANIFEST,
			items: [
				{ section: "mcp", name: "broken", group: "broken", chars: 0, mcpState: "failed", detail: "Command not found: /x" },
				{ section: "mcp", name: "slow", group: "slow", chars: 0, mcpState: "pending" },
			],
		});
		renderPanel();
		const mcp = await screen.findByTestId("context-section-mcp");
		fireEvent.click(within(mcp).getAllByRole("button")[0]);
		expect(within(mcp).queryByText("Offered no tools")).toBeNull();
		expect(within(mcp).getByText("Still connecting")).toBeInTheDocument();
		fireEvent.click(within(mcp).getByRole("button", { name: /Failed to start/ }));
		expect(within(mcp).getByTestId("context-item-detail")).toHaveTextContent("Command not found: /x");
	});

	it("reads the list again when the chat restarts, so the new conversation shows none (review 2844 #1)", async () => {
		request.getHarnessContext.mockResolvedValueOnce(MANIFEST).mockResolvedValue(null);
		renderPanel();
		await screen.findByTestId("context-section-system");
		act(() => {
			window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { projectId: "p1", taskId: "t1", runId: "", kind: "restarted" } }));
		});
		await screen.findByTestId("context-empty");
		expect(request.getHarnessContext).toHaveBeenCalledTimes(2);
	});

	it("replaces the list when a starting turn pushes a new one", async () => {
		request.getHarnessContext.mockResolvedValue(null);
		renderPanel();
		await screen.findByTestId("context-empty");
		act(() => {
			window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { projectId: "p1", taskId: "t1", runId: "r1", kind: "context", context: MANIFEST } }));
		});
		await waitFor(() => expect(screen.getByTestId("context-section-system")).toBeInTheDocument());
	});

	it("ignores another task's list, offers Retry on a failed read, and renders nothing outside the dock", async () => {
		request.getHarnessContext.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(null);
		const { unmount } = renderPanel();
		fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
		await screen.findByTestId("context-empty");
		act(() => {
			window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { projectId: "p1", taskId: "other", runId: "r", kind: "context", context: MANIFEST } }));
		});
		expect(screen.queryByTestId("context-section-system")).toBeNull();
		unmount();
		const { container } = renderPanel("floating" as TaskPanelPresentation);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("displayPath", () => {
	it("shows a path inside the task's folder relative to it, and the home folder as ~", () => {
		expect(displayPath("/Users/me/repo/wt/docs/AGENTS.md", "/Users/me/repo/wt")).toBe("docs/AGENTS.md");
		expect(displayPath("/Users/me/.agents/AGENTS.md", "/Users/me/repo/wt")).toBe("~/.agents/AGENTS.md");
		expect(displayPath("/home/me/.agents/AGENTS.md", null)).toBe("~/.agents/AGENTS.md");
	});
});
