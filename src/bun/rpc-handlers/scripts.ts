import type {
	ScriptPlacement,
	ScriptRunner,
	ScriptSource,
	WorktreeScripts,
} from "../../shared/types";
import {
	SCRIPT_PLACEMENTS,
	SCRIPT_RUNNERS,
	SCRIPT_SOURCES,
	scriptStorageKey,
} from "../../shared/types";
import * as data from "../data";
import { DEFAULT_TMUX_SOCKET } from "../tmux";
import { parsePackageScripts } from "../package-scripts";
import { parseMakefile } from "../makefile";
import { runScript as runScriptInTmux } from "../script-runner";
import { assertTaskWorkspacePresent } from "../task-workspace-guard";
import { getPushMessage, log } from "./shared-pure";
import type { Project, Task } from "../../shared/types";
import type { Dev3RunKind, Dev3RunLog, Dev3RunLogCursor, Dev3RunView } from "../../shared/dev3-task-runs";
import { isDev3Variant } from "../../shared/dev3-agent";
import * as git from "../git";
import { resolveRunnerCommand } from "../package-scripts";
import { resolveMakeCommand } from "../makefile";
import { dev3TaskEnv } from "../harness-task-env";
import { dev3ScriptLogPath, listDev3Runs, readDev3RunLog, startDev3Run, stopDev3Run } from "../dev3-task-runs";

async function parseRunnableScriptsHandler(params: {
	taskId: string;
	projectId: string;
}): Promise<WorktreeScripts> {
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	return {
		package: parsePackageScripts(task.worktreePath),
		makefile: parseMakefile(task.worktreePath),
	};
}

function isValidPlacement(p: unknown): p is ScriptPlacement {
	return typeof p === "string" && (SCRIPT_PLACEMENTS as readonly string[]).includes(p);
}

function isValidRunner(r: unknown): r is ScriptRunner {
	return typeof r === "string" && (SCRIPT_RUNNERS as readonly string[]).includes(r);
}

function isValidSource(s: unknown): s is ScriptSource {
	return typeof s === "string" && (SCRIPT_SOURCES as readonly string[]).includes(s);
}

async function runScriptHandler(params: {
	taskId: string;
	projectId: string;
	scriptName: string;
	placement: ScriptPlacement;
	source: ScriptSource;
	runner?: ScriptRunner;
}): Promise<{ ok: true }> {
	const source: ScriptSource = isValidSource(params.source) ? params.source : "package";
	log.info("→ runScript", {
		taskId: params.taskId.slice(0, 8),
		scriptName: params.scriptName,
		source,
		placement: params.placement,
	});
	if (!isValidPlacement(params.placement)) {
		throw new Error(`invalid placement: ${params.placement}`);
	}
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	if (!task.worktreePath) throw new Error("Task has no worktree");
	assertTaskWorkspacePresent(project, task.worktreePath, task);

	let runner: ScriptRunner = "npm";
	if (source === "make") {
		const mk = parseMakefile(task.worktreePath);
		if (!mk.targets.some((t) => t.name === params.scriptName)) {
			throw new Error(`Make target not found: ${params.scriptName}`);
		}
	} else {
		const pkg = parsePackageScripts(task.worktreePath);
		if (!pkg.scripts.some((s) => s.name === params.scriptName)) {
			throw new Error(`Script not found: ${params.scriptName}`);
		}
		runner = isValidRunner(params.runner) ? params.runner : pkg.runner;
	}

	if (isDev3Variant(task)) {
		await runDev3Script(project, task, task.worktreePath, params.scriptName, source, runner);
	} else {
		await runScriptInTmux({
			taskId: task.id,
			worktreePath: task.worktreePath,
			scriptName: params.scriptName,
			source,
			runner,
			placement: params.placement,
			socket: task.tmuxSocket ?? DEFAULT_TMUX_SOCKET,
		});
	}

	const storageKey = scriptStorageKey(source, params.scriptName);
	const { task: updated } = await data.updateTaskWith(project, task.id, (t) => ({
		updates: {
			scriptLastRunAt: {
				...(t.scriptLastRunAt ?? {}),
				[storageKey]: new Date().toISOString(),
			},
			scriptLastPlacement: {
				...(t.scriptLastPlacement ?? {}),
				[storageKey]: params.placement,
			},
		},
		result: undefined,
	}));
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	return { ok: true };
}

/** A dev3 task has no pane for the script: it runs headless and its output goes to the task's Output tab. */
async function runDev3Script(project: Project, task: Task, worktreePath: string, scriptName: string, source: ScriptSource, runner: ScriptRunner): Promise<void> {
	const taskRoot = git.taskDir(project, task);
	// A make target and a package script may share a name; the run's name keeps them apart.
	const name = source === "make" ? `make ${scriptName}` : scriptName;
	await startDev3Run({
		taskRoot,
		kind: "script",
		name,
		command: source === "make" ? resolveMakeCommand(scriptName) : resolveRunnerCommand(runner, scriptName),
		cwd: worktreePath,
		env: await dev3TaskEnv(project, task, worktreePath, task.branchName),
		logPath: dev3ScriptLogPath(taskRoot, name),
	});
}

async function listDev3RunsHandler(params: { taskId: string; projectId: string }): Promise<Dev3RunView[]> {
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	if (!isDev3Variant(task)) return [];
	return listDev3Runs(git.taskDir(project, task));
}

function isRunKind(kind: unknown): kind is Dev3RunKind {
	return kind === "dev-server" || kind === "script";
}

async function readDev3RunLogHandler(params: { taskId: string; projectId: string; kind: Dev3RunKind; name: string; after: Dev3RunLogCursor | null; flood?: boolean }): Promise<Dev3RunLog> {
	if (!isRunKind(params.kind) || typeof params.name !== "string") throw new Error("invalid run");
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	const after = params.after && Number.isSafeInteger(params.after.offset) ? params.after : null;
	return readDev3RunLog(git.taskDir(project, task), params.kind, params.name, after, params.flood === true);
}

/** Stops a script run. A dev server is stopped through `stopDevServer`, which also waits for its ports. */
async function stopDev3ScriptHandler(params: { taskId: string; projectId: string; name: string }): Promise<{ stopped: boolean }> {
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	return { stopped: await stopDev3Run(git.taskDir(project, task), "script", params.name) };
}

export const scriptsHandlers = {
	parseRunnableScripts: parseRunnableScriptsHandler,
	runScript: runScriptHandler,
	listDev3Runs: listDev3RunsHandler,
	readDev3RunLog: readDev3RunLogHandler,
	stopDev3Script: stopDev3ScriptHandler,
};
