import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task, Project, TaskStatus } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: { request: { moveTask: vi.fn() } },
}));
vi.mock("../../toast", () => ({
	toast: { error: vi.fn() },
}));
vi.mock("../../analytics", () => ({
	trackEvent: vi.fn(),
	agentNameFromId: vi.fn(() => "unknown"),
}));
vi.mock("../confirmTaskCompletion", () => ({
	confirmTaskCompletion: vi.fn().mockResolvedValue(true),
}));
vi.mock("../../task-sounds", () => {
	const playTaskCompletionSound = vi.fn((_status: string) => true);
	return {
		playTaskCompletionSound,
		claimTaskCompletionSound: vi.fn((_taskId: string, status: string) => ({ clientPlayedSound: playTaskCompletionSound(status) })),
	};
});

import { moveTaskToStatus, TASK_CLOSED_EVENT } from "../moveTaskToStatus";
import { api } from "../../rpc";
import { toast } from "../../toast";
import { confirmTaskCompletion } from "../confirmTaskCompletion";
import { playTaskCompletionSound } from "../../task-sounds";

const mockedMoveTask = vi.mocked(api.request.moveTask);
const mockedConfirm = vi.mocked(confirmTaskCompletion);
const mockedToastError = vi.mocked(toast.error);
const mockedSound = vi.mocked(playTaskCompletionSound);

const task = { id: "t1", projectId: "p1", status: "in-progress", worktreePath: "/wt" } as Task;
const project = { id: "p1", name: "P", path: "/p" } as Project;
const t = ((key: string) => key) as never;

function dispatchedStatuses(dispatch: ReturnType<typeof vi.fn>): TaskStatus[] {
	return dispatch.mock.calls
		.filter((c) => (c[0] as { type: string }).type === "updateTask")
		.map((c) => (c[0] as { task: Task }).task.status);
}

