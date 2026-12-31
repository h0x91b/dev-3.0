import { api } from "../rpc";
import { confirm } from "../confirm";
import { taskDialogInfo } from "./taskDialogInfo";
import type { Task, Project, TaskStatus, BranchStatus, UnsavedWork } from "../../shared/types";
import { inUsersFolder, isAttachedRepoInTaskFolder, isOpsWorktreeTask } from "../../shared/types";
import { hasUserTerminal } from "../../shared/dev3-agent";
import type { TFunction } from "../i18n";

/**
 * Bullet list of everything that would be lost by deleting this worktree.
 * `mergedByContent`/`behind` only exist on the heavy {@link BranchStatus}; with
 * the local-only {@link UnsavedWork} the "pushed but unmerged" line is skipped,
 * because that work is already safe on the remote.
 */
export function unsavedWorkWarnings(status: BranchStatus | UnsavedWork, t: TFunction): string[] {
	const warnings: string[] = [];

	if (status.insertions > 0 || status.deletions > 0) {
		warnings.push(
			t("task.warnUncommitted", {
				insertions: String(status.insertions),
				deletions: String(status.deletions),
			}),
		);
	}

	// Unpushed commits (never pushed or local-only). Another ref reaching HEAD
	// means deleting this branch destroys nothing, so the work is still only
	// local — worth saying — but it is not about to be lost.
	const kept = status.preservedOutsideBranch;
	if (status.unpushed === -1) {
		if (status.ahead > 0) {
			warnings.push(t.plural(kept ? "task.warnUnpushedButKept" : "task.warnNeverPushed", status.ahead));
		} else if (status.baseUnreachable) {
			// `ahead` is 0 because it could not be measured, not because the branch
			// is empty. Dropping the loss warning here would let a branch that is on
			// no remote be deleted in silence, which is the one outcome the dialog
			// exists to prevent — so it fires without a count.
			warnings.push(t(kept ? "task.warnUnpushedButKeptUnknownCount" : "task.warnNeverPushedUnknownCount"));
		}
	} else if (status.unpushed > 0) {
		warnings.push(t.plural(kept ? "task.warnUnpushedButKept" : "task.warnUnpushed", status.unpushed));
	}

	// Not in git, but gone all the same: ending the task stops it.
	if ("terminalCommands" in status) {
		if (status.terminalCommands === null) warnings.push(t("userTerminal.warnUnknown"));
		else if (status.terminalCommands?.length) warnings.push(t("userTerminal.warnBusy", { commands: status.terminalCommands.join(", ") }));
	}

	return warnings;
}

/**
 * The same list as one ready-to-render bullet block, or `null` when there is
 * nothing to lose. For the dialogs that stream the local git check in while
 * already on screen (the one-click complete, and the agent cancellation prompt,
 * which has no `task`/`project` object at all — only the pushed subject).
 */
export function unsavedWorkWarning(status: BranchStatus | UnsavedWork, t: TFunction): string | null {
	const warnings = unsavedWorkWarnings(status, t);
	return warnings.length > 0 ? warnings.map((w) => `• ${w}`).join("\n") : null;
}

function gitWarnings(status: BranchStatus | UnsavedWork, task: Task, project: Project, t: TFunction): string[] {
	const warnings = unsavedWorkWarnings(status, t);

	// Pushed but unmerged (skip if content is already in base branch, e.g. squash/rebase merge)
	if ("mergedByContent" in status && status.unpushed >= 0 && status.ahead > 0 && !status.mergedByContent) {
		warnings.push(
			t.plural("task.warnUnmerged", status.ahead, { branch: task.baseBranch || project.defaultBaseBranch || "main" }),
		);
	}

	return warnings;
}

/**
 * Whether completing this task can lose nothing in git. PR-review tasks check
 * out someone else's branch, so its state is not the user's work; an Operations
 * task has nothing to lose unless it works in its own worktree or made a git
 * worktree inside its folder, which closing removes.
 */
function completionSkipsGitCheck(task: Task, project: Project): boolean {
	return !task.worktreePath || inUsersFolder(project, task) || (Boolean(task.existingBranch) && !isOpsWorktreeTask(task))
		|| (project.kind === "virtual" && !isOpsWorktreeTask(task) && !isAttachedRepoInTaskFolder(task));
}

/** What completing this task has to check first; `terminal` when git is not at stake but the user's shell beside dev3 Agent is. */
export function completionCheck(task: Task, project: Project): "none" | "terminal" | "full" {
	if (!completionSkipsGitCheck(task, project)) return "full";
	return hasUserTerminal(task) ? "terminal" : "none";
}

