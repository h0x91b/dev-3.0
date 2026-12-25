import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Project, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";

vi.mock("../../rpc", () => ({ api: { request: { getAllProjectTasks: vi.fn(), getTasks: vi.fn() } } }));
vi.mock("../../harness/chat-selection", () => ({ focusHarnessChat: vi.fn() }));

import { api } from "../../rpc";
import { _resetUnsentDrafts } from "../../harness/unsent-drafts";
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
	it("finds a task on another board, names its project and goes there", async () => {
		request.getAllProjectTasks.mockResolvedValue([{ projectId: "p2", tasks: [task("far", 3, { projectId: "p2" })], todoCount: 0 }]);
		const { navigate } = setup({ chats: [chat("far", { projectId: "p2" }), chat("near")], tasks: [task("near", 4)] });
		const far = await screen.findByRole("button", { name: /Task far.*Elsewhere/ });
		expect(screen.getByRole("button", { name: /Task near/ })).not.toHaveTextContent("Here");
		await userEvent.click(far);
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p2", activeTaskId: "far" });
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