describe("moveTaskToStatus", () => {
	beforeEach(() => {
		mockedMoveTask.mockResolvedValue({ ...task, status: "completed" } as Task);
		mockedConfirm.mockResolvedValue(true);
		mockedSound.mockReturnValue(true);
	});
	afterEach(() => vi.clearAllMocks());

	it("optimistically completes, plays the sound instantly, then confirms with the server", async () => {
		const dispatch = vi.fn();
		const ok = await moveTaskToStatus({ task, project, newStatus: "completed", dispatch, t });

		expect(ok).toBe(true);
		// Sound fires before the RPC resolves (instant feedback).
		expect(mockedSound).toHaveBeenCalledWith("completed");
		// Optimistic + clearBell + server-confirmed update.
		expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "clearBell", taskId: "t1" }));
		expect(dispatchedStatuses(dispatch)).toEqual(["completed", "completed"]);
		// Because the UI played the sound, the backend is told to skip its push —
		// otherwise a second connected renderer (remote browser on the same
		// machine) would play it again.
		expect(mockedMoveTask).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", newStatus: "completed", clientPlayedSound: true });
	});

	describe("tells the app to leave the closed task's screen", () => {
		const closed = vi.fn((e: Event) => (e as CustomEvent).detail);
		beforeEach(() => window.addEventListener(TASK_CLOSED_EVENT, closed));
		afterEach(() => window.removeEventListener(TASK_CLOSED_EVENT, closed));

		it.each(["completed", "cancelled"] as const)("%s: before the server starts the teardown", async (newStatus) => {
			mockedMoveTask.mockReturnValue(new Promise(() => {}) as never);
			void moveTaskToStatus({ task, project, newStatus, dispatch: vi.fn(), t });
			await vi.waitFor(() => expect(mockedMoveTask).toHaveBeenCalled());
			expect(closed).toHaveReturnedWith({ taskId: "t1" });
			expect(closed.mock.invocationCallOrder[0]).toBeLessThan(mockedMoveTask.mock.invocationCallOrder[0]);
		});

		it("stays when the user declines or the task keeps running", async () => {
			mockedConfirm.mockResolvedValueOnce(false);
			await moveTaskToStatus({ task, project, newStatus: "completed", dispatch: vi.fn(), t });
			await moveTaskToStatus({ task, project, newStatus: "review-by-user", dispatch: vi.fn(), t });
			expect(closed).not.toHaveBeenCalled();
		});
	});

	it("links the failure toast to the task from any project's board", async () => {
		mockedMoveTask.mockRejectedValue(new Error("offline"));
		await moveTaskToStatus({ task, project, newStatus: "completed", dispatch: vi.fn(), t });
		expect(mockedToastError).toHaveBeenCalledWith("task.failedMove", { taskId: "t1", projectId: "p1" });
	});

	it("hands the server the attached repo its unsaved-work dialog checked, on the retry too", async () => {
		const inFolder = { ...task, attachedRepo: "/wt/linked" } as Task;
		mockedMoveTask.mockRejectedValueOnce(new Error("environment broken"));
		mockedConfirm.mockImplementationOnce(async (_t, _p, _s, _tt, _o, options) => { options?.onAttachedRepoChecked?.("/wt/linked"); return true; });

		await moveTaskToStatus({ task: inFolder, project, newStatus: "cancelled", dispatch: vi.fn(), t });

		expect(mockedMoveTask).toHaveBeenNthCalledWith(1, expect.objectContaining({ newStatus: "cancelled", approvedAttachedRepo: "/wt/linked" }));
		expect(mockedMoveTask).toHaveBeenNthCalledWith(2, expect.objectContaining({ force: true, approvedAttachedRepo: "/wt/linked" }));
	});

	it("approves nothing, yet still closes, when the unsaved-work check failed", async () => {
		const inFolder = { ...task, attachedRepo: "/wt/linked" } as Task;

		await moveTaskToStatus({ task: inFolder, project, newStatus: "cancelled", dispatch: vi.fn(), t });

		expect(mockedMoveTask).toHaveBeenCalledTimes(1);
		expect(mockedMoveTask.mock.calls[0]![0]).toMatchObject({ newStatus: "cancelled", approvedAttachedRepo: null });
	});

	it("approves no repo when the dialog was skipped, was declined, or the repo is outside the task folder", async () => {
		const inFolder = { ...task, attachedRepo: "/wt/linked" } as Task;
		await moveTaskToStatus({ task: inFolder, project, newStatus: "completed", dispatch: vi.fn(), t, confirm: false });
		await moveTaskToStatus({ task: { ...task, attachedRepo: "/repo" } as Task, project, newStatus: "completed", dispatch: vi.fn(), t });
		mockedConfirm.mockResolvedValueOnce(false);
		await moveTaskToStatus({ task: inFolder, project, newStatus: "completed", dispatch: vi.fn(), t });

		expect(mockedMoveTask).toHaveBeenCalledTimes(2);
		for (const call of mockedMoveTask.mock.calls) expect(call[0].approvedAttachedRepo).toBeUndefined();
	});

	it("passes the task opener into the terminal confirmation", async () => {
		const dispatch = vi.fn();
		const onOpenTask = vi.fn();

		await moveTaskToStatus({ task, project, newStatus: "completed", dispatch, t, onOpenTask });

		expect(mockedConfirm).toHaveBeenCalledWith(task, project, "completed", t, onOpenTask, expect.objectContaining({ alwaysConfirm: false }));
	});

	it("forces the dialog for a worktree-less task when alwaysConfirm is set", async () => {
		const dispatch = vi.fn();
		const noWorktree = { ...task, worktreePath: null };

		await moveTaskToStatus({ task: noWorktree, project, newStatus: "completed", dispatch, t, alwaysConfirm: true });

		expect(mockedConfirm).toHaveBeenCalledWith(
			noWorktree, project, "completed", t, undefined, expect.objectContaining({ alwaysConfirm: true }),
		);
	});

	it("skips the dialog for a worktree-less task without alwaysConfirm", async () => {
		const dispatch = vi.fn();

		await moveTaskToStatus({ task: { ...task, worktreePath: null }, project, newStatus: "completed", dispatch, t });

		expect(mockedConfirm).not.toHaveBeenCalled();
	});

	it("tells the backend NOT to suppress the push when the UI did not play (sound off)", async () => {
		mockedSound.mockReturnValue(false);
		const dispatch = vi.fn();
		await moveTaskToStatus({ task, project, newStatus: "completed", dispatch, t });
		expect(mockedMoveTask).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", newStatus: "completed", clientPlayedSound: false });
	});

	it("aborts without any change when the confirmation is declined", async () => {
		mockedConfirm.mockResolvedValue(false);
		const dispatch = vi.fn();
		const ok = await moveTaskToStatus({ task, project, newStatus: "completed", dispatch, t });

		expect(ok).toBe(false);
		expect(dispatch).not.toHaveBeenCalled();
		expect(mockedSound).not.toHaveBeenCalled();
		expect(mockedMoveTask).not.toHaveBeenCalled();
	});

	it.each(["review-by-user", "user-questions"] as const)(
		"keeps a move the user made into %s silent, here and in the backend push",
		async (newStatus) => {
			const dispatch = vi.fn();
			await moveTaskToStatus({ task, project, newStatus, dispatch, t });
			expect(mockedSound).not.toHaveBeenCalled();
			expect(mockedMoveTask).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", newStatus, clientPlayedSound: true });
		},
	);

	it("leaves other non-terminal moves to the backend", async () => {
		const dispatch = vi.fn();
		await moveTaskToStatus({ task: { ...task, status: "review-by-user" }, project, newStatus: "in-progress", dispatch, t });
		expect(mockedSound).not.toHaveBeenCalled();
		expect(mockedMoveTask).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", newStatus: "in-progress", clientPlayedSound: false });
	});

	it("retries with force when the normal move fails", async () => {
		mockedMoveTask
			.mockRejectedValueOnce(new Error("boom"))
			.mockResolvedValueOnce({ ...task, status: "completed" } as Task);
		const dispatch = vi.fn();
		await moveTaskToStatus({ task, project, newStatus: "completed", dispatch, t });

		expect(mockedMoveTask).toHaveBeenNthCalledWith(1, { taskId: "t1", projectId: "p1", newStatus: "completed", clientPlayedSound: true });
		expect(mockedMoveTask).toHaveBeenNthCalledWith(2, { taskId: "t1", projectId: "p1", newStatus: "completed", force: true, clientPlayedSound: true });
		expect(mockedToastError).not.toHaveBeenCalled();
	});

	it("reverts and toasts when both attempts fail (revertOnFailure default)", async () => {
		mockedMoveTask.mockRejectedValue(new Error("boom"));
		const dispatch = vi.fn();
		await moveTaskToStatus({ task, project, newStatus: "completed", dispatch, t });

		// last updateTask reverts to the original status.
		const statuses = dispatchedStatuses(dispatch);
		expect(statuses[statuses.length - 1]).toBe("in-progress");
		expect(mockedToastError).toHaveBeenCalled();
	});

	it("runs onSuccess only after the server confirms the move", async () => {
		const dispatch = vi.fn();
		const onSuccess = vi.fn();
		await moveTaskToStatus({ task, project, newStatus: "review-by-user", dispatch, t, onSuccess });
		expect(onSuccess).toHaveBeenCalledTimes(1);
	});

	it("does not run onSuccess when both move attempts fail", async () => {
		mockedMoveTask.mockRejectedValue(new Error("boom"));
		const dispatch = vi.fn();
		const onSuccess = vi.fn();
		await moveTaskToStatus({ task, project, newStatus: "review-by-user", dispatch, t, onSuccess });
		expect(onSuccess).not.toHaveBeenCalled();
	});

	it("keeps the optimistic state on failure when revertOnFailure is false", async () => {
		mockedMoveTask.mockRejectedValue(new Error("boom"));
		const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
		const dispatch = vi.fn();
		await moveTaskToStatus({ task, project, newStatus: "completed", dispatch, t, revertOnFailure: false });

		// No revert back to the original status.
		expect(dispatchedStatuses(dispatch)).toEqual(["completed"]);
		expect(mockedToastError).not.toHaveBeenCalled();
		expect(consoleErr).toHaveBeenCalled();
		consoleErr.mockRestore();
	});
});

