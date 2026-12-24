import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { startAutoClock } from "../../../../test-auto-clock";
import userEvent from "@testing-library/user-event";
import type { Project, Task } from "../../../shared/types";
import { DEV3_AGENT_ID } from "../../../shared/dev3-agent";
import { harnessConversationKey } from "../../../shared/harness-chats";
import { I18nProvider } from "../../i18n";

vi.mock("../../rpc", () => ({ api: { request: { getAllProjectTasks: vi.fn(), getTasks: vi.fn() } } }));
vi.mock("../../harness/chat-selection", () => ({ focusHarnessChat: vi.fn() }));

import { api } from "../../rpc";
import { focusHarnessChat } from "../../harness/chat-selection";
import { _resetUnsentDrafts, noteDraftProject, registerUnsentDraftSource } from "../../harness/unsent-drafts";
import { setSensitiveProjectIds } from "../../sensitive-projects";
import { setStreamerMode } from "../../streamer-mode";
import RestartBlockerList, { type RestartBlockerListProps } from "../RestartBlockerList";

const request = vi.mocked(api, true).request;
const task = (id: string, seq: number, over: Partial<Task> = {}) => ({ id, seq, projectId: "p1", title: `Task ${id}`, status: "in-progress", variantIndex: null, ...over }) as Task;
const projects = [{ id: "p1", name: "Here" }, { id: "p2", name: "Elsewhere" }] as Project[];
const chat = (taskId: string, over: { projectId?: string; chatId?: string } = {}) => ({ projectId: "p1", taskId, chatId: null, ...over });

function setup(props: Partial<RestartBlockerListProps>, closed = false) {
	const navigate = vi.fn();
	const onOpen = vi.fn();
	const ui = (over: Partial<RestartBlockerListProps>) => (
		<I18nProvider>
			<RestartBlockerList chats={[]} waiting draftsHeld={0} tasks={[]} projects={projects} currentProjectId="p1" navigate={navigate} onOpen={onOpen} {...props} {...over} />
		</I18nProvider>
	);
	const view = render(ui({}));
	const toggle = screen.queryByTestId("update-blockers-toggle");
	if (toggle && !closed) fireEvent.click(toggle);
	return { navigate, onOpen, update: (over: Partial<RestartBlockerListProps>) => view.rerender(ui(over)) };
}

beforeEach(() => {
	vi.clearAllMocks();
	request.getAllProjectTasks.mockResolvedValue([]);
	request.getTasks.mockResolvedValue([]);
});
afterEach(() => {
	_resetUnsentDrafts();
	setStreamerMode(false);
	setSensitiveProjectIds([], true);
});

