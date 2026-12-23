import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DEV3_AGENT_ID } from "../../../shared/dev3-agent";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import type { Task } from "../../../shared/types";
import { focusHarnessChat } from "../../harness/chat-selection";
import { _resetComposerMemory } from "../../harness/HarnessComposer";
import { useFileDrop } from "../../hooks/useFileDrop";
import { I18nProvider } from "../../i18n";
import { installTaskPanelBuiltins } from "../../task-panels/__tests__/install-builtins";
import TaskPanelInstances from "../../task-panels/TaskPanelInstances";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import TaskWorkspacePane from "../TaskWorkspacePane";

const request = vi.hoisted(() => ({
	exitCopyModeAllPanes: vi.fn().mockResolvedValue(undefined),
	getAgents: vi.fn(),
	taskPaneState: vi.fn(),
	getHarnessConversation: vi.fn(),
	getTaskReview: vi.fn().mockResolvedValue(null),
	listHarnessSkills: vi.fn().mockResolvedValue({ scope: "own:", skills: [] }),
	listHarnessModels: vi.fn(),
	listRecalledHarnessSteers: vi.fn().mockResolvedValue([]),
	getHarnessUsage: vi.fn(() => new Promise(() => {})),
	readHarnessImage: vi.fn(async () => ({ dataUrl: null })),
}));
const upload = vi.hoisted(() => vi.fn(async (_projectId: string, file: File) => `uploads/${file.name}`));
vi.mock("../../confirm", () => ({ confirm: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));
vi.mock("../../utils/uploadDroppedFile", () => ({ uploadDroppedFile: upload }));
vi.mock("../TaskTerminal", () => ({ default: () => <div data-testid="tmux" /> }));
installImmediateIntersectionObserver();

const ids = { projectId: "project", taskId: "example" };
const task: Task = {
	id: ids.taskId, projectId: ids.projectId, seq: 1, title: "Example", description: "", status: "in-progress",
	baseBranch: "main", branchName: "topic", groupId: null, variantIndex: null, worktreePath: "/tmp/example",
	agentId: "synthetic", configId: null, createdAt: "", updatedAt: "",
	sessionState: { panes: [{ main: true, paneId: "%3", agentId: "synthetic", agentCmd: "synthetic", configId: null, sessionId: null }] },
	harnessChats: ["first", "second"].map((id) => ({ id, accountId: "fake", accountLabel: "Fake", configId: "dev3-never-ask" })),
};

const conversation = (): HarnessConversation => ({
	messages: [], truncated: false, sessionId: "session-1", runningRunId: null, runningMessage: null, runStarts: {}, runStats: {},
	interrupted: false, newerVersion: false, queued: 0, questions: { open: [], settled: [] }, approval: null, extensionFailure: null,
	unsentTurn: null, queue: { items: [], together: true, held: false, waitsFor: null },
	composer: {
		account: { id: "fake", label: "Fake", email: null, signedIn: true, status: "ready" },
		choice: { accountId: "fake", model: { provider: "fake", id: "vision" }, thinkingLevel: null },
	},
});

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (name: string) => new File([new Uint8Array([...PNG_HEAD, 1, 1, 1, 1])], name, { type: "image/png" });
const pdf = (name: string) => new File(["%PDF-1.4\n"], name, { type: "application/pdf" });
const files = (name: string, make = png) => ({ dataTransfer: { types: ["Files"], files: [make(name)] } });
const refusals = () => screen.queryAllByTestId("harness-tray-refused").map((note) => note.dataset.reason);
const tray = () => screen.queryAllByTestId("harness-tray-image").map((card) => card.getAttribute("title"));
const outside = () => document.body.appendChild(document.createElement("aside"));

function DropZone({ onPath }: { onPath: (path: string) => void }) {
	const drop = useFileDrop(ids.projectId, onPath);
	return <div data-testid="drop-zone" onDragOver={drop.handleDragOver} onDrop={drop.handleDrop} />;
}

function mount(extra?: React.ReactNode) {
	return render(
		<I18nProvider>
			<TaskPanelInstances tasks={[task]} />
			<TaskWorkspacePane {...ids} tasks={[task]} projects={[]} navigate={vi.fn()} dispatch={vi.fn()} inlineDiffRequest={null} onCloseInlineDiff={vi.fn()} />
			{extra}
		</I18nProvider>,
	);
}

async function openChat(id: string | null) {
	act(() => focusHarnessChat(task.id, id));
	if (id) await screen.findByTestId("harness-composer");
}

beforeEach(async () => {
	vi.clearAllMocks();
	sessionStorage.clear();
	_resetComposerMemory();
	focusHarnessChat(task.id, null);
	await installTaskPanelBuiltins();
	request.getAgents.mockResolvedValue([{ id: DEV3_AGENT_ID }]);
	request.taskPaneState.mockResolvedValue({ agentPanes: [{ paneId: "%3", main: false, agent: "Synthetic" }] });
	request.getHarnessConversation.mockImplementation(async () => conversation());
	request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "vision", name: "Vision", images: true }]);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	document.querySelectorAll("body > aside, body > [data-overlay]").forEach((node) => node.remove());
});

