import { readFileSync } from "node:fs";
import { withAbsolutePaths } from "../path-refs";
import { formatPrRef, formatTaskRef, formatTaskRefFor } from "../../shared/task-refs";
import { resolve } from "node:path";
import { CLI_FAILURE_COMPLETION_TOO_EARLY, CLI_FAILURE_WORKTREE_HALF_REMOVED, type CliResponse, type Task, type TaskPriority, type TaskStatus, type TaskType, type TaskHistoryEntry, type TaskNote } from "../../shared/types";
import { STATUS_LABELS, ACTIVE_STATUSES, ALL_STATUSES, DEFAULT_PRIORITY, DRAFT_TASK_ACTIVATION_ERROR, TASK_REF_UNRESOLVED_PREFIX, TASK_TYPES, getTaskTitle, getTaskOverview, normalizePriority, normalizeTaskType, taskAgentSessionLooksLive, taskCompletesManually, taskProtocolMode } from "../../shared/types";
import { CLI_EXIT_CODE_APP_NOT_RUNNING, CLI_EXIT_CODE_APPROVAL_OUTCOME_UNKNOWN, CLI_EXIT_CODE_APPROVAL_STILL_PENDING, CLI_EXIT_CODE_CANCELLATION_DECLINED, CLI_EXIT_CODE_COMPLETION_DECLINED, CLI_EXIT_CODE_COMPLETION_TOO_EARLY, CLI_EXIT_CODE_HIBERNATE_DECLINED, CLI_EXIT_CODE_HIBERNATE_NOTHING_TO_FREE, CLI_EXIT_CODE_LAUNCH_DECLINED, CLI_EXIT_CODE_LAUNCH_PREPARATION_FAILED, CLI_EXIT_CODE_RESET_DECLINED, CLI_EXIT_CODE_TASK_IS_DRAFT, CLI_EXIT_CODE_TASK_NOT_HIBERNATED, CLI_EXIT_CODE_TASK_REF_UNRESOLVED, CLI_EXIT_CODE_WORKTREE_HALF_REMOVED } from "../../shared/cli-exit-codes";
import { CODEX_STOP_HOOK_FLAG, CODEX_STOP_HOOK_SUCCESS_JSON, TOLERATE_APP_OFFLINE_FLAG } from "../../shared/agent-hooks";
import { allPullRequests } from "../../shared/task-pull-requests";
import { isConnectionLost, sendRequest } from "../socket-client";
import { callerGitHubLoginParams } from "../gh-login";
import { senderAgentParams } from "../sender-agent";
import { DESTRUCTIVE_APPROVAL_TARGET, isAgentApprovalNotAttached, isAgentApprovalPending, type AgentApprovalStatus, type DestructiveApprovalKind } from "../../shared/agent-approval";
import { printDetail, exitError, exitUsage } from "../output";
import type { ParsedArgs } from "../args";
import { expandShortId, readProjectDirect, readTaskDirect, resolveProjectId, type CliContext } from "../context";
import { rejectUnknownFlags } from "../flag-validation";
import { exitOnSenderError, readSenderFlag } from "./sender";
import { readStdin } from "../stdin";
import { singleTextInput } from "../text-input";
import { exitLaunchTimeout, isLaunchWaitTimeout, launchAndPrepareTimeoutMs, launchApprovalTimeoutMs, whyLaunchUnanswered, withWaitHeartbeat } from "../launch-approval";
import { readReasonFlag, readUserAskedFlag } from "../approval-reason";
import { BULK_FLAGS, currentApprovalBatch, currentQueuePosition, currentSoundBatch, readBulkTaskRefs, implicitTaskRef, runBulk } from "../bulk";
import { describeDryRunTask, dryRunResolver, findCallerAmong } from "../bulk-resolve";
import type { LaunchPreparationOutcome } from "../../shared/launch-preparation";
import { handleTasks } from "./tasks";
import { parseResumeAccountFlag, reportResumeOutcome } from "./agent";
import { type CliHibernateOutcome, type CliWakeOutcome, WAKE_MODE_REQUIRED_ERROR } from "../../shared/task-hibernate";
import { SELF_COMPLETION_HINT, buildTaskShowJson, describeTaskEpic, describeTaskOrigin, type ShownTask } from "../task-json";
import { exitEpicRequestFailed } from "./epic";
import { dependencyIds, formatDependencyRefs, type ResolvedDependency, type TaskDependencyInfo } from "../../shared/task-dependencies";
import { handleTaskWatch } from "./task-watch";

// Statuses that destroy the worktree + terminal are never a direct CLI move.
// Both become a blocking approval request the user answers in the app, so an
// agent can neither complete nor kill its own session silently.
const DESTRUCTIVE_STATUSES: TaskStatus[] = ["completed", "cancelled"];
const CLI_ALLOWED_STATUSES = ALL_STATUSES.filter((s) => !DESTRUCTIVE_STATUSES.includes(s));

// How long the CLI waits for the user to answer an approval dialog.
const ROLE_SOURCE_LABELS: Record<string, string> = {
	project: "project override (Project Settings)",
	settings: "app-wide override (Settings → Tasks & Board)",
	"built-in": "built-in default",
};
const COMPLETION_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;
// Teardown alone waits up to 30 s for the agent to exit, then runs the cleanup script.
const FORCED_COMPLETION_TIMEOUT_MS = 2 * 60 * 1000;
/**
 * The one reading of `--type` for every command that takes it, so `task create`
 * and `task update` can never accept different spellings of the same three
 * roles. `standard` (and its aliases) means "no type" and maps to null.
 */
function parseTypeFlag(raw: string): TaskType | null {
	const value = raw.trim().toLowerCase();
	if (value === "standard" || value === "none" || value === "") return null;
	const normalized = normalizeTaskType(value);
	if (!normalized) exitUsage(`--type must be one of ${TASK_TYPES.join(", ")} or standard (got "${raw}")`);
	return normalized;
}

/**
 * Read `--handoff-file <path>`: the launcher's own standing instructions, appended
 * to the handoff note every task it starts receives. The file is read HERE rather
 * than server-side so a wrong path fails on the launcher's own terminal instead of
 * silently reaching nobody. Absent flag ⇒ undefined, and the child gets the default
 * note alone.
 */
function readHandoffFile(args: ParsedArgs): string | undefined {
	const raw = args.flags["handoff-file"]?.trim();
	if (!raw) return undefined;
	const path = resolve(raw);
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		exitUsage(`--handoff-file: cannot read ${path}`);
	}
	if (!text.trim()) exitUsage(`--handoff-file: ${path} is empty`);
	return text.trim();
}

/**
 * `--agent <id> [--config <id>]` on a launch request: the agent/config the
 * approval dialog starts on. The user can still pick another; the app rejects
 * unknown or mismatched ids instead of falling back to the default preset.
 */
function readLaunchSuggestion(args: ParsedArgs): { agentId: string; configId?: string } | undefined {
	const agentId = args.flags.agent?.trim();
	const configId = args.flags.config?.trim();
	if (args.flags.config !== undefined && !configId) exitUsage("--config needs a preset id (see dev3 agent list).");
	if (args.flags.agent !== undefined && !agentId) exitUsage("--agent needs an agent id (see dev3 agent list).");
	if (configId && !agentId) exitUsage("--config requires --agent (see dev3 agent list).");
	if (!agentId) return undefined;
	return { agentId, ...(configId ? { configId } : {}) };
}

/** `--start-after <ref> [--until completed|merged]` as request params; validated by the app. */
function startAfterParams(args: ParsedArgs): Record<string, unknown> {
	const ref = args.flags["start-after"];
	const until = args.flags.until;
	if (ref === undefined) {
		if (until !== undefined) exitUsage("--until only applies together with --start-after.");
		return {};
	}
	if (ref === "true" || !ref.trim()) exitUsage("--start-after needs the task to wait for: --start-after seq:<N>");
	if (until !== undefined && until !== "completed" && until !== "merged") {
		exitUsage(`--until must be completed or merged (got "${until}")`);
	}
	const suggestion = readLaunchSuggestion(args);
	return {
		startAfter: ref.trim(),
		...(until !== undefined ? { until } : {}),
		...(suggestion ? { agentId: suggestion.agentId, configId: suggestion.configId ?? null } : {}),
	};
}

function splitRefs(raw: string): string[] {
	return raw.split(",").map((ref) => ref.trim()).filter(Boolean);
}

/** `--depends-on seq:A[,seq:B]` and `--no-depends-on [seq:A[,seq:B]]` as request params; refs are resolved by the app. */
function dependencyParams(args: ParsedArgs): Record<string, unknown> {
	const params: Record<string, unknown> = {};
	const add = args.flags["depends-on"];
	if (add !== undefined) {
		const refs = add === "true" ? [] : splitRefs(add);
		if (refs.length === 0) exitUsage("--depends-on needs the tasks this one depends on: --depends-on seq:<N>[,seq:<M>]");
		params.dependsOn = refs;
	}
	const remove = args.flags["no-depends-on"];
	if (remove !== undefined) {
		// Bare flag: drop every dependency.
		params.noDependsOn = remove === "true" ? true : splitRefs(remove);
	}
	return params;
}

/** One line per dependency link for `task show`. */
function describeDependencies(info: TaskDependencyInfo): Array<[string, string]> {
	const fields: Array<[string, string]> = [];
	if (info.dependsOn.length > 0) {
		const open = info.dependsOn.filter((d) => d.state === "open");
		const cancelled = info.dependsOn.filter((d) => d.state === "cancelled");
		const verdict = open.length
			? `blocked by ${formatDependencyRefs(open)}`
			: cancelled.length ? `ready, but ${formatDependencyRefs(cancelled)} was cancelled` : "ready, every dependency is done";
		const list = info.dependsOn.map((d) => `#${d.seq} (${STATUS_LABELS[d.status] || d.status})`).join(", ");
		fields.push(["Depends on:", `${list} - ${verdict}`]);
	}
	if (info.blocks.length > 0) {
		fields.push(["Blocks:", info.blocks.map((d) => `#${d.seq} (${STATUS_LABELS[d.status] || d.status})`).join(", ")]);
	}
	return fields;
}

/** Start-after starts the task by itself; its other dependencies only warn, so say so when both are set. */
function warnStartAfterSkipsDependencies(task: Task): void {
	const cond = task.launchAfter;
	if (!cond || task.status !== "todo") return;
	const others = dependencyIds({ relations: task.relations }).filter((id) => id !== cond.taskId).length;
	if (!others) return;
	const what = others === 1 ? "dependency is" : `${others} dependencies are`;
	process.stderr.write(`Warning: #${task.seq} starts by itself after #${cond.seq} even if its other ${what} still open. Dependencies warn; they never hold a start.\n`);
}

