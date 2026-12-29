import { spawnSync } from "node:child_process";
import { withAbsolutePaths } from "../path-refs";
import type { Task } from "../../shared/types";
import { STATUS_LABELS, getTaskTitle, hasGitWorkflow, taskCompletesManually, taskProtocolMode } from "../../shared/types";
import { ARTIFACTS_OFF_HINT, projectArtifactsOff } from "../artifacts-off";
import { detectContext, detectContextDiagnostics, readProjectDirect, readTaskDirect, type ProjectDirect } from "../context";
import { sendRequest } from "../socket-client";
import { leftOutFoldersHere } from "../left-out-folders";
import { spaceFields } from "../spaces";
import { printDetail, exitError } from "../output";
import { BUILD_TIME, BUILD_COMMIT, BUILD_VERSION } from "../../shared/build-info.generated";
import { MANUAL_COMPLETION_HINT, SELF_COMPLETION_HINT, describeTaskEpic, describeTaskOrigin, type ShownTask } from "../task-json";

/**
 * Print the project's custom columns and their move IDs. Shared by the online
 * and offline branches so agents can discover custom-column IDs (to pass to
 * `dev3 task move --status <id>`) regardless of whether the app is running.
 */
function printCustomColumns(project: ProjectDirect | null): void {
	const customColumns = project?.customColumns ?? [];
	if (customColumns.length === 0) return;
	process.stdout.write("\nCustom columns (use with `dev3 task move --status <id>`):\n");
	for (const col of customColumns) {
		const instruction = col.llmInstruction ? `  → "${col.llmInstruction}"` : "";
		process.stdout.write(`  ${col.id.slice(0, 8)}   ${col.name}${instruction}\n`);
	}
}

/**
 * Read the branch actually checked out in the worktree. Offline mode has no app
 * to reconcile a `git branch -m`, so the stored name would be stale forever.
 */
function liveBranchName(worktreePath: string): string | null {
	try {
		const res = spawnSync("git", ["-C", worktreePath, "rev-parse", "--abbrev-ref", "HEAD"], {
			encoding: "utf-8",
			timeout: 5000,
		});
		if (res.status !== 0) return null;
		const branch = (res.stdout || "").trim();
		return branch && branch !== "HEAD" ? branch : null;
	} catch {
		return null;
	}
}

/**
 * Show current project/task context detected from worktree.
 * Works without the app running (reads data files directly).
 * If the app is running, fetches live data via socket.
 */
