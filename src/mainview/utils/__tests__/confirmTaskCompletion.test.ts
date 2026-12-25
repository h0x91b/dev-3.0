import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task, Project } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: { request: { getBranchStatus: vi.fn(), getUnsavedWork: vi.fn() } },
}));
vi.mock("../../confirm", () => ({
	confirm: vi.fn().mockResolvedValue(true),
}));

import { confirmTaskCompletion } from "../confirmTaskCompletion";
import { api } from "../../rpc";
import { confirm } from "../../confirm";

const mockedBranchStatus = vi.mocked(api.request.getBranchStatus);
const mockedUnsavedWork = vi.mocked(api.request.getUnsavedWork);
const mockedConfirm = vi.mocked(confirm);

const t = Object.assign((key: string) => key, { plural: (key: string) => key }) as never;

const baseTask = {
	id: "t1",
	seq: 1,
	projectId: "p1",
	status: "in-progress",
	worktreePath: "/wt",
	title: "Auto generated title",
	overview: "Agent overview line",
} as Task;
const project = { id: "p1", name: "P", path: "/p" } as Project;

const dirtyStatus = {
	insertions: 0,
	deletions: 408381,
	unpushed: 0,
	ahead: 0,
	mergedByContent: false,
} as Awaited<ReturnType<typeof api.request.getBranchStatus>>;