/** Names the open dependencies of a task that was started anyway. */
function warnStartedBlocked(seq: number, open: ResolvedDependency[] | undefined): void {
	if (!open?.length) return;
	process.stderr.write(`Warning: #${seq} was started while it still depends on ${open.map((d) => `#${d.seq} (${STATUS_LABELS[d.status] || d.status})`).join(", ")}.\n`);
}

function describeLaunchAfter(task: Task): string | null {
	const cond = task.launchAfter;
	if (!cond || task.status !== "todo") return null;
	const what = cond.until === "merged" ? "its PR merges" : "it completes";
	const via = cond.armedBy ? `, through a launch request from #${cond.armedBy.seq}` : "";
	return `#${cond.seq}, when ${what}${via}`;
}

function formatDate(iso: string): string {
	const d = new Date(iso);
	return d.toLocaleDateString("en-GB", {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

/** Print a titled block of indented body lines, preceded by a blank line. */
function printSection(title: string, body: string): void {
	process.stdout.write(`\n${title}\n`);
	for (const line of withAbsolutePaths(body).split("\n")) {
		process.stdout.write(`  ${line}\n`);
	}
}

/** Describe what a history entry changed, for the inline log. */
function describeHistoryChange(changed: TaskHistoryEntry["changed"]): string {
	switch (changed) {
		case "created":
			return "created";
		case "title":
			return "title changed";
		case "overview":
			return "overview changed";
		case "both":
			return "title + overview changed";
		default:
			return changed;
	}
}

function printHistory(history: TaskHistoryEntry[]): void {
	process.stdout.write(`\nHistory (${history.length}):\n`);
	for (const entry of history) {
		process.stdout.write(`  ${formatDate(entry.at)}  [${describeHistoryChange(entry.changed)}]\n`);
		process.stdout.write(`    title:    ${entry.title}\n`);
		process.stdout.write(`    overview: ${entry.overview ?? "(none)"}\n`);
	}
}

function printNotes(notes: TaskNote[]): void {
	process.stdout.write(`\nNotes (${notes.length}):\n`);
	for (const note of notes) {
		process.stdout.write(`  [${note.id.slice(0, 8)}] ${note.source} · ${formatDate(note.createdAt)}\n`);
		for (const line of withAbsolutePaths(note.content).split("\n")) {
			process.stdout.write(`    ${line}\n`);
		}
	}
}

interface ShowTaskOptions {
	history?: boolean;
	notes?: boolean;
}

function printTask(task: ShownTask, opts: ShowTaskOptions = {}): void {
	const titleMarker = task.titleEditedByUser ? " (user-edited — do NOT rename)" : "";
	const fields: Array<[string, string]> = [
		["ID:", task.id],
		["Seq:", String(task.seq)],
		["Title:", `${getTaskTitle(task)}${titleMarker}`],
		["Status:", STATUS_LABELS[task.status] || task.status],
		["Priority:", task.priority ?? DEFAULT_PRIORITY],
	];

	// Drafts are deliberately unfinished — say so before an agent reads the
	// half-written description and starts guessing.
	if (task.draft === true) fields.push(["Draft:", "yes — cannot be started until the user finishes it"]);
	const startsAfter = describeLaunchAfter(task);
	if (startsAfter) fields.push(["Starts after:", startsAfter]);
	if (task.dependencyInfo) fields.push(...describeDependencies(task.dependencyInfo));

	if (task.branchName) fields.push(["Branch:", task.branchName]);
	if (task.worktreePath) fields.push(["Worktree:", task.worktreePath]);
	const pullRequests = allPullRequests(task);
	if (pullRequests.length > 0) {
		fields.push(["Pull requests:", pullRequests.map((pr) => {
			const state = pr.state ? ` ${pr.state.toLowerCase()}` : "";
			const current = pr.number === task.prNumber ? " (current)" : "";
			return `${formatPrRef(pr.number)}${state}${current}`;
		}).join(", ")]);
	}

	if (task.labelIds && task.labelIds.length > 0) {
		fields.push(["Labels:", task.labelIds.map((id) => id.slice(0, 8)).join(", ")]);
	}

	fields.push(["Created:", formatDate(task.createdAt)]);
	const createdBy = describeTaskOrigin(task);
	if (createdBy) fields.push(["Created by:", createdBy]);
	const epic = describeTaskEpic(task);
	if (epic) fields.push(["Epic:", epic]);
	fields.push(["Updated:", formatDate(task.updatedAt)]);
	if (task.movedAt) fields.push(["Moved:", formatDate(task.movedAt)]);
	if (task.notes && task.notes.length > 0) fields.push(["Notes:", String(task.notes.length)]);
	if (task.taskType) {
		fields.push([
			"Type:",
			task.taskType === "coordinator"
				? "coordinator — manages other tasks, never auto-completes, sorts above every priority"
				: task.taskType === "pr-review"
					? "pr-review — reviews someone else's changes on this branch"
					: task.taskType === "board-cleanup"
						? "board-cleanup — passively audits open tasks; recommends cleanup for user approval"
						: task.taskType,
		]);
	}
	// A coordinator owns its completion whether or not the flag is set.
	if (taskCompletesManually(task)) fields.push(["Manual completion:", "on"]);
	if (task.selfCompletion === true) fields.push(["Self-completion:", SELF_COMPLETION_HINT]);

	printDetail(fields);

	// Always surface the current effective overview — it is the freshest summary
	// of the task and is far more useful to an agent than the original prompt.
	const overview = getTaskOverview(task);
	if (overview) printSection("Overview:", overview);

	const showDescription = task.description && task.description !== task.title;
	if (showDescription) printSection("Description:", task.description);

	if (opts.notes && task.notes && task.notes.length > 0) printNotes(task.notes);
	if (opts.history && task.history && task.history.length > 0) printHistory(task.history);
}

function resolveTaskId(args: ParsedArgs, context: CliContext | null): string | undefined {
	const raw = args.positional[0] || args.flags.task || args.flags["task-id"] || args.flags.id || context?.taskId;
	if (!raw) return undefined;
	return expandShortId(raw, context);
}

async function showTask(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["id", "task", "task-id", "project", "history", "notes", "json"]);
	// `--json=seq:12` leaves no positional, so the worktree's own task would print: the wrong one.
	if (args.flags.json !== undefined && args.flags.json !== "true") {
		exitUsage(`--json takes no value (got "${args.flags.json}"). Pass the id separately: dev3 task show ${args.flags.json} --json`);
	}
	const taskId = resolveTaskId(args, context);
	if (!taskId) {
		exitUsage("Usage: dev3 task show <id|--task id|--task-id id|--id id> [--notes] [--history] [--json]");
	}

	const params: Record<string, unknown> = { taskId };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;

	const resp = await sendRequest(socketPath, "task.show", params);
	if (!resp.ok) exitError(resp.error || "Failed to get task");

	const opts = { history: args.flags.history === "true", notes: args.flags.notes === "true" };
	if (args.flags.json !== undefined) {
		process.stdout.write(`${JSON.stringify(buildTaskShowJson(resp.data as ShownTask, opts), null, 2)}\n`);
		return;
	}
	printTask(resp.data as ShownTask, opts);
}

/** `--epic <ref>` / `--no-epic` as request params; both at once is a usage error. */
function epicParams(args: ParsedArgs): Record<string, unknown> {
	const noEpic = args.flags["no-epic"] === "true";
	const epic = args.flags.epic;
	if (epic === "true") exitUsage('--epic needs an epic name or id: --epic "Payments v2" (see dev3 epic list)');
	if (noEpic && epic !== undefined) exitUsage("--epic and --no-epic cannot be combined.");
	if (noEpic) return { noEpic: true };
	return epic !== undefined ? { epic } : {};
}

/** `--self-completion on|off`: whether `task move --status completed --force` may skip the approval dialog. */
function readSelfCompletionFlag(args: ParsedArgs): boolean | undefined {
	const raw = args.flags["self-completion"];
	if (raw === undefined) return undefined;
	const value = raw.trim().toLowerCase();
	if (value !== "on" && value !== "off") exitUsage(`--self-completion must be on or off (got "${raw}")`);
	return value === "on";
}

function readPriorityFlag(args: ParsedArgs): TaskPriority | undefined {
	const raw = args.flags.priority;
	if (raw === undefined) return undefined;
	const priority = normalizePriority(raw);
	if (!priority) exitUsage(`--priority must be one of P0, P1, P2, P3, P4 (got "${raw}")`);
	return priority;
}

async function createTask(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["project", "title", "description", "type", "scratch", "run", "pr", "branch", "worktree", "handoff-file", "agent", "config", "epic", "no-epic", "start-after", "until", "reason", "depends-on", "self-completion", "priority", "json"]);
	if (args.flags.json !== undefined && args.flags.json !== "true") exitUsage(`--json takes no value (got "${args.flags.json}").`);
	const json = args.flags.json !== undefined;
	const priority = readPriorityFlag(args);
	const epic = epicParams(args);
	const projectId = resolveProjectId(args.flags.project, context);
	if (!projectId) {
		exitUsage("--project <id> is required (or run from the project's worktree or checkout)");
	}

	const scratch = args.flags.scratch === "true";
	const run = args.flags.run === "true";
	if (scratch !== run) {
		exitUsage(
			"--scratch and --run go together: `dev3 task create --scratch --run` asks the user to launch a throwaway peer agent.\n" +
			"A scratch task has no prompt — talk to it with `dev3 message --task seq:<N>` once it starts.",
		);
	}
	if (scratch) {
		if (json || priority) exitUsage("--json and --priority do not apply to --scratch --run: the user picks the priority in the launch dialog.");
		if (args.flags["start-after"] !== undefined || args.flags.until !== undefined) {
			exitUsage("--start-after does not apply to --scratch --run, which starts right away.");
		}
		if (args.flags["depends-on"] !== undefined) exitUsage("--depends-on does not apply to --scratch --run, which starts right away.");
		if (args.positional[0] || args.flags.title || args.flags.description || args.flags.type || args.flags.pr || args.flags.branch || args.flags.worktree) {
			exitUsage(
				"A scratch task takes no title, description or type — it has no prompt by design.\n" +
				"Create a normal task instead, or send instructions with `dev3 message --task seq:<N>` after it starts.",
			);
		}
		return createScratchAndRun(projectId, socketPath, context, readHandoffFile(args), readLaunchSuggestion(args), { ...epic, ...readReasonFlag(args) });
	}
	if (args.flags.reason !== undefined) {
		exitUsage("--reason only applies to a launch the user approves: `task create --scratch --run`.");
	}
	if (args.flags["handoff-file"] !== undefined) {
		exitUsage("--handoff-file only applies to a launch: `task create --scratch --run` or `task move --status in-progress`.");
	}
	const startAfter = startAfterParams(args);
	if (startAfter.startAfter === undefined && (args.flags.agent !== undefined || args.flags.config !== undefined)) {
		exitUsage("--agent/--config only apply to a launch: `task create --scratch --run`, `task create --start-after`, or `task move --status in-progress`.");
	}

	const prFlag = args.flags.pr?.trim();
	const branchFlag = args.flags.branch?.trim();
	if (prFlag && branchFlag) {
		exitUsage("--pr and --branch name the same thing two ways — pass one of them.");
	}
	if (args.flags.worktree !== undefined && args.flags.worktree !== "true") {
		exitUsage("--worktree takes no value. Put the title in --title or after the other flags.");
	}
	const ownWorktree = args.flags.worktree === "true";

	// Read before the title check so a bad --type fails on its own message.
	// `--pr` means the task is about someone's pull request, which is what
	// pr-review is; the GUI flips the same switch when a PR is resolved there.
	const taskType = args.flags.type === undefined
		? (prFlag ? "pr-review" as const : null)
		: parseTypeFlag(args.flags.type);

	// A literal "-" is the conventional CLI sentinel for reading the value
	// from stdin. Read it only for the description flag so title-only creates
	// never consume an interactive shell's input unexpectedly.
	const rawDescription = singleTextInput(args, "description");
	const stdinDescription = rawDescription === "-" ? await readStdin() : undefined;
	const positionalContent = stdinDescription ?? args.positional[0]?.trim();

	let title = args.flags.title?.trim();
	if (!title && positionalContent) {
		// Extract first line as title from positional content (e.g. @file)
		const firstNewline = positionalContent.indexOf("\n");
		title = firstNewline === -1 ? positionalContent : positionalContent.slice(0, firstNewline).trim();
	}
	if (!title) {
		exitUsage("--title is required");
	}

	const description = args.flags.description === "-" ? stdinDescription : args.flags.description || positionalContent;

	const params: Record<string, unknown> = { projectId, title };
	// Inside a task's context that task is the parent, whoever typed the command.
	if (context?.taskId) params.sourceTaskId = context.taskId;
	if (startAfter.startAfter !== undefined) Object.assign(params, senderAgentParams(context));
	if (description) params.description = description;
	if (taskType) params.taskType = taskType;
	if (priority) params.priority = priority;
	if (prFlag) Object.assign(params, { pr: prFlag }, callerGitHubLoginParams());
	if (branchFlag) params.branch = branchFlag;
	if (ownWorktree) params.ownWorktree = true;
	if (readSelfCompletionFlag(args) === true) params.selfCompletion = true;
	// Without either flag the new task inherits the creating task's epic in the app.
	Object.assign(params, epic);
	Object.assign(params, startAfter, dependencyParams(args));

	// Keep the socket open through PR lookup (20s), fetch (30s), and failure diagnosis (10s).
	const resp = prFlag
		? await sendRequest(socketPath, "task.create", params, { timeoutMs: 90_000 })
		: await sendRequest(socketPath, "task.create", params);
	if (!resp.ok) {
		// An unresolvable --pr/--branch created NOTHING, and it is not the same
		// failure as "the task could not be written".
		const marker = resp.error?.indexOf(TASK_REF_UNRESOLVED_PREFIX) ?? -1;
		if (marker >= 0 && resp.error) {
			exitError(
				resp.error.slice(marker + TASK_REF_UNRESOLVED_PREFIX.length),
				"No task was created.",
				CLI_EXIT_CODE_TASK_REF_UNRESOLVED,
			);
		}
		exitEpicRequestFailed(resp, "Failed to create task");
	}

	const task = resp.data as Task;
	if (json) process.stdout.write(`${JSON.stringify(buildTaskShowJson(task), null, 2)}\n`);
	else process.stdout.write(`Created task ${task.id.slice(0, 8)} (${formatTaskRefFor(task.seq, task.projectId, context?.projectId)}): ${getTaskTitle(task)}\n`);
	if (task.epicId) process.stderr.write(`Epic: ${task.epicId.slice(0, 8)}${epic.epic ? "" : " (inherited from the creating task)"}\n`);
	// The type is only real once the role brief is in the description the agent
	// will read, so name it rather than leaving the caller to check the card.
	if (task.taskType) {
		process.stderr.write(`Role: ${task.taskType} — created with its role brief already in the description.\n`);
	}
	// Where the worktree will sit is the whole difference between a review task
	// that can read the diff and one stranded on the base branch — say it.
	if (task.existingBranch) {
		process.stderr.write(
			`Starts on: ${task.existingBranch}${task.foreignCode ? " (someone else's code — the branch's own scripts and MCP config are ignored)" : ""}\n`,
		);
	}
	if (task.ownWorktree) {
		process.stderr.write("Runs in its own worktree, not the shared project folder.\n");
	} else if (ownWorktree) {
		process.stderr.write(readProjectDirect(projectId)?.kind === "virtual"
			? "--worktree ignored: an Operations board has no repository to make a worktree from.\n"
			: "--worktree ignored: this project's tasks already get their own worktree.\n");
	}
	const startsAfter = describeLaunchAfter(task);
	if (startsAfter) process.stderr.write(`Starts after: ${startsAfter}. Nothing starts until then.\n`);
	if (params.dependsOn !== undefined) process.stderr.write(`Depends on: ${(params.dependsOn as string[]).join(", ")}.\n`);
	warnStartAfterSkipsDependencies(task);
}

async function updateTask(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["id", "task", "task-id", "project", "title", "description", "priority", "manual-completion", "self-completion", "type", "force", "print-role", "epic", "no-epic", "start-after", "until", "no-start-after", "agent", "config", "depends-on", "no-depends-on", "branch", "no-branch", ...BULK_FLAGS, "json"]);
	const bulkRefs = await readBulkTaskRefs(args, undefined, implicitTaskRef(args, context, false));
	if (bulkRefs) return updateTasksInBulk(bulkRefs, args, socketPath, context);
	if ("json" in args.flags) exitUsage("--json applies to a bulk update (several --task ids); a single update prints its own lines.");
	const taskId = resolveTaskId(args, context);
	if (!taskId) {
		exitUsage("Usage: dev3 task update <id|--task id|--task-id id|--id id> [--title '...'] [--description '...'] [--priority P0..P4] [--manual-completion on|off] [--type coordinator|pr-review|board-cleanup|standard] [--epic <name|id> | --no-epic] [--depends-on <id>[,<id>...]] [--no-depends-on [<id>[,<id>...]]] [--start-after <id> [--until completed|merged] | --no-start-after] [--branch <ref> | --no-branch]");
	}

	const startAfter = startAfterParams(args);
	const noStartAfter = args.flags["no-start-after"] === "true";
	if (noStartAfter && startAfter.startAfter !== undefined) exitUsage("--start-after and --no-start-after cannot be combined.");
	if (startAfter.startAfter === undefined && (args.flags.agent !== undefined || args.flags.config !== undefined)) {
		exitUsage("--agent/--config on task update only apply together with --start-after.");
	}
	const rawBranch = args.flags.branch;
	const noBranch = args.flags["no-branch"] === "true";
	if (noBranch && rawBranch !== undefined) exitUsage("--branch and --no-branch cannot be combined.");
	if (rawBranch !== undefined && (!rawBranch.trim() || rawBranch === "true")) exitUsage("--branch needs a ref (for example origin/feat/x).");
	const params: Record<string, unknown> = { taskId, ...epicParams(args), ...startAfter, ...dependencyParams(args) };
	if (noStartAfter) params.noStartAfter = true;
	if (rawBranch !== undefined) params.branch = rawBranch.trim();
	if (noBranch) params.noBranch = true;
	// Armed from inside a task, the launch later asks the user the way that agent's own move would.
	if (startAfter.startAfter !== undefined && context?.taskId) Object.assign(params, { sourceTaskId: context.taskId }, senderAgentParams(context));
	// Text written from a task on another board gets that board's refs qualified.
	if ((args.flags.title !== undefined || args.flags.description !== undefined) && context?.taskId) params.sourceTaskId = context.taskId;
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;
	// Tri-state semantics:
	//   flag absent           → leave field untouched (not in params)
	//   flag present+empty    → clear the field (empty string in params)
	//   flag present+non-empty → set the field (trimmed value in params)
	// Titles still require a non-empty value — clearing a title makes no sense,
	// so whitespace-only titles are rejected below.
	const rawTitle = args.flags.title;
	const rawDesc = args.flags.description;
	if (rawTitle !== undefined) {
		const trimmed = rawTitle.trim();
		if (!trimmed) exitUsage("--title cannot be empty");
		params.title = trimmed;
	}
	if (rawDesc !== undefined) {
		// A bare flag parses as "true"; storing that would overwrite the real description.
		if (rawDesc === "true") exitUsage('--description needs the text as its value (--description - reads stdin, "" clears it).');
		const description = rawDesc === "-" ? await readStdin() : rawDesc;
		params.description = description.trim();
	}
	const priority = readPriorityFlag(args);
	if (priority) params.priority = priority;
	const rawManualCompletion = args.flags["manual-completion"];
	if (rawManualCompletion !== undefined) {
		const normalized = rawManualCompletion.trim().toLowerCase();
		if (normalized !== "on" && normalized !== "off") {
			exitUsage(`--manual-completion must be on or off (got "${rawManualCompletion}")`);
		}
		params.manualCompletion = normalized === "on";
	}
	const selfCompletion = readSelfCompletionFlag(args);
	if (selfCompletion !== undefined) {
		params.selfCompletion = selfCompletion;
		// Lets the app refuse a task opting ITSELF in.
		if (context?.taskId) params.sourceTaskId = context.taskId;
	}
	const rawType = args.flags.type;
	if (rawType !== undefined) params.taskType = parseTypeFlag(rawType);
	if (args.flags.force === "true") {
		params.force = true;
	}
	// `--print-role` means "I am the agent of this task, hand me my new brief here".
	// Only the task this worktree auto-detects can say that, so an explicit selector
	// is a usage error rather than a silently skipped delivery to somebody else.
	const printRole = args.flags["print-role"] === "true";
	if (printRole) {
		if (rawType === undefined) exitUsage("--print-role only applies together with --type");
		if (args.positional[0] || args.flags.task || args.flags["task-id"] || args.flags.id) {
			exitUsage("--print-role prints YOUR OWN task's role brief, so it cannot target another task");
		}
		params.printRole = true;
	}

	if (
		params.title === undefined
		&& params.description === undefined
		&& params.priority === undefined
		&& rawManualCompletion === undefined
		&& selfCompletion === undefined
		&& rawType === undefined
		&& params.epic === undefined
		&& params.noEpic === undefined
		&& params.startAfter === undefined
		&& !noStartAfter
		&& rawBranch === undefined
		&& !noBranch
		&& params.dependsOn === undefined
		&& params.noDependsOn === undefined
	) {
		exitUsage("Provide --title, --description, --priority, --manual-completion, --self-completion, --type, --epic, --no-epic, --depends-on, --no-depends-on, --start-after, --no-start-after, --branch or --no-branch to update");
	}

	const resp = await sendRequest(socketPath, "task.update", params);
	if (!resp.ok) {
		const marker = resp.error?.indexOf(TASK_REF_UNRESOLVED_PREFIX) ?? -1;
		if (marker >= 0 && resp.error) {
			exitError(resp.error.slice(marker + TASK_REF_UNRESOLVED_PREFIX.length), "The start branch was not changed.", CLI_EXIT_CODE_TASK_REF_UNRESOLVED);
		}
		exitEpicRequestFailed(resp, "Failed to update task");
	}

	const result = resp.data as Task | { task: Task; titlePreserved?: boolean; roleDelivery?: string; rolePrompt?: string; rolePromptSource?: string };
	const task = "task" in result ? result.task : result;
	const titlePreserved = "task" in result ? Boolean(result.titlePreserved) : false;
	// A role change is only real once the agent behind the badge has been told, so
	// say plainly which of the three answers the backend could give.
	const roleDelivery = "task" in result ? result.roleDelivery : undefined;
	if (roleDelivery) {
		const role = task.taskType ?? "standard";
		const note = roleDelivery === "delivered"
			? `told the running agent it is now ${role}`
			: roleDelivery === "printed"
				? `printed below instead of typed into your own pane`
				: roleDelivery === "unconfirmed"
				? `sent the role change to the running agent, but the backend cannot confirm it landed — check the pane before relying on it`
				: roleDelivery === "held"
				? `the running agent is showing a prompt; the role change is sent after it is answered — do not paste it yourself`
				: roleDelivery === "no-session"
					? `no running agent to tell; it reads the new role from the description when it starts`
					: `could NOT tell the running agent — it will keep behaving as before until you paste the new role in yourself`;
		process.stderr.write(`Role: ${role} — ${note}.\n`);
	}
	if (titlePreserved) {
		process.stderr.write(
			`Note: title preserved — task ${task.id.slice(0, 8)} has a user-edited title that the CLI will not overwrite. Pass --force to override.\n`,
		);
	}
	process.stdout.write(`Updated task ${task.id.slice(0, 8)}: ${getTaskTitle(task)}\n`);
	if (params.startAfter !== undefined) {
		process.stderr.write(`Starts after: ${describeLaunchAfter(task) ?? "(not set)"}.\n`);
	} else if (noStartAfter) {
		process.stderr.write("Start-after cleared: this task starts only when someone starts it.\n");
	}
	if (params.branch !== undefined) process.stderr.write(`Start branch: ${task.existingBranch}.\n`);
	else if (noBranch) process.stderr.write(`Start branch cleared: the task starts a new branch from ${task.baseBranch}.\n`);
	if (params.dependsOn !== undefined || params.noDependsOn !== undefined) {
		const links = dependencyIds(task).length;
		process.stderr.write(links ? `Dependencies: ${links}. See them with: dev3 task show seq:${task.seq}\n` : "Dependencies: none.\n");
	}
	if (params.dependsOn !== undefined || params.startAfter !== undefined) warnStartAfterSkipsDependencies(task);
	// The role brief goes to stdout as the command's payload: the agent that ran it
	// reads it right here, and re-running prints the same text whether or not the
	// type had to change.
	const rolePrompt = "task" in result ? result.rolePrompt : undefined;
	// Which layer won tells a skill-carried copy of the built-in brief whether it still applies.
	const rolePromptSource = "task" in result ? result.rolePromptSource : undefined;
	const roleSourceLine = rolePromptSource ? `Brief source: ${ROLE_SOURCE_LABELS[rolePromptSource] ?? rolePromptSource}.\n` : "";
	if (rolePrompt !== undefined) {
		const role = task.taskType ?? "standard";
		process.stdout.write(
			rolePrompt
				? `\nYour role is now ${role}. Everything below is your standing instruction from here on, and it replaces any earlier instruction about what this task is.\n${roleSourceLine}\n${rolePrompt}\n`
				: `\nThis task no longer carries a special role — you are an ordinary task agent again and may do the work yourself.\n`,
		);
	}
	// The trap this exists for: a description is the agent's first prompt at
	// launch and nothing re-delivers it, so rewriting a live task's brief reaches
	// the board and not the agent. Docs are read once; the mistake happens here.
	if (params.description !== undefined && taskAgentSessionLooksLive(task)) {
		const projectFlag = args.flags.project ? ` --project ${args.flags.project}` : "";
		process.stdout.write(
			`Note: the running agent will NOT see this — a description is delivered as its first prompt at launch, and nothing re-delivers it.\n`
			+ `Tell it too: dev3 message --task ${task.id.slice(0, 8)}${projectFlag} --subject "brief updated" "<what changed>" (a coordinator adds --remind-me-in <duration|never>)\n`,
		);
	}
}

/**
 * Does this approval target the task this session is running in?
 *
 * Only then does approving destroy THIS worktree — every other target belongs to
 * another task (`--task seq:N`, `--project <other>`), and telling the agent its
 * own session is about to die is simply false (h0x91b/dev-3.0#1669). Proof-based
 * on purpose: an unresolvable reference (`seq:2`, a short id from another
 * project) counts as "not proven", and the wording then says nothing about this
 * session rather than guessing.
 */
function targetsOwnSession(taskId: string, args: ParsedArgs, context: CliContext | null): boolean {
	if (!context?.taskId) return false;
	const projectFlag = args.flags.project;
	if (projectFlag && projectFlag !== context.projectId) return false;
	return taskId === context.taskId;
}

/** Everything that differs between the completion and the cancellation approval. */
interface DestructiveApprovalSpec {
	kind: DestructiveApprovalKind;
	method: "task.requestCompletion" | "task.requestCancellation" | "task.requestReset";
	label: string;
	intro: string;
	lateOwn: string;
	lateOther: string;
	declined: string;
	declinedHint: string;
	declinedCode: number;
	failed: string;
	/** The task runs in its project folder, which approval keeps. */
	keepsFolder?: boolean;
}

const COMPLETION_APPROVAL: DestructiveApprovalSpec = {
	kind: "complete",
	method: "task.requestCompletion",
	label: "Completed",
	intro: "Completing a task destroys its worktree and terminal session, so it requires user approval.",
	lateOwn: "if the user approves later, the task will complete and this session will be destroyed. New work for the task withdraws the request.",
	lateOther: "if the user approves later, that task completes and its worktree is destroyed. This session is not the target.",
	declined: "User declined the completion request",
	declinedHint: "The task keeps its current status and this session stays alive.\nContinue working or ask the user what they want to change before completing.",
	declinedCode: CLI_EXIT_CODE_COMPLETION_DECLINED,
	failed: "Failed to request task completion",
};

const CANCELLATION_APPROVAL: DestructiveApprovalSpec = {
	kind: "cancel",
	method: "task.requestCancellation",
	label: "Cancelled",
	intro: "Cancelling a task throws its work away — branch, worktree and everything uncommitted in it — so it requires user approval.",
	lateOwn: "if the user approves later, the task will be cancelled and this session will be destroyed.",
	lateOther: "if the user approves later, that task is cancelled and its worktree destroyed. This session is not the target.",
	declined: "User declined the cancellation request",
	declinedHint: "The task keeps its current status and this session stays alive.\nAsk the user what they want done with it instead of retrying.",
	declinedCode: CLI_EXIT_CODE_CANCELLATION_DECLINED,
	failed: "Failed to request task cancellation",
};

const RESET_APPROVAL: DestructiveApprovalSpec = {
	kind: "reset",
	method: "task.requestReset",
	label: "To Do",
	intro: "Moving an active task to To Do resets it — the agent is stopped and the worktree, its dev3 branch and everything uncommitted in it are deleted; the card stays in To Do for a fresh start. That requires user approval.",
	lateOwn: "if the user approves later, the task is reset and this session will be destroyed.",
	lateOther: "if the user approves later, that task is reset and its worktree destroyed. This session is not the target.",
	declined: "The user declined the reset",
	declinedHint: "The user declined — nothing was stopped or deleted: the task keeps its status, worktree and session.\nAsk the user what they want before requesting it again.",
	declinedCode: CLI_EXIT_CODE_RESET_DECLINED,
	failed: "Failed to request the task reset",
};

/**
 * A task in a project with its git workflow off runs in the user's own folder,
 * and completing, cancelling or resetting it keeps every file there. Its agent
 * must not be told a worktree is about to be destroyed.
 */
const FOLDER_APPROVAL_TEXT: Record<DestructiveApprovalKind, Partial<DestructiveApprovalSpec>> = {
	complete: {
		intro: "Completing a task closes its terminal session, so it requires user approval. Its project folder keeps every file.",
		lateOther: "if the user approves later, that task completes and its terminal session closes; the folder keeps every file. This session is not the target.",
	},
	cancel: {
		intro: "Cancelling a task stops its agent and closes its terminal session, so it requires user approval. Its project folder keeps every file.",
		lateOther: "if the user approves later, that task is cancelled and its terminal session closes; the folder keeps every file. This session is not the target.",
	},
	reset: {
		intro: "Moving an active task to To Do resets it - the agent is stopped and its terminal session closes; the card stays in To Do for a fresh start, and the project folder keeps every file. That requires user approval.",
		lateOther: "if the user approves later, that task is reset and its terminal session closes; the folder keeps every file. This session is not the target.",
		declinedHint: "The user declined - nothing was stopped: the task keeps its status and session.\nAsk the user what they want before requesting it again.",
	},
};

/** The approval wording for this task: worktree or kept folder. A task it cannot read gets the worktree wording. */
function approvalSpecFor(spec: DestructiveApprovalSpec, projectId: string | undefined, taskId: string): DestructiveApprovalSpec {
	const project = projectId ? readProjectDirect(projectId) : null;
	const task = projectId ? readTaskDirect(projectId, taskId) as Pick<Task, "ownWorktree"> | null : null;
	const keepsFolder = !!project && !!task && taskProtocolMode(project, task) === "shared-folder";
	return keepsFolder ? { ...spec, ...FOLDER_APPROVAL_TEXT[spec.kind], keepsFolder } : spec;
}

// After the socket drops mid-wait, how long the CLI keeps trying to reach the
// same app again (a dev-server restart takes a few seconds), and how often.
const APPROVAL_REATTACH_WINDOW_MS = 60_000;
const APPROVAL_REATTACH_INTERVAL_MS = 2_000;
const APPROVAL_STATUS_TIMEOUT_MS = 5_000;

/**
 * The connection closed or reset AFTER it was accepted, so the app may well
 * hold the request. Distinct from a refused connect (APP_NOT_RUNNING), where
 * nothing was ever sent. Matched by name/code so it survives module mocks.
 */
function isApprovalTransportLoss(err: unknown): boolean {
	if (!(err instanceof Error)) return false;
	const code = (err as NodeJS.ErrnoException).code;
	return err.name === "EmptyResponseError" || code === "ECONNRESET" || code === "EPIPE";
}

function isSocketTimeout(err: unknown): boolean {
	return err instanceof Error && err.message.startsWith("Socket timeout");
}

/** Read-only probe. Null when the app cannot say (unreachable, or too old to know the method). */
async function probeApprovalStatus(
	socketPath: string,
	kind: DestructiveApprovalKind,
	params: Record<string, unknown>,
): Promise<AgentApprovalStatus | null> {
	try {
		const resp = await sendRequest(socketPath, "approval.status", { ...params, kind }, {
			timeoutMs: APPROVAL_STATUS_TIMEOUT_MS,
		});
		return resp.ok ? resp.data as AgentApprovalStatus : null;
	} catch {
		return null;
	}
}

type ApprovalWait =
	| { kind: "response"; resp: CliResponse }
	| { kind: "status"; status: AgentApprovalStatus; timedOut: boolean }
	| { kind: "unreachable"; timedOut: boolean };

/**
 * Wait for the user's answer, surviving a socket that drops mid-wait.
 *
 * The request lives in the app, not on this connection, so a dropped socket
 * says nothing about it. The CLI asks the same app where it stands and, if it
 * is still pending, re-attaches with `attachOnly` — which joins that request
 * and can never open a new dialog. The status probe goes first on purpose: an
 * app too old to know `attachOnly` would read the re-attach as a fresh ask.
 * The overall deadline is the original one; a re-attach never extends it.
 */
async function waitForDestructiveApproval(
	spec: DestructiveApprovalSpec,
	params: Record<string, unknown>,
	socketPath: string,
): Promise<ApprovalWait> {
	const deadline = Date.now() + COMPLETION_APPROVAL_TIMEOUT_MS;
	let attachOnly = false;
	let lostAt: number | null = null;

	for (;;) {
		try {
			const resp = await sendRequest(socketPath, spec.method, attachOnly ? { ...params, attachOnly: true } : params, {
				timeoutMs: attachOnly ? Math.max(1, deadline - Date.now()) : COMPLETION_APPROVAL_TIMEOUT_MS,
			});
			if (resp.ok && isAgentApprovalNotAttached(resp.data)) {
				return { kind: "status", status: resp.data.status, timedOut: false };
			}
			return { kind: "response", resp };
		} catch (err) {
			if (isSocketTimeout(err)) {
				const status = await probeApprovalStatus(socketPath, spec.kind, params);
				return status ? { kind: "status", status, timedOut: true } : { kind: "unreachable", timedOut: true };
			}
			// Once the app has confirmed the request is pending, a refused connect is
			// the app going away mid-wait — the same loss, not "it was never there".
			const lost = isApprovalTransportLoss(err) || (attachOnly && err instanceof Error && err.message === "APP_NOT_RUNNING");
			if (!lost) throw err;
		}

		lostAt ??= Date.now();
		let pending: AgentApprovalStatus;
		for (;;) {
			const status = await probeApprovalStatus(socketPath, spec.kind, params);
			if (status && status.state !== "pending") return { kind: "status", status, timedOut: false };
			if (status) {
				pending = status;
				break;
			}
			if (Date.now() - lostAt >= APPROVAL_REATTACH_WINDOW_MS || Date.now() >= deadline) {
				return { kind: "unreachable", timedOut: false };
			}
			await new Promise((r) => setTimeout(r, APPROVAL_REATTACH_INTERVAL_MS));
		}
		// The deadline is the original one, and only this check enforces it on the
		// re-attach path: a connection that keeps dropping the moment it is accepted
		// would otherwise loop here forever, long past the ten minutes.
		if (Date.now() >= deadline) return { kind: "status", status: pending, timedOut: true };
		if (!attachOnly) {
			process.stderr.write("The connection to the app dropped; the request is still pending there — waiting on it again.\n");
		}
		attachOnly = true;
		lostAt = null;
	}
}

function reportApproved(spec: DestructiveApprovalSpec, taskRef: string, task: Task | undefined, ownSession: boolean, context: CliContext | null, lead = "User approved"): void {
	process.stdout.write(
		`${lead} — task ${(task?.id ?? taskRef).slice(0, 8)} moved to ${spec.label}.\n` +
		(spec.keepsFolder
			? (task?.id === context?.taskId || (!task && ownSession)
				? "This terminal session is closing now. The project folder keeps every file.\n"
				: "Its terminal session is closing now; the project folder keeps every file. This session is unaffected.\n")
			: task?.id === context?.taskId || (!task && ownSession)
				? "This worktree and terminal session are being destroyed now.\n"
				: "Its worktree and terminal session are being destroyed now; this session is unaffected.\n"),
	);
}

/**
 * Map the app's own record of the request onto an exit. Every branch says only
 * what the record proves: no record is NOT a decline, and only the task's live
 * status says whether the move happened.
 */
function reportApprovalStatus(
	spec: DestructiveApprovalSpec,
	status: AgentApprovalStatus,
	timedOut: boolean,
	ownSession: boolean,
	codexStopHook: boolean,
): void {
	const target = DESTRUCTIVE_APPROVAL_TARGET[spec.kind];
	if (status.state === "answered" && !status.approved) {
		if (status.newWork) reportWithdrawnApproval(spec);
		if (status.stale) return reportVoidedApproval(spec, status.taskStatus, codexStopHook);
		exitError(spec.declined, spec.declinedHint, spec.declinedCode);
	}
	// A legacy To Do card that owns a worktree is already `todo`, so for a reset the
	// status alone proves nothing: a pending request is still pending, and only
	// "no run left to reset" means it happened.
	const reachedTarget = status.taskStatus === target && (spec.kind !== "reset" || status.resetNeeded === false);
	if (reachedTarget) {
		if (codexStopHook) {
			process.stdout.write(CODEX_STOP_HOOK_SUCCESS_JSON);
			return;
		}
		process.stdout.write(
			status.state === "answered"
				? `User approved — the task is now ${spec.label}. The answer arrived while this CLI was disconnected.\n`
				: `The task is now ${spec.label}. The app has no record of how the request was answered, only that the task moved.\n`,
		);
		return;
	}
	if (status.state === "pending") {
		exitError(
			timedOut ? "Timed out waiting for the user's decision — the request is still pending" : "The approval request is still pending",
			`The dialog is still open in the app — ${ownSession ? spec.lateOwn : spec.lateOther}\n` +
			"Running the same command again waits on that same request; it does not open a second dialog.",
			CLI_EXIT_CODE_APPROVAL_STILL_PENDING,
		);
	}
	if (status.state === "answered") {
		// Approved, but the task is not (yet) in the target status: the move itself
		// is the app's to report, and this CLI must not claim it happened.
		exitError(
			`The user approved, but the task is ${STATUS_LABELS[status.taskStatus] || status.taskStatus}, not ${spec.label}`,
			"The approval was recorded while this CLI was disconnected; the move did not land (yet). Check the task before asking again.",
		);
	}
	exitError(
		"The approval request's outcome is unknown",
		`The app has no record of this request — it restarted, the record aged out, or the request never arrived — and the task is ${STATUS_LABELS[status.taskStatus] || status.taskStatus}, not ${spec.label}.\n` +
		"That is not evidence that the user declined or never saw it. Asking again opens a NEW dialog, so check with the user first.",
		CLI_EXIT_CODE_APPROVAL_OUTCOME_UNKNOWN,
	);
}

function isDev3Conversation(sender: ReturnType<typeof senderAgentParams>): boolean {
	return !!(sender.sourceDev3Proof || sender.sourceChatProof);
}

/**
 * `dev3 task move --status completed|cancelled`: ask the user, block on the
 * dialog, and report exactly what the app knows. Two kinds with their own exit
 * codes, because "the work landed" and "the work is garbage" are answers an
 * agent must be able to tell apart.
 */
async function requestDestructiveApproval(
	baseSpec: DestructiveApprovalSpec,
	taskId: string,
	args: ParsedArgs,
	socketPath: string,
	context: CliContext | null,
	codexStopHook: boolean,
): Promise<void> {
	const params: Record<string, unknown> = { taskId, ...readReasonFlag(args), ...readUserAskedFlag(args), ...currentApprovalBatch(), ...currentSoundBatch() };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;
	// Lets the server park the target's own agent and attribute a --reason from a peer task.
	if (context?.taskId) params.sourceTaskId = context.taskId;
	const spec = approvalSpecFor(baseSpec, projectId, taskId);
	const ownSession = targetsOwnSession(taskId, args, context);
	// A dev3 conversation is woken by the answer, so it does not wait; an app too old to know this still makes it.
	const sender = senderAgentParams(context);
	const detach = isDev3Conversation(sender);
	if (detach) Object.assign(params, sender, { detach: true });

	if (!detach) process.stderr.write(`${spec.intro}\nWaiting for the user to respond in the dev-3.0 app (up to 10 minutes)...\n`);

	const answer = waitForDestructiveApproval(spec, params, socketPath);
	const wait = await (detach ? answer : withWaitHeartbeat(answer));
	if (wait.kind === "response" && wait.resp.ok && isAgentApprovalPending(wait.resp.data)) {
		process.stdout.write(
			`Asked the user to approve moving ${ownSession ? "this task" : "that task"} to ${spec.label}. Do not wait or ask again: `
			+ `the answer comes as a message${ownSession ? ", and approval ends this conversation" : ""}. New work for the task withdraws the request.\n`,
		);
		return;
	}
	if (wait.kind === "status") return reportApprovalStatus(spec, wait.status, wait.timedOut, ownSession, codexStopHook);
	if (wait.kind === "unreachable") {
		if (wait.timedOut) {
			exitError("Timed out waiting for the user's decision", `The approval dialog may still be open in the app — ${ownSession ? spec.lateOwn : spec.lateOther}`);
		}
		exitError(
			"The approval request's outcome is unknown",
			"The connection to the app dropped mid-wait and the app could not be reached again to ask where the request stands.\n" +
			"Nothing here says whether it was answered. Check `dev3 task show` for the task's status before asking again — a new request opens a new dialog.",
			CLI_EXIT_CODE_APPROVAL_OUTCOME_UNKNOWN,
		);
	}

	const resp = wait.resp;
	if (!resp.ok && resp.reason === CLI_FAILURE_WORKTREE_HALF_REMOVED) {
		exitError(resp.error || spec.failed, "The user approved, but the task did not move: only its cleanup is left, and it is still in its column.\nRun the same `dev3 task move` again to finish removing the folder.", CLI_EXIT_CODE_WORKTREE_HALF_REMOVED);
	}
	if (!resp.ok && resp.reason === CLI_FAILURE_COMPLETION_TOO_EARLY) {
		const [error, ...next] = resp.error!.split("\n");
		exitError(error, next.join("\n"), CLI_EXIT_CODE_COMPLETION_TOO_EARLY);
	}
	if (!resp.ok) exitError(resp.error || spec.failed);
	const result = resp.data as { approved: boolean; task?: Task; plainMove?: boolean; stale?: boolean; newWork?: boolean; taskStatus?: TaskStatus | null; keptBranches?: Array<{ name: string; reason: string }> };
	if (!result.approved) {
		if (result.newWork) reportWithdrawnApproval(spec);
		if (result.stale) return reportVoidedApproval(spec, result.taskStatus, codexStopHook);
		exitError(spec.declined, spec.declinedHint, spec.declinedCode);
	}
	if (result.plainMove) {
		process.stdout.write(`Task ${(result.task?.id ?? taskId).slice(0, 8)} moved to ${STATUS_LABELS[result.task?.status ?? "todo"] || "To Do"} — it owned no run, so nothing was reset.\n`);
		return;
	}
	if (codexStopHook) {
		process.stdout.write(CODEX_STOP_HOOK_SUCCESS_JSON);
		return;
	}
	reportApproved(spec, taskId, result.task, ownSession, context);
	for (const branch of result.keptBranches ?? []) {
		process.stdout.write(`Kept branch ${branch.name}: ${KEPT_BRANCH_REASON[branch.reason] ?? branch.reason}. The task's notes record it.\n`);
	}
}

/** `task move --status completed --force`: the caller decides, so nobody is asked and nothing blocks. */
async function completeWithoutApproval(
	taskId: string,
	args: ParsedArgs,
	socketPath: string,
	context: CliContext | null,
	codexStopHook: boolean,
): Promise<void> {
	const params: Record<string, unknown> = { taskId, force: true, ...currentSoundBatch() };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;
	// The app's toast names who completed the task: the user saw no dialog to tell them.
	if (context?.taskId) params.sourceTaskId = context.taskId;
	const spec = approvalSpecFor(COMPLETION_APPROVAL, projectId, taskId);

	const resp = await sendRequest(socketPath, spec.method, params, { timeoutMs: FORCED_COMPLETION_TIMEOUT_MS });
	if (!resp.ok) exitError(resp.error || "Failed to complete the task");
	if (codexStopHook) {
		process.stdout.write(CODEX_STOP_HOOK_SUCCESS_JSON);
		return;
	}
	const task = (resp.data as { task?: Task }).task;
	reportApproved(spec, taskId, task, targetsOwnSession(taskId, args, context), context, "Completed without asking (--force)");
}

const KEPT_BRANCH_REASON: Record<string, string> = {
	"not-owned": "dev3 did not create it for this task",
	"variant-unproven": "a variant branch dev3 cannot prove it created",
	"note-failed": "its recovery note could not be written",
	"delete-failed": "git refused to delete it",
};

const STALE_APPROVAL = "The request was voided before anyone answered it";

/** New work or a changed description withdrew the request: the agent does it first, then asks again. */
function reportWithdrawnApproval(spec: DestructiveApprovalSpec): never {
	exitError(
		"This task got new work or a changed description, so your completion request was withdrawn",
		"The task was not completed. Read any new message and the current description (`dev3 current`), do what they ask, and request completion again only when that is done.",
		spec.declinedCode,
	);
}

/**
 * The app voided the request because the task finished or vanished by another
 * path. Already in the status the agent asked for (the board, a merged PR) is
 * success, exit 0 — the outcome it wanted, reached without a second click.
 * Anything else is the kind's decline code with the voided wording.
 */
function reportVoidedApproval(
	spec: DestructiveApprovalSpec,
	taskStatus: TaskStatus | null | undefined,
	codexStopHook: boolean,
): void {
	// A voided reset never counts: its target `todo` is where every reset lands.
	if (spec.kind !== "reset" && taskStatus === DESTRUCTIVE_APPROVAL_TARGET[spec.kind]) {
		if (codexStopHook) {
			process.stdout.write(CODEX_STOP_HOOK_SUCCESS_JSON);
			return;
		}
		process.stdout.write(
			`The task is already ${spec.label} — it got there another way (the board, a merged PR) before anyone answered, so the dialog closed itself.\n`,
		);
		return;
	}
	if (taskStatus === null) {
		exitError(STALE_APPROVAL, `The task was deleted before the ${spec.label} request was answered, so this request did nothing.`, spec.declinedCode);
	}
	exitError(STALE_APPROVAL, staleApprovalHint(spec), spec.declinedCode);
}

/**
 * Voided = the run the request was about ended first (completed, cancelled or
 * reset elsewhere). Whatever ended it may have removed the worktree — this
 * request did nothing, but "nothing was deleted" would be a claim it cannot make.
 */
function staleApprovalHint(spec: DestructiveApprovalSpec): string {
	return `The task's run ended before the ${spec.label} request was answered, so this request did nothing.\n`
		+ "What ended the run (a completion, cancellation or reset) may have removed its worktree. Check `dev3 task show` before asking again.";
}

/**
 * `dev3 task create --scratch --run`: ask the user to spin up a throwaway peer
 * agent. Blocks on the same approval dialog as an agent-initiated launch; the
 * app discards the placeholder task if the user declines.
 */
async function createScratchAndRun(
	projectId: string,
	socketPath: string,
	context: CliContext | null,
	handoffNote?: string,
	suggestion?: { agentId: string; configId?: string },
	extra: Record<string, unknown> = {},
): Promise<void> {
	if (!context?.taskId) {
		exitUsage("Run this from inside a task worktree — the new scratch task reports back to yours.");
	}

	let resp: CliResponse;
	try {
		resp = await withWaitHeartbeat(sendRequest(socketPath, "task.createScratchAndRun", {
			projectId,
			sourceTaskId: context.taskId,
			...senderAgentParams(context),
			...(handoffNote ? { handoffNote } : {}),
			...suggestion,
			...extra,
		}, { timeoutMs: await launchAndPrepareTimeoutMs(socketPath) }));
	} catch (err) {
		if (isLaunchWaitTimeout(err)) {
			exitError("No answer to the scratch task request in time", await whyLaunchUnanswered(socketPath, (request) => request.requesterTaskId === context.taskId));
		}
		if (isConnectionLost(err)) exitLaunchCutOff();
		throw err;
	}
	if (!resp.ok) exitEpicRequestFailed(resp, "Failed to request a scratch task");
	if (!isLaunchApprovalOutcome(resp.data)) exitError("Unexpected response to the scratch launch request");
	reportLaunchOutcome(resp.data, false);
}

/** What the app returns once an agent-initiated launch went through the dialog. */
interface LaunchApprovalOutcome {
	approved: boolean;
	/** Voided: the target task was deleted or finished before anyone answered. */
	stale?: boolean;
	seq?: number;
	title?: string;
	/** Dependencies of the started task that were still open. */
	startedBlockedBy?: ResolvedDependency[];
	/** One entry per task that started, in variant order; length 1 for a plain launch. */
	launched?: Array<{ variantIndex: number | null; replyCommand: string; preparation?: LaunchPreparationOutcome }>;
}

function isLaunchApprovalOutcome(data: unknown): data is LaunchApprovalOutcome {
	return typeof data === "object" && data !== null && "approved" in data;
}

/**
 * True when this move is an agent asking to set a DIFFERENT task running — the
 * shape that detours through the approval dialog. A `seq:N` or id-prefix ref the
 * CLI cannot match against its own task counts as foreign: guessing "foreign"
 * only costs a longer socket timeout on a move that answers instantly anyway,
 * while guessing "own" would time the dialog out after 30 seconds.
 */
function movesForeignTaskIntoActiveColumn(
	taskRef: string,
	newStatus: string,
	context: CliContext | null,
): boolean {
	if (!context?.taskId) return false;
	if (!ACTIVE_STATUSES.includes(newStatus as TaskStatus)) return false;
	return taskRef !== context.taskId;
}

/** Print the result of an approved/declined launch, or exit with the decline code. */
function reportLaunchOutcome(outcome: LaunchApprovalOutcome, codexStopHook: boolean, bySender = false): void {
	if (!outcome.approved) {
		if (outcome.stale) {
			exitError(
				"The launch request was voided before anyone answered it",
				"The target task was deleted, completed or cancelled by another path, so its dialog closed and no agent was started.\nCheck `dev3 task show` before asking again.",
				CLI_EXIT_CODE_LAUNCH_DECLINED,
			);
		}
		exitError(
			"User declined the launch request",
			"The task stays where it was and no agent was started.\nAsk the user what they want to change before requesting it again.",
			CLI_EXIT_CODE_LAUNCH_DECLINED,
		);
	}
	if (codexStopHook) {
		process.stdout.write(CODEX_STOP_HOOK_SUCCESS_JSON);
		return;
	}
	const launched = outcome.launched ?? [];
	if (outcome.seq != null) warnStartedBlocked(outcome.seq, outcome.startedBlockedBy);
	exitOnFailedPreparation(outcome, launched);
	const fallback = `dev3 message --task seq:${outcome.seq} --subject "what this is about" "your message"`;
	if (launched.length > 1) {
		// The user turned one launch into a variant group. Every sibling shares
		// `seq:<N>`, so that handle is ambiguous and each address is per-task —
		// hand out all of them rather than picking one and looking like the only.
		const rows = launched
			.map((entry, i) => `  variant #${entry.variantIndex ?? i + 1}  ${entry.replyCommand}`)
			.join("\n");
		process.stdout.write(
			`User approved — ${formatTaskRef(outcome.seq!)} is starting as ${launched.length} variants: ${outcome.title ?? ""}\n` +
			`They all share ${formatTaskRef(outcome.seq!)}, so address each one by its own id:\n` +
			`${rows}\n` +
			"They are independent agents on the same prompt. Each knows you started it and reports back to this task.\n" +
			stillPreparingNote(outcome, launched),
		);
		return;
	}
	process.stdout.write(
		`User approved — task ${formatTaskRef(outcome.seq!)} is starting: ${outcome.title ?? ""}\n` +
		`Talk to it with: ${launched[0]?.replyCommand ?? fallback}\n` +
		(bySender
			? "It does not know who started it yet — your first --as-sender message tells it how to reply.\n"
			: "It knows you started it and will report back to this task.\n") +
		stillPreparingNote(outcome, launched),
	);
}

/** dev3 ended while the start waited: an approved one goes on by itself, so asking again would be a second ask. */
function exitLaunchCutOff(): never {
	exitError(
		"dev3 closed before it answered this start",
		"If the user had approved it, dev3 goes on with it when it opens again, asks about the rest of this command, and sends you a message with the outcome: do not ask again.\nWithout a message a few minutes after dev3 is back, look with `dev3 task show`: a task still in To Do was not approved yet.",
		CLI_EXIT_CODE_APP_NOT_RUNNING,
	);
}

function stillPreparingNote(outcome: LaunchApprovalOutcome, launched: NonNullable<LaunchApprovalOutcome["launched"]>): string {
	if (!launched.some((entry) => entry.preparation?.state === "still-preparing")) return "";
	return `It is still preparing (worktree/setup). If preparation fails it returns to To Do — check with \`dev3 task show --task seq:${outcome.seq}\`.\n`;
}

/**
 * An approved launch whose preparation failed started nothing, so it must not
 * print the "started" lines (2026-11-01 incident). Any failed variant fails the
 * command: the requester has to look before it relies on the group.
 */
function exitOnFailedPreparation(outcome: LaunchApprovalOutcome, launched: NonNullable<LaunchApprovalOutcome["launched"]>): void {
	const failed = launched.filter((entry) => entry.preparation?.state === "failed");
	if (failed.length === 0) return;
	const lines = failed.map((entry) => {
		const error = entry.preparation?.state === "failed" ? entry.preparation.error : "";
		return launched.length > 1 ? `variant #${entry.variantIndex ?? "?"}: ${error}` : error;
	});
	exitError(
		`User approved, but task ${formatTaskRef(outcome.seq!)} failed to prepare — no agent is running for it`,
		`${lines.join("\n")}\nThe task is back in To Do. Read the error before asking to start it again.`,
		CLI_EXIT_CODE_LAUNCH_PREPARATION_FAILED,
	);
}

async function moveTask(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	// `--tolerate-app-offline` only changes the app-offline exit code, which is
	// decided before dispatch (main.ts) — accepted and ignored here.
	rejectUnknownFlags(args, [
		"id", "task", "task-id", "project", "status", "if-status", "if-status-not", "handoff-file", "agent", "config", "as-sender", "reason", "user-asked", "force",
		CODEX_STOP_HOOK_FLAG.slice(2), TOLERATE_APP_OFFLINE_FLAG.slice(2), ...BULK_FLAGS, "json",
	]);
	const bulkRefs = await readBulkTaskRefs(args, undefined, implicitTaskRef(args, context, true));
	if (bulkRefs) return moveTasksInBulk(bulkRefs, args, socketPath, context);
	if ("json" in args.flags) exitUsage("--json applies to a bulk move (several --task ids); a single move prints one line.");
	// An external sender starting a task gets the launch dialog, like an agent does.
	const asSender = readSenderFlag(args, "as-sender", context);
	const taskId = resolveTaskId(args, context);
	if (!taskId) {
		exitUsage("Usage: dev3 task move <id|--task id|--task-id id|--id id> --status <status>");
	}

	const newStatus = args.flags.status;
	if (!newStatus) {
		exitUsage(`--status is required. Valid built-in: ${CLI_ALLOWED_STATUSES.join(", ")}; \`completed\` and \`cancelled\` (both ask the user for approval; \`todo\` asks too when it would reset a running task); or a custom column ID (see \`dev3 current\`)`);
	}
	// Non-built-in values may be custom column IDs — let the server validate

	// Before the completed/cancelled/todo detours, which would drop it silently.
	const suggestion = readLaunchSuggestion(args);
	if (suggestion && !movesForeignTaskIntoActiveColumn(taskId, newStatus, context)) {
		exitUsage("--agent/--config only apply when starting ANOTHER task: run from your worktree with --task <other> --status in-progress.");
	}

	if (asSender && !ACTIVE_STATUSES.includes(newStatus as TaskStatus)) {
		exitUsage("--as-sender only applies to starting a task: --status in-progress (or another active status).");
	}
	if (asSender && "handoff-file" in args.flags) {
		exitUsage("--handoff-file does not apply with --as-sender: a sender's launch gets no handoff note. Put your instructions in your first --as-sender message.");
	}

	const ifStatus = args.flags["if-status"];
	const ifStatusNot = args.flags["if-status-not"];
	const codexStopHook = args.flags[CODEX_STOP_HOOK_FLAG.slice(2)] === "true";

	// `completed` is not a direct move — it asks the user for approval in the
	// app and blocks until they answer (or the wait times out).
	const force = args.flags.force === "true";
	if (force && newStatus !== "completed") {
		exitUsage("--force only applies to --status completed: it completes the task without asking the user.");
	}
	if ("user-asked" in args.flags && newStatus !== "completed") {
		exitUsage("--user-asked only applies to --status completed: it quotes the words with which the user closed the task.");
	}
	if (force) return completeWithoutApproval(taskId, args, socketPath, context, codexStopHook);

	if (newStatus === "completed") {
		return requestDestructiveApproval(COMPLETION_APPROVAL, taskId, args, socketPath, context, codexStopHook);
	}

	// `cancelled` is the same deal, and the dialog behind it is deliberately a
	// red one: cancelling is an agent throwing its own task away, not reporting
	// it done.
	if (newStatus === "cancelled") {
		return requestDestructiveApproval(CANCELLATION_APPROVAL, taskId, args, socketPath, context, false);
	}

	// `todo` on a task with a run is a destructive reset, approved in the app by
	// the user whoever asks; on anything else the app answers with a plain move.
	if (newStatus === "todo") {
		if (ifStatus || ifStatusNot) {
			exitUsage("--if-status/--if-status-not cannot be combined with --status todo: moving a running task to To Do is a reset that the user approves in the app.");
		}
		return requestDestructiveApproval(RESET_APPROVAL, taskId, args, socketPath, context, false);
	}

	const params: Record<string, unknown> = { taskId, newStatus };
	if (ifStatus) params.ifStatus = ifStatus;
	if (ifStatusNot) params.ifStatusNot = ifStatusNot;
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;
	// Running inside a worktree means an agent is moving the card. The app needs
	// to know which one: moving somebody else's task into a running column is a
	// launch, and a launch needs the user's approval and agent pick.
	if (context?.taskId) params.sourceTaskId = context.taskId;
	// The launched task's first envelope replies to the agent asking, so it needs
	// to know which one that is.
	Object.assign(params, senderAgentParams(context));
	if (asSender) params.asSender = asSender;
	// Only used when this move turns out to be a launch; a same-task status move
	// carries it and the server ignores it.
	const handoffNote = readHandoffFile(args);
	if (handoffNote) params.handoffNote = handoffNote;
	if (suggestion) Object.assign(params, suggestion);
	Object.assign(params, readReasonFlag(args), currentQueuePosition(), currentSoundBatch());

	// The approval dialog can sit open for minutes, so a move that might turn
	// into one waits on the long timeout. A silent move still answers instantly.
	const method = asSender ? "task.moveAsSender" : "task.move";
	const resp = asSender || movesForeignTaskIntoActiveColumn(taskId, newStatus, context)
		? await withWaitHeartbeat(sendRequest(socketPath, method, params, { timeoutMs: await launchAndPrepareTimeoutMs(socketPath) }))
			.catch((err) => {
				if (isLaunchWaitTimeout(err)) return exitLaunchTimeout(socketPath, taskId, "launch");
				if (isConnectionLost(err)) return exitLaunchCutOff();
				throw err;
			})
		: await sendRequest(socketPath, method, params);
	if (!resp.ok) {
		exitOnSenderError(resp.error);
		// A draft was deliberately parked by the human — give it its own exit code
		// so an agent can tell "not ready yet" apart from a real failure.
		if (resp.error?.includes(DRAFT_TASK_ACTIVATION_ERROR)) {
			exitError(
				resp.error,
				"Ask the user to finish the draft's description and save it as a normal task before starting work.",
				CLI_EXIT_CODE_TASK_IS_DRAFT,
			);
		}
		exitError(resp.error || "Failed to move task");
	}

	// The server answered with an approval outcome, not a moved task: this move
	// was an agent-initiated launch and went through the dialog.
	if (isLaunchApprovalOutcome(resp.data)) {
		return reportLaunchOutcome(resp.data, codexStopHook, Boolean(asSender));
	}

	const task = resp.data as Task & { startedBlockedBy?: ResolvedDependency[] };
	warnStartedBlocked(task.seq, task.startedBlockedBy);
	if (codexStopHook) {
		// Codex Stop hooks may require a JSON object even on success.
		process.stdout.write(CODEX_STOP_HOOK_SUCCESS_JSON);
		return;
	}
	const displayStatus = task.customColumnId
		? `custom column ${task.customColumnId.slice(0, 8)}`
		: (STATUS_LABELS[task.status] || task.status);
	process.stdout.write(`Moved task ${task.id.slice(0, 8)} → ${displayStatus}\n`);
}

/**
 * `dev3 task open [<id>]` — bring the running app to the front on a task, the
 * CLI twin of clicking a `dev3://task/<id>` link (and it works on every OS,
 * because nothing here needs a registered URL scheme).
 */
async function openTask(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["id", "task", "task-id", "project"]);
	const taskId = resolveTaskId(args, context);
	if (!taskId) {
		exitUsage("Usage: dev3 task open <id|--task id|--task-id id|--id id> (or run inside a worktree)");
	}

	const params: Record<string, unknown> = { taskId };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;

	const resp = await sendRequest(socketPath, "task.open", params);
	if (!resp.ok) exitError(resp.error || "Failed to open the task");

	const data = resp.data as { taskId: string; delivered: boolean; reopened?: boolean };
	if (!data.delivered) {
		process.stdout.write("App is running but has no window to navigate — nothing was opened.\n");
		return;
	}
	process.stdout.write(
		data.reopened
			? `Opening a window on task ${data.taskId.slice(0, 8)}.\n`
			: `Opened task ${data.taskId.slice(0, 8)} in the app.\n`,
	);
}

