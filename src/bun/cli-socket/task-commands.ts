import { terminalIsSecondary } from "../harness-sender";
import { approvalBatchField, approvalBatchFromParams, approvalQueuePositionField, soundBatchField } from "../../shared/approval-batch";
import { inBatchedLaunchQueue } from "./batched-launch-queue";
import { WAKE_MODE_REQUIRED_ERROR } from "../../shared/task-hibernate";
import type { AgentMessageSource, CustomColumn, LaunchAfterUntil, LaunchVariant, PresetPromptSource, Project, Task, TaskOrigin, TaskStatus, TaskType } from "../../shared/types";
import { ACTIVE_STATUSES, ALL_STATUSES, LAUNCH_AFTER_UNTIL, TASK_TYPES, getTaskTitle, agentLaunchTimes, isStatusGuardBlocked, normalizePriority, normalizeTaskType, presetPromptForTaskType, presetPromptSourceForTaskType, withPresetPrompt, withoutPresetPrompt } from "../../shared/types";
import { taskDeepLinkNav } from "../../shared/deep-link";
import { qualifyEditedRefsFor, qualifyRefsFor } from "../../shared/task-refs";
import { qualifyEditedWriterPaths, qualifyWriterPaths } from "../path-refs-agent";
import { markPendingDeepLinkNav } from "../deep-link-nav";
import * as data from "../data";
import * as labelOps from "../board-operations/labels";
import { updateTaskMetadata, type TaskMetadataChange } from "../board-operations/task-metadata";
import { boardPorts } from "../board-operations/runtime";
import { AGENT_ACTOR } from "../board-operations/types";
import { resolveTaskStartRef } from "../task-start-ref";
import { createScratchTask, createTask, deleteTask, getPushMessage, moveTask, setTaskStartBranch } from "../rpc-handlers";
import { deliverAgentPrompt } from "../agent-prompt-delivery";
import type { AgentPromptDeliveryStatus } from "../../shared/agent-prompt-delivery";
import { loadSettings } from "../settings";
import { syncTaskBranchName } from "../task-branch-sync";
import { taskPeek } from "../task-peek";
import { loadTaskChildren } from "../task-lineage";
import { assertEpicAttachable, epicForNewTask, setTaskEpic } from "../task-epics";
import { findEpic } from "../epics-data";
import { readTaskTerminalBackendState, switchTaskTerminalBackend } from "../task-terminal-backend-switch";
import { armLaunchAfter, clearLaunchAfter, launchAfterRefusal, prerequisiteRefusal, writeLaunchAfter } from "../launch-after";
import { addDependencies, planDependencyChange, writeDependencyPlan } from "../task-dependencies";
import { dependencyInfo, indexDependencies, summarizeDependencies, type DependencyBoard, type TaskDependencyInfo } from "../../shared/task-dependencies";
import type { SuggestionTarget } from "../dev3-launch-suggestion";
import { announceClosedWithoutDialog } from "./closed-without-dialog";
import { completionRequestsRestored } from "../agent-requests";
import { approvalStatusOf, launchSuggestionRequested, launcherHandoffNote, requestAgentLaunchApproval, requestDestructiveApproval, resolveLaunchSuggestion } from "./approvals";
import { githubLoginParam, log, type Handler, withSenderVariant } from "./shared";
import { findByIdPrefix, findTaskByRef, parseSeqRef, resolveAgentMessageSource, resolveRequesterTask, resolveTaskAcrossProjects, resolveTaskFromParams, resumeAccountParam, scopedTaskNotFoundError, senderRequester, sourceTaskProjectId, taskMatchesSeqRef, taskNotFoundError, withArchivedHistory, withEpic, withOriginParent, withSenderAgent } from "./task-resolution";
import { approvalReasonFromParams } from "../../shared/approval-reason";
import { isDev3Variant } from "../../shared/dev3-agent";

// Lazy like `conversationImport` (shared.ts): it reaches the app and spaces handler domains.
async function projectRegistration() {
	return import("../project-registration");
}