/**
 * Checks git state before allowing a task to move to completed/cancelled.
 * Returns true if the move should proceed, false if the user cancelled.
 *
 * `alwaysConfirm` makes the dialog unconditional — for one-click affordances
 * (the card's quick-complete ✓) where a mis-click would otherwise complete a
 * clean task with no dialog at all. That path renders the dialog IMMEDIATELY and
 * streams the check into it, and asks the local-only `getUnsavedWork` rather
 * than `getBranchStatus` (three `git fetch` calls + `gh pr list` + a shared
 * semaphore ⇒ seconds). The confirm button stays gated until the check settles,
 * which is imperceptible for local git, so the warnings cannot be clicked past.
 */
export async function confirmTaskCompletion(
	task: Task,
	project: Project,
	newStatus: TaskStatus,
	t: TFunction,
	onOpenTask?: () => void,
	options?: { alwaysConfirm?: boolean; anchor?: HTMLElement | null; onAttachedRepoChecked?: (attachedRepo: string | null) => void },
): Promise<boolean> {
	if (newStatus !== "completed" && newStatus !== "cancelled") return true;
	const alwaysConfirm = options?.alwaysConfirm ?? false;
	const inOwnFolder = isAttachedRepoInTaskFolder(task);
	const check = completionCheck(task, project);
	if (check === "none" && !alwaysConfirm) return true;
	const terminalOnly = check === "terminal" ? { terminalOnly: true } : {};

	const tail = inOwnFolder
		? t("task.attachedWorktreeNote")
		: task.worktreePath && inUsersFolder(project, task)
		? t("task.keepFolderFooter")
		: task.worktreePath
		? t("task.warnCompletionFooter")
		: t(newStatus === "completed" ? "task.confirmCompleteFooter" : "task.confirmCancelFooter");
	const info = taskDialogInfo(task, project, onOpenTask);

	// One-click path: a popover beside the clicked control, else the modal.
	const anchor = options?.anchor?.isConnected ? options.anchor : null;
	if (alwaysConfirm) {
		const unsaved = check === "none"
			? null
			: api.request.getUnsavedWork({ taskId: task.id, projectId: project.id, expectedAttachedRepo: task.attachedRepo ?? null, ...terminalOnly }).then((status) => {
				options?.onAttachedRepoChecked?.(task.attachedRepo ?? null);
				return status;
			});
		return confirm({
			title: t(newStatus === "completed" ? "task.confirmCompleteTitle" : "task.confirmCancelTitle"),
			confirmLabel: t(newStatus === "completed" ? "task.confirmCompleteLabel" : "task.confirmCancelLabel"),
			info,
			anchor,
			message: tail,
			deferred: unsaved
				? {
					pending: t("task.checkingBranchState"),
					unknown: t("task.branchStateUnknown"),
					gateConfirm: true,
					promise: unsaved.then((status) => unsavedWorkWarning(status, t)),
				}
				: undefined,
		});
	}

	// Menu path: unchanged — full remote-aware status, and only ever prompts when
	// there is something to warn about.
	let status;
	try {
		// A clone in the folder is not removed: the local check answers "nothing", where branch status would warn.
		status = inOwnFolder || check === "terminal"
			? await api.request.getUnsavedWork({ taskId: task.id, projectId: project.id, expectedAttachedRepo: task.attachedRepo ?? null, ...terminalOnly })
			: await api.request.getBranchStatus({ taskId: task.id, projectId: project.id });
		if (inOwnFolder) options?.onAttachedRepoChecked?.(task.attachedRepo ?? null);
	} catch {
		// Can't check — don't block the move, unless completing deletes an owned worktree.
		if (!isOpsWorktreeTask(task) && !inOwnFolder) return true;
		return confirmWarnings([t("task.branchStateUnknown")]);
	}
	if (!status) return true;
	// Branch status knows git only: the terminal is asked apart.
	if (!("terminalCommands" in status) && check === "full" && hasUserTerminal(task)) {
		const terminalCommands = await api.request.getUnsavedWork({ taskId: task.id, projectId: project.id, terminalOnly: true }).then((work) => work.terminalCommands, () => null);
		status = { ...status, terminalCommands };
	}

	const warnings = gitWarnings(status, task, project, t);
	if (warnings.length === 0) return true;

	return confirmWarnings(warnings);

	function confirmWarnings(lines: string[]): Promise<boolean> {
		return confirm({
			title: t("task.warnCompletionTitle"),
			confirmLabel: t(newStatus === "completed" ? "task.confirmCompleteLabel" : "task.confirmCancelLabel"),
			info,
			message: `${lines.map((w) => `• ${w}`).join("\n")}\n\n${tail}`,
		});
	}
}