interface TerminalBackendReport {
	taskId: string;
	backend: "tmux" | "native";
	explicit: boolean;
	liveBackend: "tmux" | "native" | null;
}

/**
 * Inspect or flip which backend runs this task's PRIMARY terminal (seq 1292).
 *
 * Read-only without `--to`. `--to native` is the deliberate, reversible opt-in
 * that makes the next launch of this task use the native terminal host; tmux
 * stays the default for every task that never runs this command. The switch is
 * refused while a terminal is still live, because live state is never migrated
 * between backends.
 */
async function taskTerminalBackend(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["id", "task", "task-id", "project", "to"]);
	const taskId = resolveTaskId(args, context);
	if (!taskId) {
		exitUsage("Usage: dev3 task terminal-backend <id|--task id> [--to tmux|native]");
	}

	const to = args.flags.to;
	if (to !== undefined && to !== "tmux" && to !== "native") {
		exitUsage(`--to must be tmux or native (got "${to}")`);
	}

	const params: Record<string, unknown> = { taskId };
	if (to !== undefined) params.to = to;
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;

	const resp = await sendRequest(socketPath, "task.terminalBackend", params);
	if (!resp.ok) exitError(resp.error || "Failed to read the task terminal backend");

	const report = resp.data as TerminalBackendReport;
	const source = report.explicit ? "explicit" : "default (unmarked task)";
	if (to === undefined) {
		printDetail([
			["Task", report.taskId.slice(0, 8)],
			["Terminal backend", `${report.backend} — ${source}`],
			["Live session", report.liveBackend ?? "none"],
		]);
		return;
	}
	process.stdout.write(
		`Task ${report.taskId.slice(0, 8)} terminal backend → ${report.backend}\n` +
			"Takes effect on the next launch of this task.\n",
	);
}