describe("confirmTaskCompletion", () => {
	beforeEach(() => {
		mockedBranchStatus.mockResolvedValue(dirtyStatus);
		mockedUnsavedWork.mockResolvedValue(dirtyStatus);
		mockedConfirm.mockResolvedValue(true);
	});
	afterEach(() => vi.clearAllMocks());

	it("passes the task title + overview as the info card so the user knows which task is deleted", async () => {
		await confirmTaskCompletion(baseTask, project, "completed", t);

		expect(mockedConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				info: expect.objectContaining({ title: "Auto generated title", body: "Agent overview line" }),
			}),
		);
	});

	it("includes the project/seq/priority context in the info card", async () => {
		await confirmTaskCompletion(baseTask, project, "completed", t);

		expect(mockedConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				info: expect.objectContaining({ seqLabel: "1", projectName: "P", priority: "P3", labels: [] }),
			}),
		);
	});

	it("makes the task title openable from the confirmation dialog", async () => {
		const onOpenTask = vi.fn();
		await confirmTaskCompletion(baseTask, project, "completed", t, onOpenTask);

		expect(mockedConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				info: expect.objectContaining({ onClick: onOpenTask }),
			}),
		);
	});

	it("prefers the user-edited title/overview overrides in the info card", async () => {
		const task = {
			...baseTask,
			customTitle: "Custom title",
			userOverview: "User overview",
		} as Task;
		await confirmTaskCompletion(task, project, "cancelled", t);

		expect(mockedConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				info: expect.objectContaining({ title: "Custom title", body: "User overview" }),
			}),
		);
	});

	it("omits the info body when the task has no overview", async () => {
		const task = { ...baseTask, overview: null } as Task;
		await confirmTaskCompletion(task, project, "completed", t);

		expect(mockedConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				info: expect.objectContaining({ title: "Auto generated title", body: undefined }),
			}),
		);
	});

	it("skips the check entirely for PR-review tasks (existing branch is not the user's work)", async () => {
		const task = { ...baseTask, existingBranch: "feature/someone-else" } as Task;

		const ok = await confirmTaskCompletion(task, project, "completed", t);

		expect(ok).toBe(true);
		expect(mockedBranchStatus).not.toHaveBeenCalled();
		expect(mockedConfirm).not.toHaveBeenCalled();
	});

	it("does not prompt (and renders no card) when there are no warnings", async () => {
		mockedBranchStatus.mockResolvedValue({
			insertions: 0,
			deletions: 0,
			unpushed: 0,
			ahead: 0,
			mergedByContent: false,
		} as Awaited<ReturnType<typeof api.request.getBranchStatus>>);

		const ok = await confirmTaskCompletion(baseTask, project, "completed", t);

		expect(ok).toBe(true);
		expect(mockedConfirm).not.toHaveBeenCalled();
	});

	// Issue #1545: `git push origin HEAD:other-name` leaves no origin/<branch>, so
	// the backend used to answer -1 here and the dialog claimed preserved commits
	// would be lost. `unpushed: 0` with commits ahead is what that push now looks
	// like — unmerged, yes; at risk, no.
	it("never says work will be lost when every commit is on a remote", async () => {
		mockedBranchStatus.mockResolvedValue({
			insertions: 0,
			deletions: 0,
			unpushed: 0,
			ahead: 3,
			mergedByContent: false,
		} as Awaited<ReturnType<typeof api.request.getBranchStatus>>);

		await confirmTaskCompletion(baseTask, project, "completed", t);

		const message = mockedConfirm.mock.calls[0]![0].message!;
		expect(message).toContain("task.warnUnmerged");
		expect(message).not.toContain("task.warnNeverPushed");
		expect(message).not.toContain("task.warnUnpushed");
	});

	it("still says work will be lost when nothing is preserved", async () => {
		mockedBranchStatus.mockResolvedValue({
			insertions: 0,
			deletions: 0,
			unpushed: -1,
			ahead: 3,
			mergedByContent: false,
		} as Awaited<ReturnType<typeof api.request.getBranchStatus>>);

		await confirmTaskCompletion(baseTask, project, "completed", t);

		expect(mockedConfirm.mock.calls[0]![0].message!).toContain("task.warnNeverPushed");
	});

	/**
	 * Issue #1684: commits already reachable from another ref survive the branch
	 * deletion, so the dialog must stop claiming they will be lost — while still
	 * saying they are unpushed, because a local-only copy is not durable.
	 */
	describe("commits kept by another ref (issue #1684)", () => {
		async function messageFor(overrides: Record<string, unknown>): Promise<string> {
			mockedBranchStatus.mockResolvedValue({
				insertions: 0,
				deletions: 0,
				mergedByContent: true,
				...overrides,
			} as Awaited<ReturnType<typeof api.request.getBranchStatus>>);
			await confirmTaskCompletion(baseTask, project, "completed", t);
			return mockedConfirm.mock.calls[0]![0].message!;
		}

		it("never pushed but kept elsewhere: no loss claim", async () => {
			const message = await messageFor({ unpushed: -1, ahead: 3, preservedOutsideBranch: true });

			expect(message).toContain("task.warnUnpushedButKept");
			expect(message).not.toContain("task.warnNeverPushed");
		});

		it("partially unpushed but kept elsewhere: no loss claim", async () => {
			const message = await messageFor({ unpushed: 2, ahead: 2, preservedOutsideBranch: true });

			expect(message).toContain("task.warnUnpushedButKept");
			expect(message).not.toContain("task.warnUnpushed_");
		});

		it("uncountable commits but kept elsewhere: no loss claim", async () => {
			const message = await messageFor({
				unpushed: -1, ahead: 0, baseUnreachable: true, preservedOutsideBranch: true,
			});

			expect(message).toContain("task.warnUnpushedButKeptUnknownCount");
			expect(message).not.toContain("task.warnNeverPushedUnknownCount");
		});

		it("preservation unproven: the loss warning stays loud", async () => {
			// A failed or timed-out sweep reports false, and false must never be
			// read as proof that deleting the branch is safe.
			const message = await messageFor({ unpushed: -1, ahead: 3, preservedOutsideBranch: false });

			expect(message).toContain("task.warnNeverPushed");
			expect(message).not.toContain("task.warnUnpushedButKept");
		});
	});

	describe("alwaysConfirm (one-click quick-complete)", () => {
		const cleanStatus = {
			insertions: 0,
			deletions: 0,
			unpushed: 0,
			preservedOutsideBranch: false,
			ahead: 0,
			baseUnreachable: false,
			mergedByContent: false,
		} as Awaited<ReturnType<typeof api.request.getUnsavedWork>>;

		it("prompts on a clean branch, where the plain call stays silent", async () => {
			mockedUnsavedWork.mockResolvedValue(cleanStatus);

			await confirmTaskCompletion(baseTask, project, "completed", t, undefined, { alwaysConfirm: true });

			expect(mockedConfirm).toHaveBeenCalledWith(
				expect.objectContaining({ title: "task.confirmCompleteTitle", message: "task.warnCompletionFooter" }),
			);
		});

		it("opens the dialog without waiting on the branch check", async () => {
			let releaseUnsavedWork: (status: typeof cleanStatus) => void = () => {};
			mockedUnsavedWork.mockReturnValue(
				new Promise((resolve) => { releaseUnsavedWork = resolve; }) as ReturnType<typeof api.request.getUnsavedWork>,
			);

			void confirmTaskCompletion(baseTask, project, "completed", t, undefined, { alwaysConfirm: true });
			await Promise.resolve();

			// Dialog is already up while the check is still in flight.
			expect(mockedConfirm).toHaveBeenCalledTimes(1);
			const options = mockedConfirm.mock.calls[0]![0];
			expect(options.deferred).toEqual(
				expect.objectContaining({ pending: "task.checkingBranchState", gateConfirm: true }),
			);

			releaseUnsavedWork(dirtyStatus);
			await expect(options.deferred!.promise).resolves.toContain("task.warnUncommitted");
		});

		it("never calls the fetch-heavy getBranchStatus — that is what made it take seconds", async () => {
			mockedUnsavedWork.mockResolvedValue(cleanStatus);

			await confirmTaskCompletion(baseTask, project, "completed", t, undefined, { alwaysConfirm: true });

			expect(mockedUnsavedWork).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", expectedAttachedRepo: null });
			expect(mockedBranchStatus).not.toHaveBeenCalled();
		});

		it("omits the pushed-but-unmerged line — that work is safe on the remote", async () => {
			mockedUnsavedWork.mockResolvedValue({
				insertions: 0,
				deletions: 0,
				unpushed: 0,
				ahead: 3,
			} as Awaited<ReturnType<typeof api.request.getUnsavedWork>>);

			await confirmTaskCompletion(baseTask, project, "completed", t, undefined, { alwaysConfirm: true });

			const options = mockedConfirm.mock.calls[0]![0];
			await expect(options.deferred!.promise).resolves.toBeNull();
		});

		it("resolves the deferred block to null on a clean branch so no warning renders", async () => {
			mockedUnsavedWork.mockResolvedValue(cleanStatus);

			await confirmTaskCompletion(baseTask, project, "completed", t, undefined, { alwaysConfirm: true });

			const options = mockedConfirm.mock.calls[0]![0];
			await expect(options.deferred!.promise).resolves.toBeNull();
		});

		it("prompts for a task with no worktree at all", async () => {
			const task = { ...baseTask, worktreePath: null } as Task;

			await confirmTaskCompletion(task, project, "completed", t, undefined, { alwaysConfirm: true });

			expect(mockedUnsavedWork).not.toHaveBeenCalled();
			expect(mockedConfirm).toHaveBeenCalledWith(
				expect.objectContaining({ title: "task.confirmCompleteTitle", message: "task.confirmCompleteFooter" }),
			);
		});

		it("folds git warnings into the same single dialog instead of asking twice", async () => {
			await confirmTaskCompletion(baseTask, project, "completed", t, undefined, { alwaysConfirm: true });

			expect(mockedConfirm).toHaveBeenCalledTimes(1);
			const options = mockedConfirm.mock.calls[0]![0];
			await expect(options.deferred!.promise).resolves.toContain("task.warnUncommitted");
		});

		it("aborts the move when the user declines", async () => {
			mockedUnsavedWork.mockResolvedValue(cleanStatus);
			mockedConfirm.mockResolvedValue(false);

			const ok = await confirmTaskCompletion(baseTask, project, "completed", t, undefined, { alwaysConfirm: true });

			expect(ok).toBe(false);
		});
	});
	describe("Operations (virtual) tasks", () => {
		const ops = { id: "p1", name: "Ops", path: "/ops", kind: "virtual" } as Project;

		it("does not look at git for a plain Operations task", async () => {
			const ok = await confirmTaskCompletion(baseTask, ops, "completed", t);

			expect(ok).toBe(true);
			expect(mockedBranchStatus).not.toHaveBeenCalled();
			expect(mockedConfirm).not.toHaveBeenCalled();
		});

		it("does not stream a git check into the quick-complete dialog of a plain Operations task", async () => {
			await confirmTaskCompletion(baseTask, ops, "completed", t, undefined, { alwaysConfirm: true });

			expect(mockedUnsavedWork).not.toHaveBeenCalled();
			expect(mockedConfirm.mock.calls[0]![0].deferred).toBeUndefined();
		});

		it("warns about unsaved work of a worktree-mode task like a git task", async () => {
			const wtTask = { ...baseTask, attachedRepo: "/repo", opsWorktree: true } as Task;
			await confirmTaskCompletion(wtTask, ops, "completed", t);

			expect(mockedBranchStatus).toHaveBeenCalled();
			expect(mockedConfirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("task.warnUncommitted") }));
		});

		it("checks a repo in the task's own folder through the local unsaved-work read, which answers nothing for a clone", async () => {
			const inFolder = { ...baseTask, attachedRepo: "/wt/wt2" } as Task;
			await confirmTaskCompletion(inFolder, ops, "completed", t);

			expect(mockedUnsavedWork).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", expectedAttachedRepo: "/wt/wt2" });
			expect(mockedBranchStatus).not.toHaveBeenCalled();
			expect(mockedConfirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("task.attachedWorktreeNote") }));
		});

		it("shows the dialog as unknown, never lets the move through, when the local read of a repo in the folder fails", async () => {
			mockedUnsavedWork.mockRejectedValueOnce(new Error("boom"));
			const inFolder = { ...baseTask, attachedRepo: "/wt/wt2" } as Task;

			await confirmTaskCompletion(inFolder, ops, "completed", t);

			expect(mockedConfirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("task.branchStateUnknown") }));
		});

		it("streams the check into the quick-complete dialog for a repo in the task's own folder", async () => {
			const inFolder = { ...baseTask, attachedRepo: "/wt/wt2" } as Task;
			await confirmTaskCompletion(inFolder, ops, "cancelled", t, undefined, { alwaysConfirm: true });

			expect(mockedUnsavedWork).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", expectedAttachedRepo: "/wt/wt2" });
			expect(mockedConfirm.mock.calls[0]![0].deferred).toBeDefined();
			expect(mockedConfirm.mock.calls[0]![0].message).toBe("task.attachedWorktreeNote");
		});

		it("reports the repo as checked only once its local unsaved-work read succeeded, on both paths", async () => {
			const inFolder = { ...baseTask, attachedRepo: "/wt/wt2" } as Task;
			const clean = { insertions: 0, deletions: 0, unpushed: 0, preservedOutsideBranch: false, ahead: 0, baseUnreachable: false };
			// The dialog settles its deferred check before the user can confirm.
			mockedConfirm.mockImplementation(async (options) => { await options.deferred?.promise.catch(() => {}); return true; });
			const checked = vi.fn();

			mockedUnsavedWork.mockResolvedValueOnce(clean);
			await confirmTaskCompletion(inFolder, ops, "completed", t, undefined, { onAttachedRepoChecked: checked });
			mockedUnsavedWork.mockResolvedValueOnce(clean);
			await confirmTaskCompletion(inFolder, ops, "completed", t, undefined, { alwaysConfirm: true, onAttachedRepoChecked: checked });
			expect(checked.mock.calls).toEqual([["/wt/wt2"], ["/wt/wt2"]]);

			checked.mockClear();
			mockedUnsavedWork.mockRejectedValueOnce(new Error("boom"));
			await confirmTaskCompletion(inFolder, ops, "completed", t, undefined, { onAttachedRepoChecked: checked });
			mockedUnsavedWork.mockRejectedValueOnce(new Error("boom"));
			await confirmTaskCompletion(inFolder, ops, "completed", t, undefined, { alwaysConfirm: true, onAttachedRepoChecked: checked });
			expect(checked).not.toHaveBeenCalled();
		});

		it("does not check a repo attached outside the task folder", async () => {
			const ok = await confirmTaskCompletion({ ...baseTask, attachedRepo: "/repo" } as Task, ops, "completed", t);
			expect(ok).toBe(true);
			expect(mockedBranchStatus).not.toHaveBeenCalled();
			expect(mockedUnsavedWork).not.toHaveBeenCalled();
		});

		it("asks before completing a worktree-mode task whose branch status cannot be read (drag path)", async () => {
			mockedBranchStatus.mockRejectedValueOnce(new Error("Attached repository not found"));
			const wtTask = { ...baseTask, attachedRepo: "/repo", opsWorktree: true } as Task;

			await confirmTaskCompletion(wtTask, ops, "completed", t);

			expect(mockedConfirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("task.branchStateUnknown") }));
		});

		it("still lets a git task through when its branch status cannot be read", async () => {
			mockedBranchStatus.mockRejectedValueOnce(new Error("boom"));

			expect(await confirmTaskCompletion(baseTask, project, "completed", t)).toBe(true);
			expect(mockedConfirm).not.toHaveBeenCalled();
		});

		it("keeps the unsaved-work check for a worktree-mode task even when existingBranch is set", async () => {
			const wtTask = { ...baseTask, attachedRepo: "/repo", opsWorktree: true, existingBranch: "master" } as Task;

			await confirmTaskCompletion(wtTask, ops, "completed", t);
			expect(mockedBranchStatus).toHaveBeenCalled();

			await confirmTaskCompletion(wtTask, ops, "completed", t, undefined, { alwaysConfirm: true });
			expect(mockedUnsavedWork).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", expectedAttachedRepo: "/repo" });
		});
	});

	describe("where the one-click ask appears", () => {
		it("opens beside the clicked control, with the full subject card", async () => {
			const button = document.createElement("button");
			document.body.appendChild(button);
			await confirmTaskCompletion(baseTask, project, "completed", t, undefined, { alwaysConfirm: true, anchor: button });
			const opts = mockedConfirm.mock.calls[0]![0];
			expect(opts.anchor).toBe(button);
			expect(opts.info?.body).toBe("Agent overview line");
			button.remove();
		});

		it("falls back to the modal when the clicked control is gone", async () => {
			const detached = document.createElement("button");
			await confirmTaskCompletion(baseTask, project, "completed", t, undefined, { alwaysConfirm: true, anchor: detached });
			expect(mockedConfirm.mock.calls[0]![0].anchor).toBeNull();
		});

		it("uses the modal when no control is given", async () => {
			await confirmTaskCompletion(baseTask, project, "cancelled", t, undefined, { alwaysConfirm: true });
			expect(mockedConfirm.mock.calls[0]![0].anchor).toBeNull();
		});
	});

	describe("with the user's own terminal beside dev3 Agent", () => {
		const dev3 = { ...baseTask, agentId: "builtin-dev3", userTerminal: { backend: "tmux", openedAt: "x" } } as Task;
		const clean = { insertions: 0, deletions: 0, unpushed: 0, ahead: 0, preservedOutsideBranch: false, baseUnreachable: false };

		it("asks although git is clean when a command still runs there, or it could not be told", async () => {
			mockedBranchStatus.mockResolvedValue({ ...clean, mergedByContent: false } as never);
			for (const [terminalCommands, warning] of [[["bun test"], "userTerminal.warnBusy"], [null, "userTerminal.warnUnknown"]] as const) {
				mockedConfirm.mockClear();
				mockedUnsavedWork.mockResolvedValue({ ...clean, terminalCommands: terminalCommands && [...terminalCommands] });
				await confirmTaskCompletion(dev3, project, "completed", t);
				expect(mockedConfirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining(warning) }));
			}
			expect(mockedUnsavedWork).toHaveBeenLastCalledWith({ taskId: "t1", projectId: "p1", terminalOnly: true });
		});

		it("says nothing about an idle shell, and checks only the terminal for a branch that is not the user's", async () => {
			mockedUnsavedWork.mockResolvedValue({ ...clean, terminalCommands: [] });
			expect(await confirmTaskCompletion({ ...dev3, existingBranch: "feat/x" } as Task, project, "completed", t)).toBe(true);
			expect(mockedBranchStatus).not.toHaveBeenCalled();
			expect(mockedUnsavedWork).toHaveBeenCalledWith(expect.objectContaining({ terminalOnly: true }));
			expect(mockedConfirm).not.toHaveBeenCalled();
		});
	});
});