export async function handleCurrent(socketPath: string | null, opts: { brief?: boolean } = {}): Promise<void> {
	const context = detectContext();
	if (!context) {
		const diag = detectContextDiagnostics();
		exitError(
			"not inside a dev3 worktree",
			`Run this command from inside a dev3-managed worktree directory.\n\nDiagnostics:\n${diag}`,
		);
	}

	// Try live data first (via socket), fall back to direct file read
	if (socketPath) {
		try {
			const resp = await sendRequest(socketPath, "task.show", {
				taskId: context.taskId,
				projectId: context.projectId,
			});

			if (resp.ok) {
				const task = resp.data as ShownTask;
				const project = readProjectDirect(context.projectId);
				const displayTitle = getTaskTitle(task);
				const titleMarker = task.titleEditedByUser ? " (user-edited — do NOT rename)" : "";

				const statusDisplay = task.customColumnId
					? `${STATUS_LABELS[task.status] || task.status} (in custom column)`
					: (STATUS_LABELS[task.status] || task.status);

				const fields: Array<[string, string]> = [
					["Project:", project?.name || context.projectId.slice(0, 8)],
					["Project ID:", context.projectId],
					["Task ID:", task.id],
					["Seq:", String(task.seq)],
					["Title:", `${displayTitle}${titleMarker}`],
					["Status:", statusDisplay],
				];
				if (task.customColumnId) fields.push(["Custom Column:", task.customColumnId.slice(0, 8)]);
				// Self-completion outranks manual completion, matching taskCompletionOwner().
				if (task.selfCompletion === true) fields.push(["Self-completion:", SELF_COMPLETION_HINT]);
				else if (taskCompletesManually(task)) fields.push(["Manual completion:", MANUAL_COMPLETION_HINT]);
				fields.push(...workspaceFields(project, task, task.worktreePath, task.branchName));
				fields.push(...await leftOutFields(task.worktreePath));
				fields.push(...artifactFields(context.projectId));
				const createdBy = describeTaskOrigin(task);
				if (createdBy) fields.push(["Created by:", createdBy]);
				const epic = describeTaskEpic(task);
				if (epic) fields.push(["Epic:", epic]);
				fields.push(...spaceFields(context.projectId));

				printDetail(fields);

				const aiOverview = task.overview?.trim() || "";
				const userOverview = task.userOverview?.trim() || "";
				const effectiveOverview = userOverview || aiOverview;
				if (effectiveOverview) {
					const header = userOverview
						? "\nOverview (user-edited — AI version hidden):\n"
						: "\nOverview:\n";
					process.stdout.write(header);
					for (const line of effectiveOverview.split("\n")) {
						process.stdout.write(`  ${line}\n`);
					}
				}

				if (task.description && task.description !== displayTitle) {
					if (opts.brief) {
						process.stdout.write("\nDescription: hidden (--brief) — see your initial task prompt, or re-run without --brief.\n");
					} else {
						process.stdout.write("\nDescription:\n");
						for (const line of withAbsolutePaths(task.description).split("\n")) {
							process.stdout.write(`  ${line}\n`);
						}
					}
				}

				// Show custom columns for this project (works because readProjectDirect
				// now returns the full stored Project, not just id/name/path).
				printCustomColumns(project);

				process.stdout.write(`\nCLI build: v${BUILD_VERSION} (${BUILD_COMMIT}) ${BUILD_TIME}\n`);

				return;
			}
		} catch {
			// Socket failed, fall back to direct read
		}
	}

	// Offline mode: read directly from data files
	const project = readProjectDirect(context.projectId);
	const task = readTaskDirect(context.projectId, context.taskId);

	const fields: Array<[string, string]> = [
		["Project:", project?.name || context.projectId.slice(0, 8)],
		["Project ID:", context.projectId],
		["Task ID:", context.taskId],
	];

	if (task) {
		const displayTask = task as Pick<Task, "title" | "customTitle" | "titleEditedByUser">;
		const displayTitle = getTaskTitle(displayTask as Task);
		const titleMarker = displayTask.customTitle?.trim() ? " (user-edited — do NOT rename)" : "";

		if (task.seq !== undefined) fields.push(["Seq:", String(task.seq)]);
		if (displayTitle) fields.push(["Title:", `${displayTitle}${titleMarker}`]);
		if (task.status) fields.push(["Status:", STATUS_LABELS[task.status as keyof typeof STATUS_LABELS] || (task.status as string)]);
		const worktreePath = task.worktreePath as string | undefined;
		const gitless = sharesProjectFolder(project, task as Pick<Task, "ownWorktree">);
		const offlineBranch = gitless
			? null
			: (worktreePath ? liveBranchName(worktreePath) : null) ?? (task.branchName as string | undefined);
		fields.push(...workspaceFields(project, task as Pick<Task, "ownWorktree">, worktreePath, offlineBranch));
		fields.push(...await leftOutFields(worktreePath));
		fields.push(...artifactFields(context.projectId));
		fields.push(...spaceFields(context.projectId));

		fields.push(["", ""]);
		fields.push(["(offline)", "App not running — showing cached data"]);

		printDetail(fields);

		const aiOverviewRaw = (task as Partial<Task>).overview;
		const userOverviewRaw = (task as Partial<Task>).userOverview;
		const aiOverview = typeof aiOverviewRaw === "string" ? aiOverviewRaw.trim() : "";
		const userOverview = typeof userOverviewRaw === "string" ? userOverviewRaw.trim() : "";
		const effectiveOverview = userOverview || aiOverview;
		if (effectiveOverview) {
			const header = userOverview
				? "\nOverview (user-edited — AI version hidden):\n"
				: "\nOverview:\n";
			process.stdout.write(header);
			for (const line of effectiveOverview.split("\n")) {
				process.stdout.write(`  ${line}\n`);
			}
		}

		const desc = task.description as string | undefined;
		if (desc && desc !== displayTitle) {
			if (opts.brief) {
				process.stdout.write("\nDescription: hidden (--brief) — see your initial task prompt, or re-run without --brief.\n");
			} else {
				process.stdout.write("\nDescription:\n");
				for (const line of withAbsolutePaths(desc).split("\n")) {
					process.stdout.write(`  ${line}\n`);
				}
			}
		}
	} else {
		fields.push(["", ""]);
		fields.push(["(offline)", "App not running — showing cached data"]);

		printDetail(fields);
	}

	// Custom columns surface offline too (gap the online branch used to have).
	printCustomColumns(project);

	process.stdout.write(`\nCLI build: v${BUILD_VERSION} (${BUILD_COMMIT}) ${BUILD_TIME}\n`);
}

/** Said only when the worktree lacks folders its commit has. */
async function leftOutFields(worktreePath: string | null | undefined): Promise<Array<[string, string]>> {
	const notice = worktreePath ? await leftOutFoldersHere(worktreePath) : null;
	return notice ? [["Left out:", notice]] : [];
}

/** Said only when dev3 artifacts are off: an ordinary project prints nothing new. */
function artifactFields(projectId: string): Array<[string, string]> {
	return projectArtifactsOff(projectId) ? [["dev3 artifacts:", ARTIFACTS_OFF_HINT]] : [];
}

/** A task running in the project folder of a gitless git project. Operations boards say so on their own. */
function sharesProjectFolder(project: ProjectDirect | null, task: Pick<Task, "ownWorktree">): boolean {
	return !!project && taskProtocolMode(project, task) === "shared-folder";
}

/**
 * Where the task works. A gitless task runs in the user's own project folder, so
 * its agent is told there is no branch to rename, no PR to open, no worktree that
 * completion would destroy, and that other tasks' uncommitted edits share the tree.
 */
function workspaceFields(
	project: ProjectDirect | null,
	task: Pick<Task, "ownWorktree">,
	worktreePath: string | null | undefined,
	branchName: string | null | undefined,
): Array<[string, string]> {
	if (sharesProjectFolder(project, task)) {
		const fields: Array<[string, string]> = [["Git workflow:", "off - no task worktree or branch; PRs only when asked; completion keeps every file"]];
		if (worktreePath) fields.push(["Folder:", worktreePath]);
		fields.push(["Shared folder:", "other tasks edit here too - stage by explicit path; never git stash, git add -A, git checkout --, git reset or git clean; never switch, rebase, pull or amend the shared branch"]);
		fields.push(["Protocol:", "shared-folder"]);
		return fields;
	}
	const fields: Array<[string, string]> = [];
	if (branchName) fields.push(["Branch:", branchName]);
	if (worktreePath) fields.push(["Worktree:", worktreePath]);
	if (project && project.kind !== "virtual" && !hasGitWorkflow(project)) {
		fields.push(["Git workflow:", "off for the project - this task alone has a worktree; commit on its branch, no PR unless asked"]);
	}
	if (project) fields.push(["Protocol:", "worktree"]);
	return fields;
}