function formatFreed(bytes: number | null): string {
	if (!bytes) return "";
	const mb = bytes / (1024 * 1024);
	return mb >= 1024 ? `, about ${(mb / 1024).toFixed(1)} GB freed` : `, about ${Math.round(mb)} MB freed`;
}

/** Both commands block on the launch dialog when an agent asks, so a timeout is not a failure to retry blindly. */
async function sendSessionAction(socketPath: string, method: string, params: Record<string, unknown>, what: string): Promise<CliResponse> {
	try {
		return await withWaitHeartbeat(sendRequest(socketPath, method, params, { timeoutMs: await launchApprovalTimeoutMs(socketPath) }));
	} catch (err) {
		if (isLaunchWaitTimeout(err)) await exitLaunchTimeout(socketPath, String(params.taskId), what);
		throw err;
	}
}

/**
 * `--json=seq:12` leaves no
 * positional and the id falls back to the worktree's own task — the wrong
 * session gets hibernated or woken, silently.
 */
function rejectFlagValues(args: ParsedArgs, flags: readonly string[], usage: string): void {
	for (const flag of flags) {
		const value = args.flags[flag];
		if (value !== undefined && value !== "true") {
			exitUsage(`--${flag} takes no value (got "${value}"). Pass the id separately.\n${usage}`);
		}
	}
}