describe("a file dropped off the conversation in a task with two chats", () => {
	it("lands only in the chat on screen", async () => {
		mount();
		await openChat("first");
		expect(screen.getAllByTestId("harness-conversation-view")).toHaveLength(1);
		expect(fireEvent.drop(outside(), files("one.png"))).toBe(false);
		await waitFor(() => expect(tray()).toEqual(["one.png"]));

		await openChat("second");
		await waitFor(() => expect(tray()).toEqual([]));
		fireEvent.drop(outside(), files("two.png"));
		await waitFor(() => expect(tray()).toEqual(["two.png"]));

		await openChat("first");
		await waitFor(() => expect(tray()).toEqual(["one.png"]));
	});

	it("is left alone while the terminal is on screen, so no hidden chat takes it", async () => {
		mount();
		await openChat("first");
		await openChat(null);
		await waitFor(() => expect(screen.queryByTestId("harness-conversation-view")).toBeNull());
		expect(fireEvent.dragOver(outside(), files("x.png"))).toBe(true);
		expect(fireEvent.drop(outside(), files("x.png"))).toBe(true);
		await openChat("first");
		expect(tray()).toEqual([]);
	});

	it("is stopped but not attached when it lands on a dialog, its backdrop or a role-less overlay", async () => {
		mount();
		await openChat("first");
		const backdrop = document.body.appendChild(document.createElement("div"));
		backdrop.dataset.overlay = "";
		backdrop.style.position = "fixed";
		const panel = backdrop.appendChild(document.createElement("div"));
		panel.setAttribute("role", "dialog");
		const lightbox = document.body.appendChild(document.createElement("div"));
		lightbox.dataset.overlay = "";
		lightbox.style.position = "fixed";
		const picture = lightbox.appendChild(document.createElement("img"));
		for (const target of [backdrop, panel, picture]) {
			expect(fireEvent.drop(target, files("modal.png"))).toBe(false);
		}
		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
		expect(tray()).toEqual([]);
	});

	it("does not attach a file dropped on the side panels' drawer over the chat, and says where to drop it", async () => {
		vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
		const measured = HTMLElement.prototype.getBoundingClientRect;
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
			return this.hasAttribute("data-task-workspace") ? new DOMRect(0, 0, 1000, 800) : measured.call(this);
		});
		mount();
		await openChat("first");
		for (const make of [png, pdf]) {
			fireEvent.click(await screen.findByTestId("task-dock-show"));
			const drawer = await screen.findByTestId("task-dock");
			expect(drawer).toHaveAttribute("data-drawer");
			expect(fireEvent.dragOver(drawer, files("panel.png"))).toBe(false);
			expect(fireEvent.drop(within(drawer).getByTestId("session-panel"), files(`panel-${make.name}`, make))).toBe(false);
			await waitFor(() => expect(refusals()).toEqual(["drawer"]));
			await waitFor(() => expect(screen.queryByTestId("task-dock")).toBeNull());
		}
		expect(screen.getByTestId("harness-tray-refused")).toHaveTextContent("Drop files on the conversation to attach them");
		expect(tray()).toEqual([]);
		fireEvent.drop(screen.getByTestId("harness-conversation-view"), files("aimed.png"));
		await waitFor(() => expect(tray()).toEqual(["aimed.png"]));
	});

	it("leaves a working drop zone and a terminal-style handler to take the file themselves", async () => {
		const onPath = vi.fn();
		mount(<DropZone onPath={onPath} />);
		await openChat("first");
		fireEvent.drop(screen.getByTestId("drop-zone"), files("zone.png"));
		await waitFor(() => expect(onPath).toHaveBeenCalledWith("uploads/zone.png"));

		const terminal = outside();
		const terminalDrop = vi.fn((e: Event) => { e.preventDefault(); e.stopPropagation(); });
		terminal.addEventListener("drop", terminalDrop);
		fireEvent.drop(terminal, files("term.png"));
		expect(terminalDrop).toHaveBeenCalledTimes(1);

		await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
		expect(tray()).toEqual([]);
	});
});