function stringList(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/**
 * `dev3 label set|add|remove`. This adapter resolves short prefixes and owns the
 * "Label not found" wording; the shared operation merges inside the tasks-file lock.
 */
async function changeTaskLabels(params: Record<string, unknown>, mode: "replace" | "add" | "remove"): Promise<Task> {
	const rawLabelIds = params.labelIds as string[];
	if (!params.taskId) throw new Error("taskId is required");
	if (!params.projectId) throw new Error("projectId is required");
	if (!Array.isArray(rawLabelIds)) throw new Error("labelIds must be an array");

	const { project, task } = await resolveTaskFromParams(params);
	const projectLabels = project.labels ?? [];

	// Resolve short label ID prefixes to full UUIDs, rejecting any that do not
	// match a real project label. Without this an id typo would be persisted
	// verbatim into task.labelIds as permanent garbage (nothing prunes dangling
	// labelIds), the UI would render zero labels for it, and the CLI would report success.
	// Deduped after resolving: `label add lbl-1 lbl-1111-full` names one label twice
	// and would otherwise append it twice, and nothing prunes a repeated id either.
	const unknown: string[] = [];
	const labelIds = [...new Set(rawLabelIds.map((raw) => {
		const found = findByIdPrefix(projectLabels, raw, "label");
		if (found) return found.id;
		unknown.push(raw);
		return raw;
	}))];
	if (unknown.length > 0) {
		throw new Error(
			`Label not found: ${unknown.join(", ")}. Run "dev3 label list" to see valid label IDs.`,
		);
	}

	const { task: updated } = await labelOps.changeTaskLabels(boardPorts, project, task.id, { mode, labelIds }, AGENT_ACTOR);
	return updated;
}

/**
 * The parent a `dev3 task create` records: the task whose context the CLI ran in
 * (`sourceTaskId`), whoever typed it. Unresolvable → the user, never a failed create.
 * The creator task itself comes back too: its epic is what the child inherits.
 */
async function resolveCreator(params: Record<string, unknown>): Promise<{ origin?: TaskOrigin; creator: Task | null }> {
	const sourceId = typeof params.sourceTaskId === "string" ? params.sourceTaskId.trim() : "";
	if (!sourceId) return { creator: null };
	try {
		const found = await resolveTaskAcrossProjects(sourceId);
		if (found) return { origin: { kind: "task", taskId: found.task.id, projectId: found.project.id }, creator: found.task };
	} catch (err) {
		log.warn("Creator task lookup failed; recording the user as origin", { sourceId, error: String(err) });
		return { creator: null };
	}
	log.warn("Creator task not found; recording the user as origin", { sourceId });
	return { creator: null };
}

/** `--start-after` as validated input, resolved before anything is written. */
interface StartAfterRequest {
	prereq: Task;
	until: LaunchAfterUntil;
	variant: LaunchVariant | null;
}

async function readStartAfter(params: Record<string, unknown>, project: Project, target: SuggestionTarget): Promise<StartAfterRequest | null> {
	if (params.startAfter === undefined) {
		if (params.until !== undefined) throw new Error("--until only applies together with --start-after.");
		return null;
	}
	if (params.noStartAfter === true) throw new Error("--start-after and --no-start-after cannot be combined.");
	const ref = String(params.startAfter).trim();
	if (!ref) throw new Error("--start-after needs the task to wait for: --start-after seq:<N>");
	const until = (params.until ?? "completed") as LaunchAfterUntil;
	if (!LAUNCH_AFTER_UNTIL.includes(until)) throw new Error(`--until must be one of ${LAUNCH_AFTER_UNTIL.join(", ")} (got "${String(params.until)}").`);
	const prereq = findTaskByRef(await data.loadTasks(project), ref);
	if (!prereq) throw await scopedTaskNotFoundError(ref, project);
	return { prereq, until, variant: await resolveLaunchSuggestion(params, target) };
}

/** Arm the condition on `task`. Inside a task's context the arming agent is recorded, which routes the launch through its approval dialog. */
async function armStartAfter(project: Project, task: Task, req: StartAfterRequest, params: Record<string, unknown>): Promise<Task> {
	return armLaunchAfter(project, task, req.prereq, req.until, req.variant, await resolveAgentMessageSource(params, task.id));
}

async function writeStartAfter(project: Project, task: Task, req: StartAfterRequest, params: Record<string, unknown>): Promise<Task> {
	return writeLaunchAfter(project, task, req.prereq, req.until, req.variant, await resolveAgentMessageSource(params, task.id));
}

/** A task ref for a dependency. A seq shared by a variant group names its lowest variant: any variant satisfies the link. */
function findDependencyTask(tasks: Task[], ref: string): Task | null {
	const seq = parseSeqRef(ref);
	if (seq === null) return findByIdPrefix(tasks, ref, "task");
	return tasks.filter((t) => taskMatchesSeqRef(t, seq)).sort((a, b) => (a.variantIndex ?? 0) - (b.variantIndex ?? 0))[0] ?? null;
}

/** `--depends-on` / `--no-depends-on` refs resolved on the task's board, before anything is written. */
async function readDependencyRefs(value: unknown, flag: string, project: Project): Promise<Task[] | null> {
	if (value === undefined) return null;
	const refs = stringList(value);
	if (refs.length === 0) throw new Error(`${flag} needs at least one task: ${flag} seq:<N>[,seq:<M>]`);
	const tasks = await data.loadTasks(project);
	const found: Task[] = [];
	for (const ref of refs) {
		const task = findDependencyTask(tasks, ref);
		if (!task) throw await scopedTaskNotFoundError(ref, project);
		found.push(task);
	}
	return found;
}

/** `task show` and `task list` answer with the task's dependency links resolved. */
function withDependencyInfo<T extends Task>(task: T, board: DependencyBoard): T & { dependencyInfo?: TaskDependencyInfo } {
	const info = dependencyInfo(task, board);
	return info ? { ...task, dependencyInfo: info } : task;
}

function assertEpicFlagsExclusive(params: Record<string, unknown>): void {
	if (params.noEpic === true && typeof params.epic === "string") throw new Error("--epic and --no-epic cannot be combined.");
}

const SENDER_MOVE_REFUSED = "A sender can only start a task that is not running.";

export const taskHandlers: Record<string, Handler> = {

	"projects.list": async () => {
		// Merge virtual ("Operations") boards so the CLI sees the same project set
		// as the app (matches getProjects in app-handlers).
		return [...await data.loadProjects(), ...await data.loadVirtualProjects()];
	},

	"projects.add": async (params) => (await projectRegistration()).registerProject({
		path: String(params.path ?? ""),
		name: typeof params.name === "string" ? params.name : undefined,
		init: params.init === true,
		noGitWorkflow: params.noGitWorkflow === true,
		spaces: stringList(params.spaces),
		newSpaces: stringList(params.newSpaces),
		noSpace: params.noSpace === true,
	}),

	"projects.clone": async (params) => (await projectRegistration()).cloneProject({
		url: String(params.url ?? ""),
		dir: typeof params.dir === "string" ? params.dir : undefined,
		name: typeof params.name === "string" ? params.name : undefined,
		spaces: stringList(params.spaces),
		newSpaces: stringList(params.newSpaces),
		noSpace: params.noSpace === true,
	}),

	"spaces.list": async () => (await projectRegistration()).listSpaces(),

	"spaces.create": async (params) => (await projectRegistration()).createSpaceWith({
		name: String(params.name ?? ""),
		projectIds: stringList(params.projectIds),
	}),

	"spaces.change": async (params) => {
		const mode = params.mode;
		if (mode !== "set" && mode !== "add" && mode !== "remove") throw new Error(`Invalid mode: ${String(mode)}. Use set, add or remove.`);
		const projectId = params.projectId as string;
		if (!projectId) throw new Error("projectId is required");
		return (await projectRegistration()).changeProjectSpaces({ projectId, mode, spaces: stringList(params.spaces) });
	},

	"tasks.list": async (params) => {
		const projectId = params.projectId as string;
		if (!projectId) throw new Error("projectId is required");

		const project = await data.getProject(projectId);
		const board = await data.loadTasks(project);
		let tasks = board;

		if (params.status) {
			const status = params.status as TaskStatus;
			if (!ALL_STATUSES.includes(status)) {
				throw new Error(`Invalid status: ${status}. Valid: ${ALL_STATUSES.join(", ")}`);
			}
			tasks = tasks.filter((t) => t.status === status);
		}

		const index = indexDependencies(board);
		return tasks.map((t) => withDependencyInfo(t, index));
	},

	/**
	 * `dev3 task list --children-of`: the direct children of a task's variant
	 * group, from every project. The parent resolves in `projectId` when given.
	 */
	"task.children": async (params) => {
		const ref = params.taskId as string;
		if (!ref) throw new Error("taskId is required");
		let found: { project: Project; task: Task } | null;
		if (params.projectId) {
			const project = await data.getProject(params.projectId as string);
			const tasks = await data.loadTasks(project);
			const seq = parseSeqRef(ref);
			const task = seq === null ? findTaskByRef(tasks, ref) : tasks.find((t) => taskMatchesSeqRef(t, seq)) ?? null;
			if (!task) throw await scopedTaskNotFoundError(ref, project);
			found = { project, task };
		} else {
			found = await resolveTaskAcrossProjects(ref);
			if (!found) throw taskNotFoundError(ref);
		}
		const { project, task } = found;
		const group = (await data.loadTasks(project)).filter((t) => t.id === task.id || (t.seq === task.seq && task.groupId !== null && t.groupId === task.groupId));
		const children = await loadTaskChildren(new Set(group.map((t) => t.id)));
		const inVariantGroup = async (p: Project, t: Task) =>
			t.groupId !== null && (await data.loadTasks(p)).some((o) => o.id !== t.id && o.groupId === t.groupId);
		return {
			parent: { id: task.id, seq: task.seq, projectId: project.id, projectName: project.name, title: getTaskTitle(task) },
			children: await Promise.all(children.map(async ({ project: childProject, task: child }) => ({
				id: child.id,
				seq: child.seq,
				variantIndex: await inVariantGroup(childProject, child) ? child.variantIndex : null,
				projectId: childProject.id,
				projectName: childProject.name,
				status: child.status,
				title: getTaskTitle(child),
			}))),
		};
	},

	/**
	 * `dev3 task show --history` is the only reader of a task's title/overview
	 * history, and the history lives in the task's sidecar rather than in
	 * tasks.json. Hydrating it here keeps the CLI's task shape complete without
	 * putting a per-task file read on the board's load path.
	 */
	"task.show": async (params) => {
		const taskId = params.taskId as string;
		if (!taskId) throw new Error("taskId is required");

		if (params.projectId) {
			const project = await data.getProject(params.projectId as string);
			const tasks = await data.loadTasks(project);
			const task = findTaskByRef(tasks, taskId);
			if (!task) throw await scopedTaskNotFoundError(taskId, project);
			return withDependencyInfo(await withEpic(await withOriginParent(await withArchivedHistory(project, await syncTaskBranchName(project, task)))), tasks);
		}

		const found = await resolveTaskAcrossProjects(taskId);
		if (!found) throw taskNotFoundError(taskId);
		const shown = await withEpic(await withOriginParent(await withArchivedHistory(found.project, await syncTaskBranchName(found.project, found.task))));
		return withDependencyInfo(shown, await data.loadTasks(found.project));
	},

	/**
	 * Read-only activity glance for a coordinator (`dev3 peek`). Deliberately
	 * unrestricted across projects, and deliberately silent in the logs about the
	 * terminal text it returns.
	 */
	"task.peek": async (params) => {
		const taskId = params.taskId as string;
		if (!taskId) throw new Error("taskId is required");

		let task: Task | null = null;
		let scopedProject: Project | undefined;
		if (params.projectId) {
			scopedProject = await data.getProject(params.projectId as string);
			task = findTaskByRef(await data.loadTasks(scopedProject), taskId);
		} else {
			task = (await resolveTaskAcrossProjects(taskId))?.task ?? null;
		}
		if (!task) throw scopedProject ? await scopedTaskNotFoundError(taskId, scopedProject) : taskNotFoundError(taskId);

		return await taskPeek({
			task,
			pane: params.pane === undefined ? undefined : String(params.pane),
			lines: params.lines === undefined ? undefined : Number(params.lines),
		});
	},

	"task.create": async (params) => {
		const projectId = params.projectId as string;
		if (!projectId) throw new Error("projectId is required");
		if (!params.title) throw new Error("title is required");
		const prRef = typeof params.pr === "string" ? params.pr : undefined;
		const branchRef = typeof params.branch === "string" ? params.branch : undefined;
		const ownWorktree = params.ownWorktree === true;

		let priority = undefined;
		if (params.priority !== undefined) {
			priority = normalizePriority(String(params.priority)) ?? undefined;
			if (!priority) throw new Error(`Invalid priority "${params.priority}". Use P0, P1, P2, P3, or P4.`);
		}

		let taskType: TaskType | undefined;
		if (params.taskType !== undefined && params.taskType !== null && params.taskType !== "standard") {
			taskType = normalizeTaskType(String(params.taskType)) ?? undefined;
			if (!taskType) throw new Error(`Invalid task type "${params.taskType}". Use ${TASK_TYPES.join(", ")} or standard.`);
		}

		assertEpicFlagsExclusive(params);
		const project = await data.getProject(projectId);
		// What the task is ABOUT, resolved before it exists — creation derives
		// foreignCode from this ref, and a ref set afterwards would leave the trust
		// decision already made on the base branch (see task-start-ref.ts).
		const existingBranch = await resolveTaskStartRef({ project, pr: prRef, branch: branchRef, ownWorktree, githubLogin: githubLoginParam(params) });
		// Before the task exists, so an unknown prerequisite or agent id leaves nothing behind.
		const startAfter = await readStartAfter(params, project, { taskType });
		if (!startAfter && launchSuggestionRequested(params)) throw new Error("--agent/--config on task create only apply together with --start-after.");
		// A new To Do task can only be refused for its prerequisite, so this is the whole check.
		const startAfterRefusal = startAfter && prerequisiteRefusal(startAfter.prereq, startAfter.until, await data.loadTasks(project));
		if (startAfterRefusal) throw new Error(startAfterRefusal);
		const dependsOn = await readDependencyRefs(params.dependsOn, "--depends-on", project);
		const { origin, creator } = await resolveCreator(params);
		// A task written from another board names that board's tasks: give its bare
		// refs the writer's project, or they would resolve on this board.
		const writerProjectId = origin?.kind === "task" ? origin.projectId : undefined;
		const title = qualifyRefsFor(params.title as string, writerProjectId, project.id);
		const description = await qualifyWriterPaths(qualifyRefsFor((params.description as string | undefined)?.trim() || "", writerProjectId, project.id), writerProjectId, project.id);
		// Use description as the task body if provided, otherwise fall back to title.
		// A type puts its role brief above that text at creation, through the same
		// function `task update --type` uses, so a card never claims a role its
		// agent was not given.
		const ownText = description || title;
		const body = taskType
			? withPresetPrompt(ownText, presetPromptForTaskType(taskType, project, await loadSettings()))
			: ownText;
		// The GUI's own creation handler — never a parallel path. It owns
		// foreignCode, and the CLI reached feature parity by calling it rather than
		// by copying it.
		const epicId = await epicForNewTask({ epic: params.epic, noEpic: params.noEpic, creator });
		const task = await createTask({
			projectId: project.id,
			description: body,
			...(origin ? { origin } : {}),
			...(epicId ? { epicId } : {}),
			...(existingBranch ? { existingBranch } : {}),
			...(priority ? { priority } : {}),
			...(taskType ? { taskType } : {}),
			...(ownWorktree ? { ownWorktree } : {}),
			createSource: "cli",
		});
		// If a separate title was given alongside a description, store it as customTitle.
		// A role brief counts as a body too: without this the card would be named
		// after the first 80 characters of the preamble, so every one would read alike.
		let created = task;
		const selfCompletion = params.selfCompletion === true;
		if (((description || taskType) && title) || selfCompletion) {
			created = await data.updateTask(project, task.id, {
				...((description || taskType) && title ? { customTitle: title } : {}),
				...(selfCompletion ? { selfCompletion: true } : {}),
			});
		}
		getPushMessage()?.("taskUpdated", { projectId: project.id, task: created });
		if (dependsOn) created = await addDependencies(project, created, dependsOn);
		return startAfter ? writeStartAfter(project, created, startAfter, params) : created;
	},

	// `dev3 task create --scratch --run`: an agent asking for a throwaway peer.
	// Creates the bare scratch task, then reuses the launch approval dialog — so
	// the user still picks the agent and can decline. Only agents reach this path
	// (a human has the "Scratch Task" button); without a source task there is
	// nobody to hand the new task off to, hence the hard requirement.
	"task.createScratchAndRun": async (params) => {
		const projectId = params.projectId as string;
		if (!projectId) throw new Error("projectId is required");
		const sourceTaskId = typeof params.sourceTaskId === "string" ? params.sourceTaskId.trim() : "";
		if (!sourceTaskId) {
			throw new Error("Launching a scratch task requires running inside a task worktree");
		}

		assertEpicFlagsExclusive(params);
		const project = await data.getProject(projectId);
		// Before the placeholder exists, so a bad id or epic leaves nothing behind.
		const suggested = await resolveLaunchSuggestion(params);
		const { origin, creator } = await resolveCreator(params);
		const epicId = await epicForNewTask({ epic: params.epic, noEpic: params.noEpic, creator });
		const task = await createScratchTask(project.id, origin, epicId);
		const requester = await resolveAgentMessageSource(params, task.id);
		if (!requester) {
			await deleteTask({ taskId: task.id, projectId: project.id });
			throw new Error(`Unknown requesting task "${sourceTaskId}" — cannot attribute the scratch task`);
		}

		const outcome = await requestAgentLaunchApproval({
			project,
			task,
			targetStatus: "in-progress",
			requester: await withSenderAgent(requester, params),
			launcherNote: launcherHandoffNote(params),
			suggested,
			...approvalReasonFromParams(params),
		});
		// A declined scratch task has no reason to exist — it was created only to
		// have something for the dialog to launch. Leaving it would litter To Do
		// with empty placeholders every time the user says no.
		if (!outcome.approved) {
			// A voided request may mean the placeholder is already gone.
			try {
				await deleteTask({ taskId: task.id, projectId: project.id });
			} catch (err) {
				if (!outcome.stale) throw err;
			}
		}
		return outcome;
	},

	"task.update": async (params) => {
		const taskId = params.taskId as string;
		if (!taskId) throw new Error("taskId is required");

		let project: Project;
		let task: Task;

		if (params.projectId) {
			project = await data.getProject(params.projectId as string);
			const tasks = await data.loadTasks(project);
			const found = findTaskByRef(tasks, taskId);
			if (!found) throw await scopedTaskNotFoundError(taskId, project);
			task = found;
		} else {
			const found = await resolveTaskAcrossProjects(taskId);
			if (!found) throw taskNotFoundError(taskId);
			project = found.project;
			task = found.task;
		}

		const change: TaskMetadataChange = {};

		// Priority goes through the dedicated setter below (its own lock + push),
		// NOT folded into the metadata change.
		let priority = undefined;
		if (params.priority !== undefined) {
			priority = normalizePriority(String(params.priority));
			if (!priority) throw new Error(`Invalid priority "${params.priority}". Use P0, P1, P2, P3, or P4.`);
		}
		// Empty string (--title "") is an explicit reset. A user-edited title is guarded
		// inside the operation: refused for an agent unless --force.
		const writerProjectId = params.title !== undefined || params.description !== undefined
			? await sourceTaskProjectId(params)
			: undefined;
		if (params.title !== undefined) {
			change.title = { value: qualifyEditedRefsFor(params.title as string, getTaskTitle(task), writerProjectId, project.id) || null, force: Boolean(params.force) };
		}
		if (params.description !== undefined) {
			const refsQualified = qualifyEditedRefsFor(params.description as string, task.description, writerProjectId, project.id);
			change.description = await qualifyEditedWriterPaths(refsQualified, task.description, writerProjectId, project.id);
		}
		// Task type and the preamble in the description move together, always — in the
		// same write. The preset prompt is frozen into the description at creation, so
		// flipping the field alone would produce a task the data calls a coordinator while
		// its agent was never told it is one — a badge nobody behind it honours.
		let taskTypeChange: { next: TaskType | null; agentPrompt: string } | undefined;
		// `--print-role`: the caller IS the agent behind this task and reads the role
		// brief in the command output, so the brief is returned rather than typed into
		// its own pane. Set for any resulting type, changed or not, so re-running the
		// promotion is idempotent instead of silent.
		const printRole = params.printRole === true;
		let rolePrompt: string | undefined;
		let rolePromptSource: PresetPromptSource | undefined;
		if (params.taskType !== undefined) {
			const raw = params.taskType;
			const next = raw === null || raw === "standard" ? null : normalizeTaskType(String(raw));
			if (raw !== null && raw !== "standard" && !next) {
				throw new Error(`Invalid task type "${raw}". Use ${TASK_TYPES.join(", ")} or standard.`);
			}
			if (printRole) {
				const settings = await loadSettings();
				rolePrompt = next ? presetPromptForTaskType(next, project, settings) : "";
				if (next) rolePromptSource = presetPromptSourceForTaskType(next, project, settings);
			}
			if ((task.taskType ?? null) !== next) {
				const settings = await loadSettings();
				const base = change.description ?? task.description;
				// Strip EVERY type's preamble before building, so switching between two
				// roles cannot leave the old brief behind, and a repeat cannot stack two
				// copies of a 40-line preamble onto one description.
				let ownText = base;
				for (const type of TASK_TYPES) {
					ownText = withoutPresetPrompt(ownText, presetPromptForTaskType(type, project, settings));
				}
				const preamble = next ? presetPromptForTaskType(next, project, settings) : null;
				change.taskType = next;
				change.description = preamble ? withPresetPrompt(ownText, preamble) : ownText;
				taskTypeChange = {
					next,
					agentPrompt: preamble
						? `Your role just changed: this task is now ${next === "coordinator" ? "the COORDINATOR of this board" : next === "board-cleanup" ? "a BOARD CLEANUP adviser" : "a PR REVIEW"}. Everything below is your standing instruction from here on, and it replaces any earlier instruction about what this task is.\n\n${preamble}`
						: "Your role just changed: this task no longer carries a special role. The role brief you were given no longer applies — you are an ordinary task agent again and may do the work yourself.",
				};
			}
		}
		// Membership only: an edit never reaches the task's children.
		assertEpicFlagsExclusive(params);
		let epicChange: { epicId: string | null } | undefined;
		if (params.noEpic === true) epicChange = { epicId: null };
		else if (typeof params.epic === "string") {
			const epic = await findEpic(params.epic);
			assertEpicAttachable(epic, task);
			epicChange = { epicId: epic.id };
		}
		const startAfter = await readStartAfter(params, project, { ...task, ...(change.taskType !== undefined ? { taskType: change.taskType } : {}) });
		const clearStartAfter = params.noStartAfter === true;
		const dependsOn = await readDependencyRefs(params.dependsOn, "--depends-on", project);
		const dropDependencies = params.noDependsOn === true ? "all" as const : await readDependencyRefs(params.noDependsOn, "--no-depends-on", project);
		if (!startAfter && launchSuggestionRequested(params)) throw new Error("--agent/--config on task update only apply together with --start-after.");
		if (params.branch !== undefined && params.noBranch === true) throw new Error("--branch and --no-branch cannot be combined.");
		if (params.branch !== undefined && (typeof params.branch !== "string" || !params.branch.trim())) throw new Error("--branch needs a ref.");
		const startBranchChange = params.noBranch === true ? { ref: null } : typeof params.branch === "string" ? { ref: params.branch } : undefined;
		if (params.manualCompletion !== undefined) {
			if (typeof params.manualCompletion !== "boolean") {
				throw new Error("manualCompletion must be a boolean");
			}
			change.manualCompletion = params.manualCompletion;
		}
		if (params.selfCompletion !== undefined) {
			if (typeof params.selfCompletion !== "boolean") {
				throw new Error("selfCompletion must be a boolean");
			}
			// The opt-in is someone else's to give: a task granting it to itself would make it no guard at all.
			if (params.selfCompletion && params.sourceTaskId === task.id) {
				throw new Error("A task cannot opt itself in to self-completion. The user, or the task that created it, sets --self-completion on.");
			}
			change.selfCompletion = params.selfCompletion;
		}

		// Keyed on which params were provided, never on the verdict: a same-value
		// --title is a quiet no-op, not an error.
		if (
			params.title === undefined
			&& params.description === undefined
			&& priority === undefined
			&& params.manualCompletion === undefined
			&& params.selfCompletion === undefined
			&& params.taskType === undefined
			&& epicChange === undefined
			&& !startAfter
			&& !clearStartAfter
			&& !dependsOn
			&& !dropDependencies
			&& !startBranchChange
		) {
			throw new Error("Nothing to update. Provide --title, --description, --priority, --manual-completion, --self-completion, --type, --epic, --no-epic, --depends-on, --no-depends-on, --start-after, --no-start-after, --branch or --no-branch.");
		}
		// Every link refusal is found before the first write, so a refused update changes nothing.
		const board = dependsOn || dropDependencies || startAfter ? await data.loadTasks(project) : [];
		const dependencyPlan = dependsOn || dropDependencies
			? planDependencyChange(task, board, { drop: dropDependencies, add: dependsOn })
			: null;
		const startAfterRefusal = startAfter && launchAfterRefusal(task, startAfter.prereq, startAfter.until, board);
		if (startAfterRefusal) throw new Error(startAfterRefusal);

		let updated = task;
		let titlePreserved = false;
		// The only write that can refuse for reasons outside this command's flags, so it goes first.
		if (startBranchChange) updated = await setTaskStartBranch(project, task.id, startBranchChange.ref);
		if (Object.keys(change).length > 0) {
			const result = await updateTaskMetadata(boardPorts, project, task.id, change, AGENT_ACTOR);
			updated = result.task;
			titlePreserved = result.rejected.includes("title");
		}
		if (epicChange) {
			updated = { ...updated, ...await setTaskEpic(project, task.id, epicChange.epicId) };
			getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
		}
		if (priority !== undefined) {
			const changed = await data.setTaskPriority(project, task.id, priority);
			for (const t of changed) getPushMessage()?.("taskUpdated", { projectId: project.id, task: t });
			updated = { ...updated, priority };
		}
		// One write: removals then additions, so one call can swap a dependency for another.
		if (dependencyPlan) updated = await writeDependencyPlan(project, updated, dependencyPlan);
		if (startAfter) {
			updated = await armStartAfter(project, updated, startAfter, params);
		} else if (clearStartAfter) {
			updated = await clearLaunchAfter(project, updated);
		}
		// Tell the agent that has to honour the new role. A task with no worktree has
		// no session to tell — it reads the rewritten description at launch instead,
		// which is why the description is rewritten above rather than only here.
		let roleDelivery: AgentPromptDeliveryStatus | "no-session" | "printed" | undefined;
		if (taskTypeChange) {
			if (printRole) {
				// Delivering here would type the brief into the pane of the very agent
				// that is already reading it in this command's output: a second copy, a
				// second turn, and a role change that looks like it fired twice.
				roleDelivery = "printed";
			} else if (!updated.worktreePath) {
				roleDelivery = "no-session";
			} else {
				try {
					roleDelivery = (await deliverAgentPrompt(updated, taskTypeChange.agentPrompt)).status;
				} catch {
					roleDelivery = "not-delivered";
				}
			}
		}
		return {
			task: updated,
			titlePreserved,
			...(roleDelivery ? { roleDelivery } : {}),
			...(rolePrompt === undefined ? {} : { rolePrompt }),
			...(rolePromptSource ? { rolePromptSource } : {}),
		};
	},

	/**
	 * Preview/operator surface for the task's PRIMARY terminal backend (seq 1292).
	 *
	 * Read-only without `to`. With `to` it flips the persisted identity — refused
	 * while either backend still owns a live session for this task, because live
	 * terminal state is never migrated between backends: you stop the session
	 * first, then switch. The expert equivalent of the Task Detail modal's
	 * per-task override — both share the gate in `task-terminal-backend-switch`.
	 */
	"task.terminalBackend": async (params) => {
		const { project, task } = await resolveTaskFromParams(params);
		if (params.to === undefined) {
			const state = await readTaskTerminalBackendState(task);
			return { taskId: task.id, projectId: project.id, ...state };
		}
		const { task: updated, state } = await switchTaskTerminalBackend(project, task, String(params.to));
		getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
		return { taskId: updated.id, projectId: project.id, ...state, liveBackend: null };
	},

	/**
	 * `dev3 task open` — navigate the running UI to a task from outside the app.
	 * Deliberately the same two paths as an inbound `dev3://task/<id>` link
	 * (decisions/2026/08/04/dev3-url-scheme-deep-links.md), so the open-mode
	 * preference and the cold-start pull-on-mount come for free.
	 *
	 * The window layer is imported lazily and never in headless remote mode,
	 * which has no windows and must not drag in electrobun.
	 */
	"task.open": async (params) => {
		const { project, task } = await resolveTaskFromParams(params);
		const nav = taskDeepLinkNav(task.id, project.id, task.status);
		if (process.env.DEV3_HEADLESS !== "1") {
			const { focusFocusedWindow, getWindowCount, openNewWindow } = await import("../window-manager");
			if (getWindowCount() === 0) {
				markPendingDeepLinkNav(nav);
				openNewWindow();
				return { taskId: task.id, projectId: project.id, delivered: true, reopened: true };
			}
			focusFocusedWindow();
		}
		const push = getPushMessage();
		if (!push) return { taskId: task.id, projectId: project.id, delivered: false };
		push("openDeepLink", nav);
		return { taskId: task.id, projectId: project.id, delivered: true };
	},

	"task.setLabels": (params) => changeTaskLabels(params, "replace"),
	// Separate methods rather than a `mode` param on setLabels: an older app would
	// ignore an unknown param and REPLACE the set, while an unknown method fails safe.
	"task.addLabels": (params) => changeTaskLabels(params, "add"),
	"task.removeLabels": (params) => changeTaskLabels(params, "remove"),

	// Starts one CLI call bundled under a batch id ask one at a time (`batched-launch-queue.ts`);
	// the whole move waits, so its checks read the board as it is on its turn.
	...withSenderVariant("task.move", (params, ctx) => inBatchedLaunchQueue(approvalBatchFromParams(params)?.id ?? null, ctx?.signal, async () => {
		const taskId = params.taskId as string;
		const newStatus = params.newStatus as string;
		if (!taskId) throw new Error("taskId is required");
		if (!newStatus) throw new Error("newStatus is required");

		let project: Project;
		let task: Task;

		if (params.projectId) {
			project = await data.getProject(params.projectId as string);
			const tasks = await data.loadTasks(project);
			const found = findTaskByRef(tasks, taskId);
			if (!found) throw await scopedTaskNotFoundError(taskId, project);
			task = found;
		} else {
			const found = await resolveTaskAcrossProjects(taskId);
			if (!found) throw taskNotFoundError(taskId);
			project = found.project;
			task = found.task;
		}

		const ifStatus = params.ifStatus as string | undefined;
		const ifStatusNot = params.ifStatusNot as string | undefined;
		// Cursor and the Claude skill still report terminal activity through this guarded move.
		if (terminalIsSecondary(task) && params.sourceTaskId === task.id && newStatus === "in-progress" && ifStatusNot === "review-by-ai") return task;
		// Check if this is a custom column ID
		const customColumns = project.customColumns ?? [];
		const customColumn = findByIdPrefix(customColumns, newStatus, "custom column");
		if (customColumn) {
			if (senderRequester(params)) throw new Error(SENDER_MOVE_REFUSED);
			if (launchSuggestionRequested(params)) throw new Error("--agent/--config only apply when the move asks to start another task's agent — a custom column is a plain move.");
			return moveTask({
				taskId: task.id,
				projectId: project.id,
				customColumnId: customColumn.id,
				ifStatus,
				ifStatusNot,
			});
		}

		// Validate as a built-in status
		const builtinStatus = newStatus as TaskStatus;
		if (!ALL_STATUSES.includes(builtinStatus)) {
			const validCustomIds = customColumns.length > 0
				? `, or one of these custom column IDs: ${customColumns.map((c: CustomColumn) => `${c.id.slice(0, 8)} (${c.name})`).join(", ")}`
				: "";
			throw new Error(`Invalid status: "${newStatus}". Valid built-in statuses: ${ALL_STATUSES.join(", ")}${validCustomIds}`);
		}

		// An agent setting SOMEONE ELSE'S task running is a launch, not a board
		// move: it creates a worktree and boots an agent. That needs the user's
		// explicit go-ahead plus their agent pick, so it detours through the
		// approval dialog. An agent moving its OWN task (every status hook) and a
		// human at a terminal (no sourceTaskId) both stay on the silent path.
		// A registered external sender (`--as-sender`) starting a task gets the same
		// dialog an agent does — and its auto-approve setting. No opt-out.
		const sender = senderRequester(params);
		const requester = sender ?? await resolveAgentMessageSource(params, task.id);
		const isActivation = !ACTIVE_STATUSES.includes(task.status) && ACTIVE_STATUSES.includes(builtinStatus);
		// A sender's only power is a start through the dialog: a plain move of a
		// running task could still launch a column agent (`review-by-*`) silently.
		if (sender && !isActivation) {
			if (task.status === builtinStatus) return task;
			throw new Error(SENDER_MOVE_REFUSED);
		}
		const sourceTaskId = typeof params.sourceTaskId === "string" ? params.sourceTaskId.trim() : "";
		// A task's own agent never starts its To Do card again: after a reset the
		// agent is dying, and its hooks (every tool call) must stay a quiet no-op.
		if (isActivation && task.status === "todo" && sourceTaskId && sourceTaskId === task.id) {
			log.info("Ignoring own-agent activation of a To Do task", { taskId: task.id.slice(0, 8), to: builtinStatus });
			return task;
		}
		// A dependency never refuses a start: the open ones travel with the answer so the caller can warn.
		const openDependencies = isActivation && task.status === "todo"
			? summarizeDependencies(task, await data.loadTasks(project)).open
			: [];
		const isLaunch = requester && isActivation && !isStatusGuardBlocked(task.status, { ifStatus, ifStatusNot });
		if (launchSuggestionRequested(params) && !isLaunch) {
			throw new Error("--agent/--config only apply when the move asks to start another task's agent — this one is a plain move.");
		}
		if (isLaunch) {
			const suggested = await resolveLaunchSuggestion(params, task);
			const { queuePosition } = approvalQueuePositionField(params);
			const { reason } = approvalReasonFromParams(params);
			return requestAgentLaunchApproval({
				project,
				task,
				targetStatus: builtinStatus,
				requester: sender ?? await withSenderAgent(requester as AgentMessageSource, params),
				launcherNote: launcherHandoffNote(params),
				suggested,
				openDependencies,
				...(reason ? { reason } : {}),
				...(queuePosition ? { queuePosition: { index: queuePosition.index, size: queuePosition.size } } : {}),
				...(queuePosition?.rest ? { rest: {
					refs: queuePosition.rest, projectId: typeof params.projectId === "string" ? params.projectId : null, size: queuePosition.size,
					targetStatus: builtinStatus, suggested, ...(reason ? { reason } : {}),
				} } : {}),
			});
		}

		const moved = await moveTask({
			taskId: task.id,
			projectId: project.id,
			newStatus: builtinStatus,
			ifStatus,
			ifStatusNot,
			enforceAllowedTransition: true,
			// No task context = an explicit command from outside any task (a person,
			// a script). It keeps today's plain-move trust to start a To Do card and
			// nothing more — it is never reset consent (that is `task.requestReset`).
			...(sourceTaskId ? {} : { explicitLaunch: true }),
			...(builtinStatus === "completed" && sourceTaskId ? { launchSource: "agent" as const } : {}),
			// A bulk move into Your Review / Has Questions chimes once, not per task.
			...soundBatchField(params),
		});
		// The approval detour lives in the CLI; a raw socket move to a terminal status skips it.
		if (task.status !== moved.status) await announceClosedWithoutDialog(params, moved);
		return openDependencies.length && moved.status !== "todo" ? { ...moved, startedBlockedBy: openDependencies } : moved;
	})),

	// `dev3 task hibernate` / `dev3 task wake`. An agent asking (sourceTaskId)
	// gets the launch dialog with its auto-approve countdown; a person at a
	// terminal acts directly, as if they had clicked the button.
	"task.hibernate": async (params) => {
		const { project, task } = await resolveTaskFromParams(params);
		const requester = await resolveRequesterTask(params);
		const { hibernateCliTask } = await import("../cli-task-session");
		return hibernateCliTask({ project, task, requester, ...approvalReasonFromParams(params), ...approvalBatchField(params) });
	},

	"task.wake": (params, ctx) => inBatchedLaunchQueue(approvalBatchFromParams(params)?.id ?? null, ctx?.signal, async () => {
		const mode = params.mode;
		const { project, task } = await resolveTaskFromParams(params);
		// A dev3 task has neither a shell nor a session to resume: any mode, or none, wakes it.
		if (!isDev3Variant(task) && mode !== "shell" && mode !== "resume") throw new Error(WAKE_MODE_REQUIRED_ERROR);
		const requester = await resolveRequesterTask(params);
		const { wakeCliTask } = await import("../cli-task-session");
		const accountId = resumeAccountParam(params);
		if (accountId !== undefined && mode !== "resume") throw new Error("accountId only applies to a resume.");
		return wakeCliTask({ project, task, requester, mode: mode === "resume" ? "resume" : "shell", ...approvalReasonFromParams(params), ...approvalQueuePositionField(params), allowAgentLatest: params.allowAgentLatest === true, ...(accountId !== undefined ? { accountId } : {}) });
	}),

	// Agent-initiated request to complete a task. Blocks until the user
	// approves or declines in the app UI. Approval executes the move even if
	// the requesting CLI has already disconnected (its tmux session may have
	// hit a client-side timeout while the dialog stayed open).
	"task.requestCompletion": async (params, ctx) => requestDestructiveApproval("complete", params, ctx?.signal),

	// Agent-initiated request to CANCEL a task — an agent cleaning up a task it
	// should not have created. Same approval model as `task.requestCompletion`,
	// deliberately a separate kind and a separate push: cancelling throws the
	// work away, and the dialog asking for it must not look like the other one.
	// Never auto-approved (no `autoApproveAfterMs`) — nobody loses a worktree to
	// a dialog they never saw.
	"task.requestCancellation": async (params, ctx) => requestDestructiveApproval("cancel", params, ctx?.signal),

	// `dev3 task move --status todo`. A task that needs a reset (active, or still
	// owning a worktree) is reset only after the user approves it in the app —
	// from any caller, task context or not. Never auto-approved; a request whose
	// run ends first is voided, not approved. Anything else is a plain move.
	"task.requestReset": async (params, ctx) => requestDestructiveApproval("reset", params, ctx?.signal),

	// Read-only: where a completion/cancellation request stands. Never creates,
	// joins or answers one — it is what a CLI asks after its wait timed out.
	"approval.status": async (params) => {
		const kind = params.kind;
		if (kind !== "complete" && kind !== "cancel" && kind !== "reset") throw new Error('kind must be "complete", "cancel" or "reset"');
		await completionRequestsRestored();
		const { task } = await resolveTaskFromParams(params);
		return approvalStatusOf(kind, task);
	},

	// How long an approval can take, asked BEFORE the blocking request that waits
	// for it. The CLI's own socket timeout is a fixed 10 minutes, so a delay longer
	// than that used to kill the waiting agent before the timer it was waiting on
	// could ever fire. Cheap and non-blocking on purpose — it is on the hot path of
	// every launch request.
	"approval.policy": async () => {
		const { autoApproveAfterMs, startWithinMs } = agentLaunchTimes(await loadSettings());
		return { autoApproveMs: autoApproveAfterMs, startWithinMs };
	},
};