function sessionActionParams(args: ParsedArgs, context: CliContext | null, usage: string): Record<string, unknown> {
	const taskId = resolveTaskId(args, context);
	if (!taskId) exitUsage(usage);
	const params: Record<string, unknown> = { taskId };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;
	if (context?.taskId) params.sourceTaskId = context.taskId;
	return { ...params, ...readReasonFlag(args), ...currentApprovalBatch(), ...currentQueuePosition() };
}

/**
 * `dev3 task hibernate` — the session bar's Hibernate button. From inside a task
 * (an agent asking) it goes through the launch dialog with its countdown; a
 * person at a plain terminal hibernates directly.
 */
async function hibernateTaskCommand(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["id", "task", "task-id", "project", "json", "reason", ...BULK_FLAGS]);
	const usage = "Usage: dev3 task hibernate [<id>|--task <id>[,<id>...]|--tasks-from <file|->] [--reason <text>] [--dry-run] [--json]";
	rejectFlagValues(args, ["json", "dry-run"], usage);
	const bulkRefs = await readBulkTaskRefs(args, undefined, implicitTaskRef(args, context, true));
	if (bulkRefs) return sessionActionInBulk("task hibernate", "hibernate", bulkRefs, args, socketPath, context, hibernateTaskCommand);
	const json = "json" in args.flags;
	const params = sessionActionParams(args, context, usage);
	const ownSession = targetsOwnSession(String(params.taskId), args, context);
	if (params.sourceTaskId) {
		process.stderr.write(ownSession
			? "Requesting hibernation of THIS task — if it is running, the user approves it in the app, and that ends this session.\n"
			: "Requesting hibernation — if the task is running, the user approves it in the app first...\n");
	}
	const resp = await sendSessionAction(socketPath, "task.hibernate", params, "hibernation");
	if (!resp.ok) exitError(resp.error || "Failed to hibernate the task");
	const result = resp.data as CliHibernateOutcome;
	if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
	switch (result.outcome) {
		case "hibernated":
			if (!json) process.stdout.write(`Hibernated task ${formatTaskRef(result.seq)}${formatFreed(result.freedRssBytes)} — agent, terminal and dev server stopped; worktree kept. Wake it with dev3 task wake.\n`);
			return;
		case "nothing-to-free":
			return exitError(`Nothing to hibernate in task ${formatTaskRef(result.seq)}: ${result.message}`, undefined, CLI_EXIT_CODE_HIBERNATE_NOTHING_TO_FREE);
		case "declined":
			return exitError(result.stale ? "The target task's run ended before approval" : "User declined the hibernation", "Nothing was stopped.", CLI_EXIT_CODE_HIBERNATE_DECLINED);
	}
}

