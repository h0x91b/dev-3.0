import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Context } from "cordis";
import type { Task } from "../../../shared/types";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import type { HarnessContextItem, HarnessContextManifest, HarnessContextSkill } from "../../../shared/harness-context";
import { I18nProvider } from "../../i18n";
import { CONTEXT_BUDGET_EVENT, HARNESS_EVENT } from "../../harness/useHarnessConversation";
import { _resetUsageLive } from "../../harness/usage-live";
import { _resetHarnessModels } from "../../harness/model-lists";
import { OPEN_FILE_PREVIEW_EVENT, type OpenFilePreviewDetail } from "../../terminal-path-open";
import { ContextPanel } from "../context-panel";
import { displayPath } from "../context-rows";
import { changeContextChoices, type HarnessContextChange, type HarnessContextChoicesState, NO_CONTEXT_CHOICES } from "../../../shared/harness-context-choices";
import { _resetSkillList } from "../../harness/skill-list";
import { OPEN_SETTINGS_SECTION_EVENT } from "../../state";
import { isRemote } from "../../utils/platform";
import type { TaskPanelPresentation } from "../registry";

const { request } = vi.hoisted(() => ({
	request: {
		getHarnessContext: vi.fn(),
		getHarnessConversation: vi.fn(),
		getHarnessUsage: vi.fn(),
		listHarnessModels: vi.fn(),
		listHarnessSkills: vi.fn(),
		listHarnessMcpServers: vi.fn(),
		discoverHarnessMcpServers: vi.fn(),
		getHarnessContextChoices: vi.fn(),
		changeHarnessContext: vi.fn(),
	},
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
vi.mock("../../utils/platform", async (original) => ({ ...(await original<typeof import("../../utils/platform")>()), isRemote: vi.fn(() => false) }));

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

function renderPanel(presentation: TaskPanelPresentation = "docked", task: Task = TASK) {
	return render(
		<I18nProvider>
			<ContextPanel ctx={{} as Context} taskId="t1" task={task} project={undefined} presentation={presentation} close={() => {}} />
		</I18nProvider>,
	);
}

let choices: HarnessContextChoicesState;
let clicks = 0;

beforeEach(() => {
	for (const fn of Object.values(request)) fn.mockReset();
	request.getHarnessConversation.mockResolvedValue(conversation());
	request.getHarnessUsage.mockResolvedValue(null);
	request.listHarnessModels.mockResolvedValue([]);
	request.listHarnessSkills.mockResolvedValue({ scope: "s", skills: [] });
	request.listHarnessMcpServers.mockResolvedValue({ servers: [], baseEnv: [] });
	request.discoverHarnessMcpServers.mockResolvedValue({ found: [], unreadable: [] });
	choices = { chosen: NO_CONTEXT_CHOICES, applied: NO_CONTEXT_CHOICES };
	clicks = 0;
	request.getHarnessContextChoices.mockImplementation(async () => choices);
	// The host's own reducer: the tab must send changes that lead where its buttons say.
	request.changeHarnessContext.mockImplementation(async ({ change }: { change: HarnessContextChange }) => (choices = changeContextChoices(choices, change, `click-${++clicks}`)));
	vi.mocked(isRemote).mockReturnValue(false);
	_resetSkillList();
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

	it("shows every view-only section folded, sizes by part, and memory saying none is loaded", async () => {
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		const system = await screen.findByTestId("context-section-system");
		expect(within(system).queryByText("dev3 protocol")).toBeNull();
		fireEvent.click(within(system).getByRole("button"));
		expect(within(system).getByText("dev3 protocol")).toBeInTheDocument();
		expect(within(system).getByText("≈1.0k")).toBeInTheDocument();
		// 8000 + 4000 + 2000 + 400 characters, about four to a token.
		expect(screen.getByTestId("context-part-base")).toHaveTextContent("≈3.6k");
		expect(screen.getByTestId("context-part-mcp")).toHaveTextContent("≈50");
		expect(screen.queryByTestId("context-part-chat")).toBeNull();
		const instructions = screen.getByTestId("context-section-instructions");
		fireEvent.click(within(instructions).getByRole("button"));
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
		const row = within(skills).getByRole("button", { name: /^tdd/ });
		expect(row).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(row);
		const detail = within(skills).getByTestId("context-item-detail");
		expect(detail).toHaveTextContent("Test first");
		expect(detail).toHaveTextContent("Full text≈1.0k");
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
				{ section: "instructions", name: "morning", path: "/Users/me/.claude/skills/synced/a/morning/SKILL.md", scope: "project", chars: 0, skipped: "claude-app-only" },
			],
		});
		renderPanel();
		const instructions = await screen.findByTestId("context-section-instructions");
		fireEvent.click(within(instructions).getByRole("button"));
		expect(within(instructions).getAllByTestId("context-scope").map((header) => header.textContent)).toEqual(["Yours, in every project", "This project"]);
		const rows = within(instructions).getAllByTestId("context-item");
		expect(rows.map((row) => row.textContent)).toEqual([
			expect.stringContaining("AGENTS.md"),
			expect.stringContaining("personal-rules.md"),
			expect.stringContaining("AGENTS.md"),
			expect.stringContaining("CLAUDE.md"),
			expect.stringContaining("morning"),
		]);
		expect(rows[4]).toHaveTextContent("tools that only the Claude apps have");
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
		fireEvent.click(within(instructions).getByRole("button"));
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
		fireEvent.click(within(instructions).getByRole("button"));
		expect(within(instructions).getAllByTestId("context-scope").map((header) => header.textContent)).toEqual(["Yours, in every project", "From folders above this task's folder", "This project"]);
		expect(within(instructions).getAllByTestId("context-item")[1]).toHaveTextContent("~/repo/CLAUDE.md");
	});

	it("offers a skill's file from its details", async () => {
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		const skills = await screen.findByTestId("context-section-skills");
		fireEvent.click(within(skills).getByRole("button", { name: /^tdd/ }));
		const opened: OpenFilePreviewDetail[] = [];
		const onOpen = (e: Event) => opened.push((e as CustomEvent<OpenFilePreviewDetail>).detail);
		window.addEventListener(OPEN_FILE_PREVIEW_EVENT, onOpen);
		fireEvent.click(within(skills).getByTestId("context-open-file"));
		window.removeEventListener(OPEN_FILE_PREVIEW_EVENT, onOpen);
		expect(opened).toEqual([expect.objectContaining({ path: "/Users/me/.agents/skills/tdd/SKILL.md" })]);
	});

	it("lists an approved server with its tools, and says why one has none (review 2844 #3)", async () => {
		request.listHarnessMcpServers.mockResolvedValue({ servers: ["github", "quiet", "broken", "slow", "fresh"].map((name) => server(name)), baseEnv: [] });
		request.getHarnessContext.mockResolvedValue({
			...MANIFEST,
			items: [
				...MANIFEST.items,
				{ section: "mcp", name: "broken", group: "broken", chars: 0, mcpState: "failed", detail: "Command not found: /x" },
				{ section: "mcp", name: "slow", group: "slow", chars: 0, mcpState: "pending" },
			],
		});
		renderPanel();
		await waitFor(() => expect(screen.getAllByTestId("context-server")).toHaveLength(5));
		const row = (name: string) => screen.getAllByTestId("context-server").find((each) => each.textContent?.startsWith(name))!;
		expect(row("github")).toHaveTextContent("1 of 1 tools loaded · ≈50");
		fireEvent.click(within(row("github")).getByRole("button"));
		expect(within(row("github")).getByText("search")).toBeInTheDocument();
		expect(row("quiet")).toHaveTextContent("Offered no tools");
		expect(row("slow")).toHaveTextContent("Still connecting");
		expect(row("fresh")).toHaveTextContent("Connects with your next message");
		expect(row("broken")).toHaveTextContent("Failed to start");
		fireEvent.click(within(row("broken")).getByRole("button"));
		expect(row("broken")).toHaveTextContent("Command not found: /x");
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

const server = (name: string, state: "on" | "off" | "changed" = "on") => ({ name, state, transport: "stdio", hash: "h", source: { kind: "manual" }, problems: [] });
const skill = (name: string, state: Partial<HarnessContextSkill> = {}, chars = 100): HarnessContextItem => ({ section: "skills", name, detail: `About ${name}`, path: `/Users/me/.agents/skills/${name}/SKILL.md`, chars, onDemand: true, onDemandChars: 4_000, skill: { source: "global", text: "none", ...state } });
const withSkills = (...skills: HarnessContextItem[]): HarnessContextManifest => ({ ...MANIFEST, items: [...MANIFEST.items.filter((item) => item.section !== "skills"), ...skills] });
const usage = (contextTokens: number | null) => ({ tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens, contextFreed: 0, costUsd: null, subscription: true, replies: 1, freedTokens: 0, model: null });
const sent = () => request.changeHarnessContext.mock.calls.map(([params]) => params.change);
const row = (name: string) => screen.getAllByTestId("context-skill").find((each) => each.textContent?.startsWith(name))!;

describe("ContextPanel, what the next message carries", () => {
	beforeEach(() => {
		request.getHarnessConversation.mockResolvedValue({ ...conversation(), composer: { account: null, choice: { accountId: "acc", model: null, thinkingLevel: null } } });
	});

	it("says dev3 keeps a standing text here, offers no pin for it, and lets the user take it out", async () => {
		request.getHarnessContext.mockResolvedValue(withSkills(skill("blocks", { source: "dev3", text: "loaded", present: 1_800, load: 1_800, always: true })));
		renderPanel();
		await waitFor(() => expect(row("blocks")).toHaveTextContent("always in context"));
		fireEvent.click(within(row("blocks")).getByRole("button", { expanded: false }));
		expect(within(row("blocks")).queryByTestId("context-skill-pin")).toBeNull();
		expect(row("blocks")).toHaveTextContent("while the response style is Balanced or Rich");
		fireEvent.click(await within(row("blocks")).findByRole("button", { name: "Unload: blocks" }));
		await waitFor(() => expect(row("blocks")).toHaveTextContent("leaves with your next message"));
	});

	it("takes a loaded text out with the next message, prices it, and gives it back", async () => {
		request.getHarnessContext.mockResolvedValue(withSkills(skill("alpha", { text: "loaded", present: 2_000, after: 30_000, load: 1_000 }), skill("beta")));
		request.getHarnessUsage.mockResolvedValue(usage(150_000));
		renderPanel();
		await waitFor(() => expect(row("alpha")).toHaveTextContent("in context"));
		// The price stands on screen before any click.
		await waitFor(() => expect(screen.getAllByTestId("context-cache-note")[0]).toHaveTextContent("≈150k"));
		expect(screen.queryByTestId("context-pending")).toBeNull();
		fireEvent.click(await within(row("alpha")).findByRole("button", { name: "Unload: alpha" }));
		const pending = await screen.findByTestId("context-pending");
		expect(pending).toHaveTextContent("Applies with your next message");
		expect(pending).toHaveTextContent("Text removed: alpha");
		// Only what follows the text is read again, not the whole context.
		expect(screen.getByTestId("context-pending-cost")).toHaveTextContent("≈30k");
		expect(row("alpha")).toHaveTextContent("leaves with your next message and frees ≈2.0k");
		fireEvent.click(within(row("alpha")).getByRole("button", { name: "Keep: alpha" }));
		await waitFor(() => expect(screen.queryByTestId("context-pending")).toBeNull());
		expect(sent()).toEqual([{ kind: "skill-text", skill: "alpha", text: "unloaded" }, { kind: "skill-text", skill: "alpha", text: null }]);
	});

	it("loading a text costs no cache, and hiding a skill can cost all of it", async () => {
		request.getHarnessContext.mockResolvedValue(withSkills(skill("alpha")));
		request.getHarnessUsage.mockResolvedValue(usage(150_000));
		renderPanel();
		fireEvent.click(await screen.findByRole("button", { name: "Load: alpha" }));
		expect(await screen.findByTestId("context-pending")).toHaveTextContent("Text added: alpha");
		expect(screen.queryByTestId("context-pending-cost")).toBeNull();
		fireEvent.click(screen.getByRole("switch", { name: "Show alpha to the agent in this chat" }));
		await waitFor(() => expect(screen.getByTestId("context-pending-cost")).toHaveTextContent("≈150k"));
		expect(screen.getByRole("switch", { name: /Show alpha/ })).toHaveAttribute("aria-checked", "false");
		fireEvent.click(screen.getByTestId("context-undo"));
		await waitFor(() => expect(screen.queryByTestId("context-pending")).toBeNull());
		expect(screen.getByRole("switch", { name: /Show alpha/ })).toHaveAttribute("aria-checked", "true");
	});

	it("says the price without a number when the context's size is not known", async () => {
		request.getHarnessContext.mockResolvedValue(withSkills(skill("alpha")));
		request.getHarnessUsage.mockResolvedValue(usage(null));
		renderPanel();
		fireEvent.click(await screen.findByRole("switch", { name: /Show alpha/ }));
		expect(await screen.findByTestId("context-pending-cost")).toHaveTextContent("the whole context");
	});

	it("loads and pins in one click, and refuses to pin past the room left", async () => {
		request.getHarnessContext.mockResolvedValue(withSkills(skill("alpha", { load: 1_000 }), skill("huge", { load: 20_000 })));
		renderPanel();
		await waitFor(() => expect(screen.getByRole("button", { name: "Load: alpha" })).toBeEnabled());
		fireEvent.click(within(row("huge")).getByRole("button", { name: /^huge/ }));
		expect(within(row("huge")).getByTestId("context-skill-pin")).toBeDisabled();
		expect(row("huge")).toHaveTextContent("Too big to pin: it needs ≈20k, and ≈16k is left");
		fireEvent.click(within(row("alpha")).getByRole("button", { name: /^alpha/ }));
		fireEvent.click(within(row("alpha")).getByTestId("context-skill-pin"));
		await waitFor(() => expect(sent()).toHaveLength(2));
		expect(choices.chosen.skills.alpha).toMatchObject({ text: "loaded", pinned: true });
		await waitFor(() => expect(row("huge")).toHaveTextContent("≈15k is left"));
	});

	it("offers a refresh for a changed file, a removal for a text the agent let go of, and no list switch for a user-only skill", async () => {
		request.getHarnessContext.mockResolvedValue(withSkills(skill("stale", { text: "older", present: 900, after: 5_000 }), skill("held", { present: 700 }), skill("mine", { userOnly: true }, 0)));
		renderPanel();
		await waitFor(() => expect(screen.getByRole("button", { name: "Refresh: stale" })).toBeEnabled());
		fireEvent.click(screen.getByRole("button", { name: "Refresh: stale" }));
		expect(await screen.findByTestId("context-pending")).toHaveTextContent("Text refreshed: stale");
		fireEvent.click(within(row("held")).getByRole("button", { name: /^held/ }));
		fireEvent.click(screen.getByRole("button", { name: "Remove: held" }));
		await waitFor(() => expect(screen.getByTestId("context-pending")).toHaveTextContent("Text removed: held"));
		expect(within(row("mine")).getByRole("switch")).toBeDisabled();
		expect(within(row("mine")).getByRole("button", { name: "Load: mine" })).toBeEnabled();
	});

	it("finds, filters and pages the skills", async () => {
		request.getHarnessContext.mockResolvedValue(withSkills(...["a1", "a2", "a3", "a4", "a5", "a6", "a7", "b8"].map((name) => skill(name, name === "a2" ? { text: "loaded", present: 10 } : {}))));
		choices = { chosen: { ...NO_CONTEXT_CHOICES, hiddenSkills: ["b8"] }, applied: { ...NO_CONTEXT_CHOICES, hiddenSkills: ["b8"] } };
		renderPanel();
		await waitFor(() => expect(screen.getAllByTestId("context-skill")).toHaveLength(6));
		fireEvent.click(screen.getByTestId("context-skills-more"));
		expect(screen.getAllByTestId("context-skill")).toHaveLength(8);
		fireEvent.click(await screen.findByRole("button", { name: "Hidden 1" }));
		expect(screen.getAllByTestId("context-skill").map((each) => each.textContent)).toEqual([expect.stringMatching(/^b8/)]);
		fireEvent.click(screen.getByRole("button", { name: "Loaded 1" }));
		expect(screen.getAllByTestId("context-skill").map((each) => each.textContent)).toEqual([expect.stringMatching(/^a2/)]);
		fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nothing like it" } });
		expect(screen.getByText("No skill matches.")).toBeInTheDocument();
	});

	it("lists what is in the context first, then the rest, each A to Z, and never cuts a loaded one", async () => {
		const names = () => screen.getAllByTestId("context-skill").map((each) => within(each).getAllByRole("button")[0].querySelector(".truncate")?.textContent);
		const loaded = ["Zeta", "pinned", "older", "always", "mid", "Beta", "gamma"].map((name) => skill(name, { text: name === "older" ? "older" : "loaded", present: 10, ...(name === "pinned" ? { pinned: true } : {}), ...(name === "always" ? { always: true } : {}) }));
		const manifest = withSkills(skill("yak", { source: "dev3" }), ...loaded, skill("Delta", { source: "project" }), skill("ant"));
		request.getHarnessContext.mockResolvedValue(manifest);
		renderPanel();
		const first = ["always", "Beta", "gamma", "mid", "older", "pinned", "Zeta"];
		await waitFor(() => expect(names()).toEqual(first));
		fireEvent.click(screen.getByTestId("context-skills-more"));
		const everything = [...first, "ant", "Delta", "yak"];
		expect(names()).toEqual(everything);

		// A click waits for the next message: the row stays where it is, with the focus on its button.
		const load = await screen.findByRole("button", { name: "Load: yak" });
		load.focus();
		fireEvent.click(load);
		await waitFor(() => expect(screen.getByRole("button", { name: "Cancel: yak" })).toHaveFocus());
		expect(names()).toEqual(everything);
		fireEvent.click(screen.getByRole("button", { name: "Loaded 7" }));
		const unload = screen.getByRole("button", { name: "Unload: Beta" });
		unload.focus();
		fireEvent.click(unload);
		await waitFor(() => expect(screen.getByRole("button", { name: "Keep: Beta" })).toHaveFocus());
		expect(names()).toEqual(first);

		// The next turn changes the set, and with it the order; a search keeps it.
		const next = { ...manifest, items: manifest.items.map((item) => (item.name === "yak" ? skill("yak", { text: "loaded", present: 10 }) : item.name === "Beta" ? skill("Beta") : item)) };
		act(() => void window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { projectId: "p1", taskId: "t1", runId: "r2", kind: "context", context: next } })));
		fireEvent.click(screen.getByRole("button", { name: "All 10" }));
		expect(names()).toEqual(["always", "gamma", "mid", "older", "pinned", "yak", "Zeta", "ant", "Beta", "Delta"]);
		fireEvent.change(screen.getByRole("searchbox"), { target: { value: "ta" } });
		expect(names()).toEqual(["Zeta", "Beta", "Delta"]);
	});

	it("switches a server off and unloads a tool in this chat only, and returns to the shared settings", async () => {
		request.listHarnessMcpServers.mockResolvedValue({ servers: [server("github"), server("files")], baseEnv: [] });
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		await waitFor(() => expect(screen.getAllByTestId("context-server")).toHaveLength(2));
		fireEvent.click(screen.getByRole("switch", { name: "Use files in this chat" }));
		await waitFor(() => expect(screen.getByTestId("context-pending")).toHaveTextContent("Servers off: files"));
		fireEvent.click(within(screen.getAllByTestId("context-server")[0]).getByRole("button"));
		fireEvent.click(screen.getByRole("button", { name: "Unload: search" }));
		await waitFor(() => expect(screen.getByTestId("context-pending")).toHaveTextContent("Tools to unload: search"));
		expect(sent()).toEqual([{ kind: "server", server: "files", on: false }, { kind: "tool", server: "github", tool: "mcp__github__search", loaded: false }]);
		expect(screen.getByTestId("context-inherit")).toHaveTextContent("Only in this chat: 1 MCP server off.");
		fireEvent.click(screen.getByTestId("context-inherit-reset"));
		await waitFor(() => expect(screen.queryByTestId("context-inherit")).toBeNull());
		expect(sent()[2]).toEqual({ kind: "inherit" });
	});

	it("loads a tool the agent only finds by search, counts it at once and takes the click back", async () => {
		request.listHarnessMcpServers.mockResolvedValue({ servers: [server("github")], baseEnv: [] });
		request.getHarnessContext.mockResolvedValue({ ...MANIFEST, items: [...MANIFEST.items, { section: "mcp", name: "mcp__github__delete", group: "github", detail: "Delete it", chars: 0, onDemand: true, onDemandChars: 400 }] });
		// An old click says nothing about now: the agent unloaded the tool since.
		const old = { ...NO_CONTEXT_CHOICES, tools: { mcp__github__delete: { id: "c", loaded: true, server: "github" } } };
		choices = { chosen: old, applied: old };
		renderPanel();
		await waitFor(() => expect(screen.getByTestId("context-server")).toHaveTextContent("1 of 2 tools loaded · ≈50"));
		fireEvent.click(within(screen.getByTestId("context-server")).getByRole("button"));
		fireEvent.click(screen.getByRole("button", { name: "Load: delete" }));
		await waitFor(() => expect(screen.getByTestId("context-pending")).toHaveTextContent("Tools to load: delete"));
		expect(screen.getByTestId("context-server")).toHaveTextContent("2 of 2 tools loaded · ≈150");
		expect(screen.getAllByTestId("context-tool")[1]).toHaveTextContent("loads next");
		fireEvent.click(screen.getByRole("button", { name: "Cancel: delete" }));
		await waitFor(() => expect(screen.queryByTestId("context-pending")).toBeNull());
	});

	it("leaves approval and import to Settings: it names what waits and what other apps have, and starts nothing", async () => {
		request.listHarnessMcpServers.mockResolvedValue({ servers: [server("new", "off"), server("moved", "changed")], baseEnv: [] });
		request.discoverHarnessMcpServers.mockResolvedValue({ found: [{ name: "notes", app: "cursor", transport: "stdio", added: false }, { name: "old", app: "codex", added: false, unsupported: true }, { name: "new", app: "cursor", added: true }], unreadable: ["pi"] });
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		await waitFor(() => expect(screen.getAllByTestId("context-mcp-found")).toHaveLength(2));
		expect(screen.getByTestId("context-mcp-counts")).toHaveTextContent("Found, not added2");
		expect(screen.getByText(/Couldn't read the settings of pi/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Import: old/ })).toBeNull();
		const opened: unknown[] = [];
		const onOpen = (e: Event) => opened.push((e as CustomEvent).detail);
		window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, onOpen);
		for (const name of ["Approve: new, in Settings", "Review: moved, in Settings", "Import: notes, in Settings"]) fireEvent.click(screen.getByRole("button", { name }));
		window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, onOpen);
		expect(opened).toEqual(Array(3).fill({ section: "extensions", anchor: "harness-mcp-servers" }));
		expect(request.changeHarnessContext).not.toHaveBeenCalled();
	});

	it("never looks into other apps from a browser", async () => {
		vi.mocked(isRemote).mockReturnValue(true);
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		await screen.findByTestId("context-mcp-counts");
		expect(request.discoverHarnessMcpServers).not.toHaveBeenCalled();
		expect(screen.getByTestId("context-mcp-counts")).not.toHaveTextContent("Found");
	});

	it("offers no server controls on someone else's code", async () => {
		request.listHarnessMcpServers.mockResolvedValue({ servers: [server("github")], baseEnv: [] });
		request.discoverHarnessMcpServers.mockResolvedValue({ found: [{ name: "notes", app: "cursor", added: false }], unreadable: [] });
		request.getHarnessContext.mockResolvedValue({ ...withSkills(skill("alpha")), foreignCode: true });
		renderPanel("docked", { ...TASK, foreignCode: true } as Task);
		expect(await screen.findByTestId("context-mcp-foreign")).toBeInTheDocument();
		await waitFor(() => expect(screen.getByTestId("context-mcp-counts")).toHaveTextContent("On in this chat0"));
		expect(screen.getByTestId("context-skills-foreign")).toBeInTheDocument();
		expect(screen.queryByTestId("context-server")).toBeNull();
		expect(screen.queryByTestId("context-mcp-found")).toBeNull();
		expect(row("alpha")).toBeInTheDocument();
	});

	it("before the first reply, sets up skills from the chat's own list with nothing to pay", async () => {
		request.getHarnessContext.mockResolvedValue(null);
		request.listHarnessSkills.mockResolvedValue({ scope: "s", skills: [{ name: "alpha", description: "About alpha", source: "project" }, { name: "global:alpha", description: "", source: "global", shadowed: true }] });
		renderPanel();
		fireEvent.click(await screen.findByRole("switch", { name: /Show alpha/ }));
		expect(await screen.findByTestId("context-pending")).toHaveTextContent("Off the agent's list: alpha");
		expect(screen.queryByTestId("context-pending-cost")).toBeNull();
		expect(screen.queryByTestId("context-cache-note")).toBeNull();
		expect(screen.getAllByTestId("context-skill")).toHaveLength(1);
	});

	it("follows a click made in another window, and ignores another chat's", async () => {
		request.getHarnessContext.mockResolvedValue(withSkills(skill("alpha")));
		renderPanel();
		await waitFor(() => expect(screen.getByRole("switch", { name: /Show alpha/ })).toBeEnabled());
		const hidden = { chosen: { ...NO_CONTEXT_CHOICES, hiddenSkills: ["alpha"] }, applied: NO_CONTEXT_CHOICES };
		const push = (taskId: string) => act(() => void window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { projectId: "p1", taskId, runId: "", kind: "context-choices", choices: hidden } })));
		push("other");
		expect(screen.getByRole("switch", { name: /Show alpha/ })).toHaveAttribute("aria-checked", "true");
		push("t1");
		expect(screen.getByRole("switch", { name: /Show alpha/ })).toHaveAttribute("aria-checked", "false");
	});
});

describe("displayPath", () => {
	it("shows a path inside the task's folder relative to it, and the home folder as ~", () => {
		expect(displayPath("/Users/me/repo/wt/docs/AGENTS.md", "/Users/me/repo/wt")).toBe("docs/AGENTS.md");
		expect(displayPath("/Users/me/.agents/AGENTS.md", "/Users/me/repo/wt")).toBe("~/.agents/AGENTS.md");
		expect(displayPath("/home/me/.agents/AGENTS.md", null)).toBe("~/.agents/AGENTS.md");
	});
});
