import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import StuckPreparationPopover, { pickStuckTask } from "../StuckPreparationPopover";
import { I18nProvider } from "../../i18n";
import type { Task } from "../../../shared/types";
import { STUCK_PREPARATION_FETCH_THRESHOLD_MS } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			openSystemSettings: vi.fn().mockResolvedValue({ ok: true }),
			cancelTaskPreparation: vi.fn().mockResolvedValue({}),
			// Default 60_000 mirrors STUCK_PREPARATION_FETCH_THRESHOLD_MS — kept
			// inline because vi.mock hoists and cannot reference imports.
			getStuckPreparationThresholdMs: vi.fn().mockResolvedValue({ ms: 60_000 }),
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

function renderPopover(tasks: Task[], forcePlatformMac = true) {
	return render(
		<I18nProvider>
			<StuckPreparationPopover tasks={tasks} forcePlatformMac={forcePlatformMac} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	document.body.innerHTML = "";
	mockedApi.request.openSystemSettings.mockClear();
	mockedApi.request.cancelTaskPreparation.mockClear();
	mockedApi.request.getStuckPreparationThresholdMs.mockClear();
});

describe("pickStuckTask", () => {
	const now = Date.parse("2026-05-18T12:00:00Z");
	const stuckStart = new Date(now - STUCK_PREPARATION_FETCH_THRESHOLD_MS - 30_000).toISOString();

	it("returns the task when stuck past threshold", () => {
		const task = makeTask({ preparing: true, preparingStage: "fetching-origin", preparingStartedAt: stuckStart });
		expect(pickStuckTask([task], now, new Set())?.id).toBe(task.id);
	});
});

describe("StuckPreparationPopover", () => {
	it("calls cancelTaskPreparation when the Cancel button is clicked", async () => {
		makeAnchor("task-aaaaaaaa");
		const task = makeTask({ preparing: true, preparingStage: "fetching-origin", preparingStartedAt: isoAgoMs(STUCK_PREPARATION_FETCH_THRESHOLD_MS + 30_000) });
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
});
