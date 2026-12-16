import { act, render, screen } from "@testing-library/react";
import type { Project, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import TaskPreparingView, { SETUP_OUTPUT_POLL_MS } from "../TaskPreparingView";

const getSetupScriptOutput = vi.fn();
vi.mock("../../rpc", () => ({
	api: { request: { getSetupScriptOutput: (...args: unknown[]) => getSetupScriptOutput(...args), cancelTaskPreparation: vi.fn() } },
	isElectrobun: false,
}));

const project = { id: "p1", name: "Test Project", path: "/tmp/test" } as Project;
const task = {
	id: "t1",
	projectId: "p1",
	title: "Task",
	status: "in-progress",
	preparing: true,
	preparingStage: "running-setup",
	agentId: "builtin-dev3",
} as unknown as Task;

function renderView(overrides: Partial<Task> = {}) {
	return render(
		<I18nProvider>
			<TaskPreparingView task={{ ...task, ...overrides }} project={project} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	vi.useFakeTimers();
	getSetupScriptOutput.mockReset();
});

afterEach(() => vi.useRealTimers());

describe("the preparing view while a dev3 task's setup script runs", () => {
	it("shows the script's last lines and reads them again while it runs", async () => {
		getSetupScriptOutput.mockResolvedValueOnce({ tail: "resolving packages" }).mockResolvedValue({ tail: "resolving packages\nadded 812 packages" });
		renderView();
		await act(async () => {});
		expect(screen.getByTestId("setup-script-output").textContent).toBe("resolving packages");
		await act(async () => {
			vi.advanceTimersByTime(SETUP_OUTPUT_POLL_MS);
		});
		expect(screen.getByTestId("setup-script-output").textContent).toContain("added 812 packages");
		expect(getSetupScriptOutput).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" });
	});

	it("says there is no output yet instead of an empty box", async () => {
		getSetupScriptOutput.mockResolvedValue({ tail: "" });
		renderView();
		await act(async () => {});
		expect(screen.getByTestId("setup-script-output").textContent).toBe("No output yet");
	});

	it("shows nothing for a terminal task, whose pane streams the script, or at another stage", async () => {
		renderView({ agentId: "claude" });
		renderView({ preparingStage: "creating-worktree" });
		await act(async () => {});
		expect(screen.queryByTestId("setup-script-output")).toBeNull();
		expect(getSetupScriptOutput).not.toHaveBeenCalled();
	});
});
