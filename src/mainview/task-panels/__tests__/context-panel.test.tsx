import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Context } from "cordis";
import type { Task } from "../../../shared/types";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import type { HarnessContextItem, HarnessContextManifest, HarnessContextSkill } from "../../../shared/harness-context";
import { I18nProvider } from "../../i18n";
import { HARNESS_EVENT } from "../../harness/useHarnessConversation";
import { _resetUsageLive } from "../../harness/usage-live";
import { _resetHarnessModels } from "../../harness/model-lists";
import { OPEN_FILE_PREVIEW_EVENT, type OpenFilePreviewDetail } from "../../terminal-path-open";
import { ContextPanel } from "../context-panel";
import { changeContextChoices, loadContextServer, type HarnessContextChange, type HarnessContextChoicesState, NO_CONTEXT_CHOICES } from "../../../shared/harness-context-choices";
import { _resetSkillList } from "../../harness/skill-list";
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
		loadHarnessMcpServer: vi.fn(),
		testHarnessMcpServer: vi.fn(),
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
		{ section: "tools", name: "generate_audio", detail: "Speaks a text", chars: 600, extension: { id: "audio", name: "Audio kit" } },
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
	request.testHarnessMcpServer.mockResolvedValue({ ok: true, tools: [], durationMs: 1 });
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

const server = (name: string, state: "on" | "off" | "changed" = "on", patch: object = {}) => ({ name, state, transport: "stdio", command: "npx", hash: "h", source: { kind: "manual" }, apps: [], problems: [], ...patch });
const skill = (name: string, state: Partial<HarnessContextSkill> = {}, chars = 100): HarnessContextItem => ({ section: "skills", name, detail: `About ${name}`, path: `/Users/me/.agents/skills/${name}/SKILL.md`, chars, onDemand: true, onDemandChars: 4_000, skill: { source: "global", text: "none", ...state } });
const withSkills = (...skills: HarnessContextItem[]): HarnessContextManifest => ({ ...MANIFEST, items: [...MANIFEST.items.filter((item) => item.section !== "skills"), ...skills] });
const usage = (contextTokens: number | null) => ({ tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens, contextFreed: 0, costUsd: null, subscription: true, replies: 1, freedTokens: 0, model: null });
const sent = () => request.changeHarnessContext.mock.calls.map(([params]) => params.change);
const row = (name: string) => screen.getAllByTestId("context-skill").find((each) => each.textContent?.startsWith(name))!;