/** `dev3 task wake --resume|--shell` — the wake screen's two buttons. */
async function wakeTaskCommand(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["id", "task", "task-id", "project", "resume", "shell", "allow-agent-latest", "account", "json", "reason", ...BULK_FLAGS]);
	const usage = "Usage: dev3 task wake [<id>|--task <id>[,<id>...]|--tasks-from <file|->] --resume [--allow-agent-latest] [--account <id|system>] | --shell [--reason <text>] [--dry-run] [--json]\n(a dev3 task takes neither --resume nor --shell)";
	rejectFlagValues(args, ["resume", "shell", "allow-agent-latest", "json", "dry-run"], usage);
	const bulkRefs = await readBulkTaskRefs(args, undefined, implicitTaskRef(args, context, true));
	if (bulkRefs) return sessionActionInBulk("task wake", "wake", bulkRefs, args, socketPath, context, wakeTaskCommand);
	const resume = "resume" in args.flags;
	const shell = "shell" in args.flags;
	if (resume && shell) exitUsage(`Pass only one of --resume or --shell.\n${usage}`);
	if (shell && "allow-agent-latest" in args.flags) exitUsage("--allow-agent-latest only applies to --resume.");
	if (shell && "account" in args.flags) exitUsage("--account only applies to --resume.");
	const json = "json" in args.flags;
	const params = sessionActionParams(args, context, usage);
	if (resume || shell) params.mode = resume ? "resume" : "shell";
	if (resume) params.allowAgentLatest = "allow-agent-latest" in args.flags;
	const accountId = resume ? parseResumeAccountFlag(args) : undefined;
	if (accountId !== undefined) params.accountId = accountId;
	const resp = await sendSessionAction(socketPath, "task.wake", params, "wake");
	if (!resp.ok && resp.error === WAKE_MODE_REQUIRED_ERROR) exitUsage(`${resp.error}\n${usage}`);
	if (!resp.ok) exitError(resp.error || "Failed to wake the task");
	const result = resp.data as CliWakeOutcome;
	if (result.outcome === "resume") return reportResumeOutcome(result.resume, json);
	if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
	switch (result.outcome) {
		case "woke-dev3":
			if (!json) process.stdout.write(`Woke task ${formatTaskRef(result.seq)}; its agent now answers what waited in its inbox.\n`);
			return;
		case "woke-shell":
			if (!json) process.stdout.write(`Woke task ${formatTaskRef(result.seq)} with a plain shell (${result.backend}); the agent was not started and its saved conversation is kept.\n`);
			return;
		case "not-hibernated":
			return exitError(`Task ${formatTaskRef(result.seq)} is not hibernated — nothing to wake`, "A task whose terminal died without hibernating is brought back with dev3 agent resume.", CLI_EXIT_CODE_TASK_NOT_HIBERNATED);
		case "declined":
			return exitError(result.stale ? "The target task's run ended before approval" : "User declined the wake request", "Nothing was woken.", CLI_EXIT_CODE_LAUNCH_DECLINED);
	}
}