describe("RestartBlockerList", () => {
	it("is one row with a count; the chats open beside it on hover, and the keyboard lands inside", async () => {
		startAutoClock();
		setup({ chats: [chat("a"), chat("b")], tasks: [task("a", 1), task("b", 2)] }, true);
		const toggle = screen.getByRole("button", { name: /Chats holding the restart ?2/ });
		expect(screen.queryByTestId("update-blockers")).toBeNull();
		fireEvent.mouseEnter(toggle);
		expect(await screen.findByTestId("update-blockers-panel")).toBeInTheDocument();
		fireEvent.mouseLeave(toggle);
		await waitFor(() => expect(screen.queryByTestId("update-blockers")).toBeNull());
		toggle.focus();
		await userEvent.keyboard("{Enter}");
		expect(screen.getByRole("button", { name: /Task a/ })).toHaveFocus();
		await userEvent.keyboard("{Escape}");
		expect(screen.queryByTestId("update-blockers")).toBeNull();
		expect(toggle).toHaveFocus();
	});

	it("opens a dev3 task's own conversation, even where a terminal tab was picked", async () => {
		const { navigate, onOpen } = setup({ chats: [chat("own")], tasks: [task("own", 12, { agentId: DEV3_AGENT_ID, variantIndex: 2 })] });
		await userEvent.click(screen.getByRole("button", { name: /#12-2 ?Task own.*Working/ }));
		expect(focusHarnessChat).toHaveBeenCalledWith("own", "dev3");
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1", activeTaskId: "own" });
		expect(onOpen).toHaveBeenCalledOnce();
	});

	it("tells two chats of one task apart and opens the one clicked", async () => {
		const both = task("t", 5, { harnessChats: [{ id: "c1" }, { id: "c2" }] as Task["harnessChats"] });
		setup({ chats: [chat("t", { chatId: "c1" }), chat("t", { chatId: "c2" })], tasks: [both] });
		expect(screen.getAllByTestId("update-blocker")).toHaveLength(2);
		await userEvent.click(screen.getByRole("button", { name: /dev3 Agent 2/ }));
		expect(focusHarnessChat).toHaveBeenCalledWith("t", "c2");
	});

	it("finds a task on another board, names its project and goes there", async () => {
		request.getAllProjectTasks.mockResolvedValue([{ projectId: "p2", tasks: [task("far", 3, { projectId: "p2" })], todoCount: 0 }]);
		const { navigate } = setup({ chats: [chat("far", { projectId: "p2" }), chat("near")], tasks: [task("near", 4)] });
		const far = await screen.findByRole("button", { name: /Task far.*Elsewhere/ });
		expect(screen.getByRole("button", { name: /Task near/ })).not.toHaveTextContent("Here");
		await userEvent.click(far);
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p2", activeTaskId: "far" });
	});

	it("drops a chat that finished and says when a task left the board, without a link", async () => {
		request.getAllProjectTasks.mockResolvedValue([{ projectId: "p2", tasks: [task("far", 3, { projectId: "p2" })], todoCount: 0 }]);
		const chats = [chat("far", { projectId: "p2" }), chat("near")];
		const { update } = setup({ chats, tasks: [task("near", 4)] });
		await screen.findByRole("button", { name: /Task far/ });
		act(() => { window.dispatchEvent(new CustomEvent("rpc:taskRemoved", { detail: { taskId: "far", projectId: "p2" } })); });
		expect(screen.queryByRole("button", { name: /Task far/ })).toBeNull();
		expect(screen.getByText("Task no longer on the board")).toBeInTheDocument();
		update({ chats: [chat("near")] });
		expect(screen.getAllByTestId("update-blocker")).toHaveLength(1);
	});

	it("opens a closed task's card instead of a terminal it no longer has", async () => {
		_resetUnsentDrafts();
		registerUnsentDraftSource(() => [{ chatKey: "shut", kind: "text" }]);
		noteDraftProject("shut", "p2");
		request.getTasks.mockResolvedValue([task("shut", 9, { projectId: "p2", status: "completed" })]);
		const { navigate } = setup({});
		await userEvent.click(await screen.findByRole("button", { name: /Task shut.*Unsent message/ }));
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p2", taskDetailId: "shut" });
	});

	it("joins a chat's work and its unsent input in one row, and lists drafts only while a restart waits", () => {
		registerUnsentDraftSource(() => [{ chatKey: harnessConversationKey("t", "c1"), kind: "stash" }]);
		const props = { chats: [chat("t", { chatId: "c1" })], tasks: [task("t", 5, { harnessChats: [{ id: "c1" }] as Task["harnessChats"] })] };
		const { update } = setup(props);
		expect(screen.getAllByTestId("update-blocker")).toHaveLength(1);
		expect(screen.getByTestId("update-blocker")).toHaveTextContent("Working · Stashed draft");
		update({ waiting: false });
		expect(screen.getByTestId("update-blocker")).not.toHaveTextContent("Stashed draft");
	});

	it("masks a sensitive project's title and name on camera, tooltip included", async () => {
		setSensitiveProjectIds(["p2"], true);
		setStreamerMode(true);
		setup({ chats: [chat("far", { projectId: "p2" })], tasks: [task("far", 3, { projectId: "p2" })] });
		await waitFor(() => expect(screen.getByText("Task far")).toHaveClass("streamer-private"));
		expect(screen.getByText("Elsewhere")).toHaveClass("streamer-private");
		expect(screen.getByRole("button", { name: /Task far/ })).not.toHaveAttribute("title");
	});
});