describe("ContextPanel, what the next message carries", () => {
	beforeEach(() => {
		request.getHarnessConversation.mockResolvedValue({ ...conversation(), composer: { account: null, choice: { accountId: "acc", model: null, thinkingLevel: null } } });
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

	it("switches a server and single tools off in this chat only, and returns to the shared settings", async () => {
		request.listHarnessMcpServers.mockResolvedValue({ servers: [server("github"), server("files")], baseEnv: [] });
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		await waitFor(() => expect(screen.getAllByTestId("context-server")).toHaveLength(2));
		// An extension's tool stands under the extension, never among the built-in ones.
		fireEvent.click(within(screen.getByTestId("context-section-tools")).getByRole("button"));
		expect(within(screen.getByTestId("context-section-tools")).getAllByTestId("context-item").map((each) => each.textContent)).toEqual(["read≈100"]);
		fireEvent.click(screen.getByRole("button", { name: "Unload: files" }));
		await waitFor(() => expect(screen.getByTestId("context-pending")).toHaveTextContent("Servers off: files"));
		fireEvent.click(within(screen.getAllByTestId("context-server")[1]).getByRole("button", { name: /^github/ }));
		fireEvent.click(screen.getByRole("switch", { name: "Let the agent use search in this chat" }));
		await waitFor(() => expect(screen.getByTestId("context-pending")).toHaveTextContent("Tools off: search"));
		fireEvent.click(screen.getByRole("switch", { name: "Let the agent use generate_audio in this chat" }));
		await waitFor(() => expect(screen.getByTestId("context-pending")).toHaveTextContent("Tools off: search, generate_audio"));
		expect(sent()).toEqual([{ kind: "server", server: "files", on: false, shared: true }, { kind: "tool", tool: "mcp__github__search", on: false }, { kind: "tool", extension: "audio", tool: "generate_audio", on: false }]);
		expect(screen.getByTestId("context-inherit")).toHaveTextContent("Only in this chat: 1 MCP server off, 2 tools off.");
		fireEvent.click(screen.getByTestId("context-inherit-reset"));
		await waitFor(() => expect(screen.queryByTestId("context-inherit")).toBeNull());
		expect(sent()[3]).toEqual({ kind: "inherit" });
	});

	it("loads another app's server in this chat with one click, says it is not running, and retries", async () => {
		const found = server("unreal", "off", { found: "claude-code:unreal", trusted: true, apps: ["claude-code"], transport: "http", url: { text: "http://127.0.0.1:8000/mcp", masked: false } });
		request.listHarnessMcpServers.mockResolvedValueOnce({ servers: [found], baseEnv: [] }).mockResolvedValue({ servers: [{ ...found, found: undefined, approval: "a1" }], baseEnv: [] });
		request.loadHarnessMcpServer.mockImplementation(async () => {
			choices = loadContextServer(choices, "unreal", "a1");
			window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { projectId: "p1", taskId: "t1", runId: "", kind: "context-choices", choices } }));
			return { name: "unreal" };
		});
		request.testHarnessMcpServer.mockResolvedValueOnce({ ok: false, offline: true, error: "refused", durationMs: 1 }).mockResolvedValue({ ok: true, tools: [{ name: "spawn_actor" }], durationMs: 1 });
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		await waitFor(() => expect(screen.getByRole("button", { name: "Load: unreal" })).toBeEnabled());
		expect(request.testHarnessMcpServer).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Load: unreal" }));
		await waitFor(() => expect(screen.getByTestId("context-server-trouble")).toBeInTheDocument());
		expect(request.loadHarnessMcpServer).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", server: { name: "unreal", hash: "h", found: "claude-code:unreal" } });
		expect(screen.queryByRole("dialog")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Retry: unreal" }));
		await waitFor(() => expect(screen.getByTestId("context-server")).toHaveTextContent("On · 1 tool"));
		fireEvent.click(screen.getByRole("button", { name: "Unload: unreal" }));
		await waitFor(() => expect(choices.chosen.serversOn).toEqual({}));
		expect(choices.chosen.serversOff).toEqual([]);
	});

	it("shows the whole definition before it loads a server typed in here", async () => {
		request.listHarnessMcpServers.mockResolvedValue({ servers: [server("typed", "off")], baseEnv: [] });
		request.loadHarnessMcpServer.mockResolvedValue({ name: "typed" });
		request.getHarnessContext.mockResolvedValue(MANIFEST);
		renderPanel();
		await waitFor(() => expect(screen.getByRole("button", { name: "Load: typed" })).toBeEnabled());
		fireEvent.click(screen.getByRole("button", { name: "Load: typed" }));
		expect(await screen.findByTestId("harness-mcp-consent")).toBeInTheDocument();
		expect(request.loadHarnessMcpServer).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTestId("harness-mcp-consent-confirm"));
		await waitFor(() => expect(request.loadHarnessMcpServer).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", server: { name: "typed", hash: "h", reviewed: true } }));
	});

	it("offers no server controls on someone else's code", async () => {
		request.listHarnessMcpServers.mockResolvedValue({ servers: [server("github")], baseEnv: [] });
		request.getHarnessContext.mockResolvedValue({ ...withSkills(skill("alpha")), foreignCode: true });
		renderPanel("docked", { ...TASK, foreignCode: true } as Task);
		expect(await screen.findByTestId("context-mcp-foreign")).toBeInTheDocument();
		expect(screen.getByTestId("context-skills-foreign")).toBeInTheDocument();
		expect(screen.queryByTestId("context-server")).toBeNull();
		expect(row("alpha")).toBeInTheDocument();
	});
});

