import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { BranchStatus, Project, Task } from "../../../../shared/types";
import { I18nProvider } from "../../../i18n";
import { clearBranchStatusCache } from "../branchStatusCache";
import { useTaskBranchStatus } from "../useTaskBranchStatus";
import { toast } from "../../../toast";

const getBranchStatus = vi.fn();
const refreshTaskPrStatus = vi.fn().mockResolvedValue({ outcome: "updated" });

vi.mock("../../../rpc", () => ({
	api: { request: { getBranchStatus: (...args: unknown[]) => getBranchStatus(...args), refreshTaskPrStatus: (...args: unknown[]) => refreshTaskPrStatus(...args) } },
}));

vi.mock("../../../toast", () => ({ toast: { info: vi.fn(), error: vi.fn() } }));

vi.mock("../../../utils/offerMergeCompletion", () => ({ offerMergeCompletion: vi.fn() }));

const project = { id: "project-1", defaultBaseBranch: "main" } as Project;

function taskWithId(id: string): Task {
	return { id, status: "in-progress", worktreePath: `/wt/${id}`, baseBranch: "main" } as Task;
}

function statusFor(ahead: number): BranchStatus {
	return { ahead, behind: 0, insertions: 0, deletions: 0, diffFiles: 0, diffInsertions: 0, diffDeletions: 0 } as BranchStatus;
}

function wrapper({ children }: { children: ReactNode }) {
	return <I18nProvider>{children}</I18nProvider>;
}

const dispatch = vi.fn();

function renderForTask(task: Task) {
	return renderHook(
		({ task: t }: { task: Task }) =>
			useTaskBranchStatus({ task: t, project, dispatch, isTaskActive: true }),
		{ wrapper, initialProps: { task } },
	);
}

describe("useTaskBranchStatus — stale-while-refreshing status", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearBranchStatusCache();
	});

	it("shows the task's last known status immediately when switching back to it", async () => {
		getBranchStatus.mockImplementation(({ taskId }: { taskId: string }) =>
			Promise.resolve(statusFor(taskId === "task-a" ? 3 : 7)),
		);

		const { result, rerender } = renderForTask(taskWithId("task-a"));
		await waitFor(() => expect(result.current.branchStatus?.ahead).toBe(3));

		await act(async () => rerender({ task: taskWithId("task-b") }));
		await waitFor(() => expect(result.current.branchStatus?.ahead).toBe(7));

		// Back to A: the cached numbers paint on the first render, no spinner.
		let pending: (status: BranchStatus) => void = () => {};
		getBranchStatus.mockImplementation(() => new Promise<BranchStatus>((resolve) => { pending = resolve; }));
		rerender({ task: taskWithId("task-a") });
		expect(result.current.branchStatus?.ahead).toBe(3);
		expect(result.current.statusLoading).toBe(false);

		// The refetch replaces them in place once it lands.
		await act(async () => { pending(statusFor(5)); });
		await waitFor(() => expect(result.current.branchStatus?.ahead).toBe(5));
	});
});

describe("useTaskBranchStatus — poll failure", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearBranchStatusCache();
	});

	it("exposes an error instead of loading forever, and retry forces a refresh", async () => {
		getBranchStatus.mockRejectedValueOnce(new Error("boom"));
		const { result } = renderForTask(taskWithId("task-err"));

		await waitFor(() => expect(result.current.statusError).toContain("boom"));
		expect(result.current.statusLoading).toBe(false);
		expect(getBranchStatus.mock.calls[0][0].refresh).toBeUndefined();

		getBranchStatus.mockResolvedValue(statusFor(4));
		await act(async () => { await result.current.handleRefreshStatus(); });

		expect(getBranchStatus).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true }));
		await waitFor(() => expect(result.current.branchStatus?.ahead).toBe(4));
		expect(result.current.statusError).toBeNull();
	});

	it("refreshes quietly: same forced fetch, but a failure only sets the error, never a toast", async () => {
		getBranchStatus.mockResolvedValue(statusFor(1));
		const { result } = renderForTask(taskWithId("task-quiet"));
		await waitFor(() => expect(result.current.branchStatus?.ahead).toBe(1));

		getBranchStatus.mockRejectedValueOnce(new Error("offline"));
		await act(async () => { await result.current.refreshStatusQuietly(); });

		expect(getBranchStatus).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true }));
		expect(result.current.statusError).toContain("offline");
		expect(toast.error).not.toHaveBeenCalled();
	});

	it("turns a status request that never resolves into an error after the poll timeout", async () => {
		vi.useFakeTimers();
		try {
			getBranchStatus.mockImplementation(() => new Promise<BranchStatus>(() => {}));
			const { result } = renderForTask(taskWithId("task-hung"));

			await act(async () => { await vi.advanceTimersByTimeAsync(19_000); });
			expect(result.current.statusError).toBeNull();
			expect(result.current.statusLoading).toBe(true);

			await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
			expect(result.current.statusError).toContain("timed out after 20 s");
			expect(result.current.statusLoading).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});
});