/** Starting or waking an agent is never bundled: one ordinary dialog per task, so each gets its own pick and the user's pace. */
const ONE_BY_ONE_NOTICE = (verb: "start" | "wake", count: number) =>
	`Asking the user to ${verb} ${count} tasks one at a time: each opens its own dialog in the dev-3.0 app (agent and account picked there). The next one opens once the previous is declined, or approved and ${verb === "start" ? "its task has started (worktree prepared)" : "woken"}. A declined task is skipped and the rest go on. Each result prints as it settles and the summary at the end; this can take a long time, so run it in the background.`;
const ONE_BY_ONE_DRY_RUN = "asks the user in its own dialog, one task at a time";

/** What one bulk `task move` does to a task, for `--dry-run`. */
const BULK_MOVE_ASKS: Record<string, string> = {
	completed: "asks the user (one batch dialog)",
	cancelled: "asks the user (one batch dialog)",
	todo: "asks the user when it would reset a running task (one batch dialog)",
};

/**
 * `dev3 task move --task a,b,c --status <s>`: the single move once per task.
 * Completions, cancels and resets run at once, so their requests share one dialog.
 * Starts ask one at a time, each in its own launch dialog with its own agent pick.
 */
async function moveTasksInBulk(refs: string[], args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<never> {
	const status = args.flags.status;
	if (!status || status === "true") exitUsage("--status is required.");
	if (CODEX_STOP_HOOK_FLAG.slice(2) in args.flags) exitUsage(`${CODEX_STOP_HOOK_FLAG} is for a hook's own task, never a bulk move.`);
	if ("as-sender" in args.flags) exitUsage("--as-sender takes one task at a time.");
	const force = args.flags.force === "true";
	const activation = ACTIVE_STATUSES.includes(status as TaskStatus);
	const startsAgents = !force && activation && !!context?.taskId;
	const label = STATUS_LABELS[status as TaskStatus] || `custom column ${status.slice(0, 8)}`;
	if (status in BULK_MOVE_ASKS) await refuseCallerInBulk(`task move --status ${status}`, refs, args, socketPath, context);
	return runBulk({
		command: "task move",
		args, refs,
		positionalIsId: true,
		approval: force ? undefined : status in BULK_MOVE_ASKS ? "batch" : startsAgents ? "one-by-one" : undefined,
		approvalNotice: startsAgents
			? ONE_BY_ONE_NOTICE("start", refs.length)
			: isDev3Conversation(senderAgentParams(context))
			? `Asking the user about ${refs.length} tasks in one dialog. Each task still gets its own checks, below; the answers come in one message.`
			: `Asking the user about ${refs.length} tasks in one dialog in the dev-3.0 app (up to 10 minutes). Each task still gets its own checks; the results print when every task is settled.`,
		run: (rowArgs) => moveTask(rowArgs, socketPath, context),
		resolve: dryRunResolver(socketPath, args, context),
		describe: (task) => `would move ${describeDryRunTask(task)} → ${label}${force ? " without asking (--force)" : BULK_MOVE_ASKS[status] ? ` — ${BULK_MOVE_ASKS[status]}` : startsAgents ? ` — ${ONE_BY_ONE_DRY_RUN}` : ""}`,
	});
}

/** A bulk call that would end the calling task's own session is refused before any row runs. */
async function refuseCallerInBulk(command: string, refs: string[], args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	if (refs.length < 2) return;
	const own = await findCallerAmong(socketPath, args, context, refs);
	if (!own) return;
	exitUsage(`dev3 ${command} with several tasks cannot include this task itself (${formatTaskRef(own.seq)}): approving it would end this session before the other results print. Leave it out, then run the single command for it last.`);
}

/**
 * `dev3 task hibernate|wake --task a,b,c`. From inside a task each may ask the user:
 * hibernates share one dialog, wakes ask one at a time (a resume picks its account).
 */
async function sessionActionInBulk(
	command: string,
	verb: "hibernate" | "wake",
	refs: string[],
	args: ParsedArgs,
	socketPath: string,
	context: CliContext | null,
	single: (args: ParsedArgs, socketPath: string, context: CliContext | null) => Promise<void>,
): Promise<never> {
	if (verb === "hibernate") await refuseCallerInBulk(command, refs, args, socketPath, context);
	return runBulk({
		command,
		args, refs,
		positionalIsId: true,
		rowJson: true,
		approval: !context?.taskId ? undefined : verb === "hibernate" ? "batch" : "one-by-one",
		approvalNotice: verb === "hibernate"
			? `Asking the user about ${refs.length} tasks in one dialog in the dev-3.0 app (a task that is not running is refused without asking).`
			: ONE_BY_ONE_NOTICE("wake", refs.length),
		run: (rowArgs) => single(rowArgs, socketPath, context),
		resolve: dryRunResolver(socketPath, args, context),
		describe: (task) => `would ${verb} ${describeDryRunTask(task)}${!context?.taskId ? "" : verb === "hibernate" ? " — asks the user when the task is running (one batch dialog)" : ` — ${ONE_BY_ONE_DRY_RUN}`}`,
	});
}

/** Per-task text has no meaning across many tasks, and --force overrides a user-edited title. */
const BULK_UPDATE_REFUSED = ["title", "description", "force", "print-role", "branch", "no-branch"] as const;

/** `dev3 task update --task a,b,c --manual-completion on` and the other shared fields. */
async function updateTasksInBulk(refs: string[], args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<never> {
	const refused = BULK_UPDATE_REFUSED.filter((flag) => flag in args.flags);
	if (refused.length) exitUsage(`--${refused.join(", --")} cannot be applied to several tasks at once: update them one by one.`);
	const changes = Object.keys(args.flags).filter((key) => !["task", "task-id", "id", "project", "json", ...BULK_FLAGS].includes(key));
	if (changes.length === 0) exitUsage("Nothing to update: pass a field such as --manual-completion on|off or --priority P0..P4.");
	return runBulk({
		command: "task update",
		args, refs,
		positionalIsId: true,
		run: (rowArgs) => updateTask(rowArgs, socketPath, context),
		resolve: dryRunResolver(socketPath, args, context),
		describe: (task) => `would update ${describeDryRunTask(task)}: ${changes.map((key) => `--${key}${args.flags[key] === "true" ? "" : ` ${args.flags[key]}`}`).join(" ")}`,
	});
}

export async function handleTask(
	subcommand: string | undefined,
	args: ParsedArgs,
	socketPath: string,
	context: CliContext | null,
): Promise<void> {
	switch (subcommand) {
		case "show":
			return showTask(args, socketPath, context);
		case "create":
			return createTask(args, socketPath, context);
		case "update":
			return updateTask(args, socketPath, context);
		case "move":
			return moveTask(args, socketPath, context);
		case "open":
			return openTask(args, socketPath, context);
		case "terminal-backend":
			return taskTerminalBackend(args, socketPath, context);
		case "hibernate":
			return hibernateTaskCommand(args, socketPath, context);
		case "wake":
			return wakeTaskCommand(args, socketPath, context);
		case "watch":
			return handleTaskWatch(args, socketPath, context);
		case "list":
			// Alias: the enumerate command lives under the plural `tasks list`.
			// `task list` is a natural mistype, so forward it transparently.
			return handleTasks(subcommand, args, socketPath, context);
		default:
			exitUsage(
				`Unknown subcommand: task ${subcommand || "(none)"}` +
				"\nAvailable: task show, task create, task update, task move, task open, task terminal-backend, task hibernate, task wake, task watch",
			);
	}
}
