import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import StuckPreparationPopover from "../StuckPreparationPopover";
import { I18nProvider } from "../../i18n";
import type { Task } from "../../../shared/types";
import { STUCK_PREPARATION_THRESHOLD_MS } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			openSystemSettings: vi.fn().mockResolvedValue({ ok: true }),
			cancelTaskPreparation: vi.fn().mockResolvedValue({}),
			// Default 60_000 mirrors STUCK_PREPARATION_THRESHOLD_MS — kept
			// inline because vi.mock hoists and cannot reference imports.
			getStuckPreparationThresholdMs: vi.fn().mockResolvedValue({ ms: 60_000 }),
			hasFullDiskAccess: vi.fn().mockResolvedValue({ granted: false }),
			resolveTaskPrRef: vi.fn().mockResolvedValue(null),
		},
	},
}));

import { api } from "../../rpc";
const mockedApi = vi.mocked(api, true);

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "task-aaaaaaaa",
		seq: 1,
		projectId: "proj-1",
		title: "Fix login",
		description: "Fix login",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2026-05-18T10:00:00Z",
		updatedAt: "2026-05-18T10:00:00Z",
		...overrides,
	};
}

function isoAgoMs(ms: number): string {
	return new Date(Date.now() - ms).toISOString();
}

function makeAnchor(taskId: string) {
	const el = document.createElement("div");
	el.setAttribute("data-task-id", taskId);
	el.style.position = "fixed";
	el.style.top = "100px";
	el.style.left = "100px";
	el.style.width = "200px";
	el.style.height = "120px";
	document.body.appendChild(el);
	return el;
}

function renderPopover(tasks: Task[]) {
	return render(
		<I18nProvider>
			<StuckPreparationPopover tasks={tasks} forcePlatformMac />
		</I18nProvider>,
	);
}

beforeEach(() => {
	document.body.innerHTML = "";
	mockedApi.request.openSystemSettings.mockClear();
	mockedApi.request.cancelTaskPreparation.mockClear();
	mockedApi.request.getStuckPreparationThresholdMs.mockClear();
});

describe("StuckPreparationPopover", () => {
	it("calls cancelTaskPreparation when the Cancel button is clicked", async () => {
		makeAnchor("task-aaaaaaaa");
		const task = makeTask({ preparing: true, preparingStage: "fetching-origin", preparingStartedAt: isoAgoMs(STUCK_PREPARATION_THRESHOLD_MS + 30_000) });
		const user = userEvent.setup();
		renderPopover([task]);
		const btn = await screen.findByTestId("stuck-prep-popover-cancel");
		await user.click(btn);
		expect(mockedApi.request.cancelTaskPreparation).toHaveBeenCalledWith({
			taskId: task.id,
			projectId: task.projectId,
		});
		await waitFor(() => {
			expect(document.querySelector("[data-stuck-preparation-popover]")).toBeNull();
		});
	});

	it.each([
		["the X", (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByTestId("stuck-prep-popover-close"))],
		["Escape", (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}")],
		["Keep waiting", (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByTestId("stuck-prep-popover-keep-waiting"))],
	])("%s closes it for this preparation only, and leaves the preparation alone", async (_name, close) => {
		makeAnchor("task-aaaaaaaa");
		makeAnchor("task-bbbbbbbb");
		const slow = (id: string, runId: string, over: Partial<Task> = {}) => makeTask({
			id, title: `${id} ${runId}`, preparing: true, preparingStage: "fetching-origin",
			preparingStartedAt: isoAgoMs(STUCK_PREPARATION_THRESHOLD_MS + 30_000),
			runtimeState: { runtime: "preparing", runId, updatedAt: 0 }, ...over,
		});
		const user = userEvent.setup();
		const view = (tasks: Task[]) => <I18nProvider><StuckPreparationPopover tasks={tasks} forcePlatformMac /></I18nProvider>;
		const { rerender } = render(view([slow("task-aaaaaaaa", "run-1")]));
		await screen.findByRole("dialog");
		await close(user);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(mockedApi.request.cancelTaskPreparation).not.toHaveBeenCalled();

		// The next git step of the same attempt stays quiet; another task does not.
		const later = slow("task-aaaaaaaa", "run-1", { preparingStage: "creating-worktree" });
		rerender(view([later, slow("task-bbbbbbbb", "run-9")]));
		expect((await screen.findByRole("dialog")).textContent).toContain("task-bbbbbbbb");
		await close(user);
		expect(screen.queryByRole("dialog")).toBeNull();

		rerender(view([slow("task-aaaaaaaa", "run-2")]));
		expect((await screen.findByRole("dialog")).textContent).toContain("run-2");
	});

	it("leaves Escape to the field the user is typing in", async () => {
		makeAnchor("task-aaaaaaaa");
		const user = userEvent.setup();
		renderPopover([makeTask({ preparing: true, preparingStage: "fetching-origin", preparingStartedAt: isoAgoMs(STUCK_PREPARATION_THRESHOLD_MS + 30_000) })]);
		await screen.findByRole("dialog");
		const field = document.body.appendChild(document.createElement("textarea"));
		const pressed = vi.fn();
		field.addEventListener("keydown", pressed);
		field.focus();
		await user.keyboard("{Escape}");
		expect(pressed).toHaveBeenCalledOnce();
		expect(screen.getByRole("dialog")).toBeTruthy();
	});
});
