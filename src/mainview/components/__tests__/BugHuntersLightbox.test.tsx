import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BugHuntersLightbox from "../BugHuntersLightbox";
import { I18nProvider } from "../../i18n";
import type { AgentCheckResult, Project, Task } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			checkAgentAvailability: vi.fn(),
			getAgents: vi.fn(),
			getGlobalSettings: vi.fn(),
			spawnBugHuntersInTask: vi.fn(),
		},
	},
}));

vi.mock("../../analytics", () => ({
	trackAgentLaunched: vi.fn(),
	trackEvent: vi.fn(),
}));

vi.mock("../AgentConfigPicker", () => ({
	default: () => <div data-testid="agent-picker" />,
}));

import { api } from "../../rpc";

const project: Project = {
	id: "project-1",
	name: "Test project",
	path: "/tmp/project",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2026-01-01T00:00:00.000Z",
};

const task: Task = {
	id: "task-1",
	seq: 1,
	projectId: project.id,
	title: "Test task",
	description: "",
	status: "in-progress",
	baseBranch: "main",
	worktreePath: "/tmp/worktree",
	branchName: "fix/test",
	groupId: null,
	variantIndex: null,
	agentId: null,
	configId: null,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
};

function pressHandledEnter() {
	// What a Select's Enter looks like once it picked a row: already handled, and the
	// dialog it opened has pulled focus onto a plain container.
	const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
	ev.preventDefault();
	document.body.dispatchEvent(ev);
}

describe("BugHuntersLightbox", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(api.request.checkAgentAvailability).mockResolvedValue([]);
		vi.mocked(api.request.getAgents).mockResolvedValue([
			{ id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [], defaultConfigId: "claude-default" },
		]);
		vi.mocked(api.request.getGlobalSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
		});
	});

	it("launches the picker's default hunter count and closes", async () => {
		vi.mocked(api.request.spawnBugHuntersInTask).mockResolvedValue({ spawned: 3 });
		const onClose = vi.fn();
		render(
			<I18nProvider>
				<BugHuntersLightbox task={task} project={project} onClose={onClose} />
			</I18nProvider>,
		);

		await userEvent.click(await screen.findByRole("button", { name: /Launch 3 hunters/ }));

		expect(api.request.spawnBugHuntersInTask).toHaveBeenCalledWith({
			taskId: task.id,
			projectId: project.id,
			agentId: "builtin-claude",
			configId: "claude-default",
			count: 3,
			accountId: undefined,
		});
		expect(onClose).toHaveBeenCalled();
	});

	it("leaves Enter to the focused button, so Cancel cancels instead of launching", async () => {
		const onClose = vi.fn();
		render(
			<I18nProvider>
				<BugHuntersLightbox task={task} project={project} onClose={onClose} />
			</I18nProvider>,
		);
		await screen.findByRole("button", { name: /Launch 3 hunters/ });
		screen.getByRole("button", { name: "Cancel" }).focus();
		await userEvent.keyboard("{Enter}");
		expect(onClose).toHaveBeenCalledOnce();
		expect(api.request.spawnBugHuntersInTask).not.toHaveBeenCalled();
	});

	it("does not launch on an Enter a control already handled, and does on a plain one right after opening", async () => {
		vi.mocked(api.request.spawnBugHuntersInTask).mockResolvedValue({ spawned: 3 });
		let close = () => {};
		const ui = (open: boolean) => (
			<I18nProvider>
				<button type="button">Find bugs</button>
				{open && <BugHuntersLightbox task={task} project={project} onClose={() => close()} />}
			</I18nProvider>
		);
		const { rerender } = render(ui(false));
		close = () => rerender(ui(false));
		// The button that opened the window has focus, as after a click in a browser.
		screen.getByRole("button", { name: "Find bugs" }).focus();
		rerender(ui(true));
		// Enabled = settings loaded, the same gate the Enter handler checks.
		await vi.waitFor(() => expect(screen.getByRole("button", { name: /Launch 3 hunters/ })).toBeEnabled());
		pressHandledEnter();
		expect(api.request.spawnBugHuntersInTask).not.toHaveBeenCalled();
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(api.request.spawnBugHuntersInTask).toHaveBeenCalledTimes(1);
		// Not back on the button: the next keys belong to the terminal, and an Enter must not reopen the window.
		expect(document.body).toHaveFocus();
	});

	it("does not launch on Enter once the agent turns out not to be installed", async () => {
		let answer = (_: AgentCheckResult[]) => {};
		vi.mocked(api.request.checkAgentAvailability).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
		render(
			<I18nProvider>
				<BugHuntersLightbox task={task} project={project} onClose={vi.fn()} />
			</I18nProvider>,
		);
		const launch = await screen.findByRole("button", { name: /Launch 3 hunters/ });
		await vi.waitFor(() => expect(launch).toBeEnabled());
		// The answer lands after the settings, so a key handler left from before it would still launch.
		answer([{ agentId: "builtin-claude", name: "Claude", installed: false }] as AgentCheckResult[]);
		await vi.waitFor(() => expect(launch).toBeDisabled());
		await userEvent.keyboard("{Enter}");
		expect(api.request.spawnBugHuntersInTask).not.toHaveBeenCalled();
	});

	it("shows the backend's failure and stays open instead of pretending hunters started", async () => {
		vi.mocked(api.request.spawnBugHuntersInTask).mockRejectedValue(
			new Error("the task terminal is not running, so it has no pane to split"),
		);
		const onClose = vi.fn();
		render(
			<I18nProvider>
				<BugHuntersLightbox task={task} project={project} onClose={onClose} />
			</I18nProvider>,
		);

		await userEvent.click(await screen.findByRole("button", { name: /Launch 3 hunters/ }));

		expect(await screen.findByText(/the task terminal is not running/)).toBeInTheDocument();
		expect(onClose).not.toHaveBeenCalled();
	});
});
