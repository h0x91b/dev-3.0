import { DEV3_REPO_CONFIG_KEYS, getTaskTitle, repoConfigEnabled, taskSeqLabel } from "../../shared/types";
import { commandLines, type NamedCommand } from "../../shared/named-command";
import { isProcessAlive } from "../remote-state";
import * as data from "../data";
import { loadSpacesFile } from "../spaces-data";
import { getPushMessage, getPushMessageLocal } from "../rpc-handlers";
import { getDevServerStatus, runDevServer, stopDevServer, restartDevServer } from "../rpc-handlers/tmux-pty";
import { NATIVE_PROMPT_DELIVERY_METHOD, deliverNativePromptAsOwner } from "../agent-prompt-native";
import { NATIVE_PANE_INPUT_METHOD, runNativePaneInputAsOwner } from "../pane-input-native";
import type { PaneInputProgram } from "../../shared/pane-input";
import { clearProjectFoldersCache } from "../project-folders";
import * as repoConfig from "../repo-config";
import { assertWriteStaysInside } from "../confined-write";
import { projectConfigDir } from "../project-config-dir";
import { TRUSTED_LAYERS_ONLY_CONFIG_KEYS, getFieldSpec, resolveConfigPath } from "../../shared/config-schema";
import type { Project, Task } from "../../shared/types";
import { LAUNCH_ACTIVATE_METHOD, handleLaunchActivate } from "../launch-handoff";
import { log, type Handler } from "./shared";
import { readEnvParam, readServerParams, resolveTaskFromParams } from "./task-resolution";
import { OWN_AGENT_FULL_NAME } from "../../shared/own-agent-name";

export const systemHandlers: Record<string, Handler> = {
	// A second Linux desktop launch asking this instance to show a window instead.
	[LAUNCH_ACTIVATE_METHOD]: async (params) => handleLaunchActivate(params),

	// Cross-instance notification: another dev-3.0 instance changed data.
	// Re-read from disk and push to local renderer only (no re-broadcast).
	"_notify": async (params) => {
		const event = params.event as string;
		const projectId = params.projectId as string;
		const taskId = params.taskId as string | undefined;
		const localPush = getPushMessageLocal();
		if (!localPush) return {};

		try {
			if (event === "taskUpdated" && projectId && taskId) {
				const project = await data.getProject(projectId);
				const tasks = await data.loadTasks(project);
				const task = tasks.find((t) => t.id === taskId);
				if (task) localPush("taskUpdated", { projectId, task });
			} else if (event === "taskRemoved" && projectId && taskId) {
				// Another instance moved/deleted a task out of this project — drop it
				// from the local board. No disk read: the task is already gone there.
				localPush("taskRemoved", { projectId, taskId });
			} else if (event === "projectUpdated" && projectId) {
				const project = await data.getProject(projectId);
				localPush("projectUpdated", { project });
			} else if (event === "projectAdded" && projectId) {
				const project = await data.getProject(projectId);
				localPush("projectAdded", { project });
			} else if (event === "agentMessageLogChanged" && projectId) {
				localPush("agentMessageLogChanged", { projectId });
			} else if (event === "spacesUpdated") {
				// Re-read locally: the identity-checked cache sees the peer's write.
				const file = await loadSpacesFile();
				localPush("spacesUpdated", { file });
			}
		} catch (err) {
			log.debug("_notify handler error (non-fatal)", { event, error: String(err) });
		}
		return {};
	},

	// Owner-routed half of native prompt delivery: another dev-3.0 instance
	// resolved US as the holder of this pane's writer lease and handed over the
	// whole delivery. Performs it here, exactly once, and never forwards again
	// (see agent-prompt-native.ts) — a stale owner answer cannot start a hop loop.
	[NATIVE_PROMPT_DELIVERY_METHOD]: async (params) => {
		const delivered = await deliverNativePromptAsOwner({
			taskId: (params.taskId as string) ?? "",
			paneId: (params.paneId as string) ?? "",
			text: ((params.text as string) ?? "").toString(),
			hold: params.hold === true,
		});
		return { delivered };
	},

	// Owner-routed half of native pane input: same hop and dead-end rule as the prompt
	// delivery above, plus two of its own — the owner deduplicates by delivery id and
	// never claims a lease. The whole typed outcome is the reply.
	[NATIVE_PANE_INPUT_METHOD]: async (params) =>
		runNativePaneInputAsOwner(params as unknown as PaneInputProgram),

	"devServer.start": async (params) => {
		const { project, task } = await resolveTaskFromParams(params);
		return runDevServer({
			taskId: task.id,
			projectId: project.id,
			env: readEnvParam(params),
			// Validated by the handler: it is also reachable from the renderer.
			args: params.args as string[] | undefined,
			...readServerParams(params),
		});
	},

	"devServer.stop": async (params) => {
		const { project, task } = await resolveTaskFromParams(params);
		return stopDevServer({ taskId: task.id, projectId: project.id, ...readServerParams(params) });
	},

	"devServer.restart": async (params) => {
		const { project, task } = await resolveTaskFromParams(params);
		return restartDevServer({
			taskId: task.id,
			projectId: project.id,
			env: readEnvParam(params),
			// Validated by the handler: it is also reachable from the renderer.
			args: params.args as string[] | undefined,
			...readServerParams(params),
		});
	},

	"devServer.status": async (params) => {
		const { project, task } = await resolveTaskFromParams(params);
		return getDevServerStatus({ taskId: task.id, projectId: project.id });
	},

	"config.export": async (params) => {
		const projectId = params.projectId as string;
		if (!projectId) throw new Error("projectId is required");
		const project = await data.getProject(projectId);
		const configPath = await projectConfigDir(project, (params.worktreePath as string | undefined) || undefined);
		// migrateProjectConfig is a no-op while repo config is off, so exporting
		// would report a path it never wrote. Say why instead.
		if (!repoConfigEnabled(project)) {
			throw new Error("Repository dev3 configuration is disabled for this project — enable \"Use repository dev3 configuration\" in Project Settings first.");
		}
		await repoConfig.migrateProjectConfig(project, configPath);
		return { path: `${configPath}/.dev3/config.json` };
	},

	"config.show": async (params) => {
		const { project, worktreePath, foreignCode } = await configTarget(params);
		// The same cascade a task launch uses: worktree files, then the main
		// checkout's, then projects.json, then defaults.
		const resolved = await repoConfig.resolveOperationalProjectConfig(project, worktreePath, { foreignCode });
		const layers = repoConfig.listConfigLayers(project, worktreePath, { foreignCode });
		const { sources, envSources } = repoConfig.resolveLayeredProvenance(resolved, project, layers);
		const configPath = worktreePath || project.path;
		return {
			// `null`, not `undefined`, for unset keys: JSON.stringify drops
			// `undefined`, which would hide a settable key from `dev3 config show`.
			settings: Object.fromEntries(
				DEV3_REPO_CONFIG_KEYS.map((key) => [key, (resolved as any)[key] ?? null]),
			),
			sources,
			envSources,
			layers: layers.map(({ id, path, exists, trusted }) => ({ id, path, exists, trusted })),
			hasRepoConfig: repoConfig.hasRepoConfig(configPath),
			// The file may exist and still be irrelevant — say so rather than
			// letting "exists" imply its values are in the table above.
			repoConfigIgnored: !repoConfigEnabled(project),
		};
	},

	"config.set": async (params) => editConfigKey(params, "set"),
	"config.unset": async (params) => editConfigKey(params, "unset"),

	// Mint a fresh access URL (with a one-time QR token) for a running headless
	// server. The JWT secret lives only in this process, so a detached
	// `dev3 remote url` can't mint a token itself — it asks us over this socket.
	// Only meaningful in headless mode; a GUI instance has no remote-access
	// server bound, so serverPort is 0 and we say so plainly.
	//
	// The remote-access-server / cloudflare-tunnel modules pull in the electrobun
	// platform shim, so we import them LAZILY here: a static import would drag
	// electrobun into every unit test that merely imports this socket server.
	"remote.accessUrl": async () => {
		const { getAccessUrl, getServerPort, getStaticCode, getSignInLink } = await import("../remote-access-server");
		const { getTunnelUrl } = await import("../cloudflare-tunnel");
		if (getServerPort() === 0) {
			throw new Error("Remote access server is not running in this instance (start it with `dev3 remote`).");
		}
		return {
			url: await getAccessUrl(),
			tunnelUrl: getTunnelUrl(),
			port: getServerPort(),
			staticCode: getStaticCode(),
			signInLink: await getSignInLink(),
		};
	},

	// `dev3 update` on a box with a running headless server DELEGATES here rather
	// than updating the files itself, and that is the whole point: only this process
	// can hand its port and its live cloudflared to the successor. A separate CLI
	// process doing the swap would leave this server running an install that is no
	// longer on disk, and the next restart would change the public URL.
	"remote.selfUpdate": async (params) => {
		const { runSelfUpdate } = await import("../self-update");
		const { loadSettings } = await import("../settings");
		const channel = (await loadSettings()).updateChannel;
		const dryRun = Boolean((params as { dryRun?: boolean } | undefined)?.dryRun);
		if (dryRun) {
			const { buildPlan } = await import("../self-update");
			const { install, plan, runningVersion, summary } = await buildPlan(channel);
			return {
				ok: plan.kind !== "refused",
				restarting: false,
				message: summary,
				install,
				kind: plan.kind,
				runningVersion,
				// The OFFERED build, so `dev3 update --check` can print it without planning
				// a second time in a process whose install method is a different one.
				version: plan.kind === "brew" || plan.kind === "tarball" ? plan.version : null,
				channel,
			};
		}
		// The server's own restart: it waits for dev3 Agent work like every other one, and runs by itself after it.
		const { restartWhenIdle } = await import("../restart-gate");
		const outcome = await restartWhenIdle("update-cli", () => runSelfUpdate({ channel, restart: true }), undefined, (params as { now?: boolean } | undefined)?.now === true ? { cutCommands: "all" } : {});
		if ("result" in outcome) return outcome.result;
		return { ok: true, restarting: false, waiting: outcome.waiting, message: deferredUpdateMessage({ ...outcome, running: outcome.commands > 0 ? await namedCommands() : [] }) };
	},

	// What `dev3 remote stop` and `restart` name before they end the server.
	"remote.restartCommands": async () => ({ commands: await namedCommands() }),

	// Stops this server once its commands are done, for the CLI that asks and only while that CLI lives: Ctrl-C there
	// calls it off, and a `restart` that died never leaves the machine without a server.
	"remote.stopWhenDone": async (params) => {
		const { cliPid } = params as { cliPid?: number };
		if (process.env.DEV3_HEADLESS !== "1" || typeof cliPid !== "number" || !Number.isInteger(cliPid) || cliPid < 2) throw new Error("Only a dev3 remote server can be stopped this way.");
		const { quitWhenIdle } = await import("../quit-request");
		const { restartGate } = await import("../restart-gate");
		const since = () => { const state = restartGate.state(); return state.source === "quit" && state.phase === "waiting" ? state.since : null; };
		let stopping = false;
		await quitWhenIdle(() => {
			stopping = true;
			process.kill(process.pid, "SIGTERM");
		});
		const asked = since();
		const watch = setInterval(() => {
			if (stopping || asked === null || since() !== asked) return clearInterval(watch);
			if (isProcessAlive(cliPid)) return;
			clearInterval(watch);
			restartGate.cancel();
		}, 1_000);
		return {};
	},

	// Where that wait stands; `waiting: false` with the server alive means it was called off in the app.
	"remote.stopWait": async () => {
		const { restartGate } = await import("../restart-gate");
		const { source, phase } = restartGate.state();
		return { waiting: source === "quit" && phase !== "idle", commands: await namedCommands() };
	},
};

/** The commands that would be cut off, with their tasks, for a terminal: the user's own machine, so nothing is masked. */
async function namedCommands(): Promise<NamedCommand[]> {
	const { restartCommands } = await import("../rpc-handlers/harness-conversation");
	return Promise.all(restartCommands().commands.map(async ({ name, projectId, taskId, elapsedMs }) => {
		const task = await data.getProject(projectId).then((project) => data.getTask(project, taskId)).catch(() => null);
		return { name, elapsedMs, task: task ? `#${taskSeqLabel(task)} ${getTaskTitle(task)}` : null };
	}));
}

/** What `dev3 update` prints when the server's restart does not run at once, by what holds it. */
export function deferredUpdateMessage({ waiting, drafts, typing, underWay, running = [] }: { waiting: number; drafts: number; typing: boolean; underWay: boolean; running?: NamedCommand[] }): string {
	if (underWay) return "The update is under way: the server restarts by itself in a moment.";
	const after = "each pauses after its current step and nothing new starts. It installs and the server restarts by itself once they paused, nobody has typed in the app for 30 seconds and all unsent text is saved. They go on after the restart. Cancel the wait from the Update chip in the app.";
	if (running.length > 0) {
		return `The update waits for ${running.length === 1 ? "1 background command" : `${running.length} background commands`} that a restart would cut off:\n${commandLines(running)}\nIt installs and the server restarts by itself once they are done, and the agents work on until then. To cut them off instead: dev3 update --now. Cancel the wait from the Update chip in the app.`;
	}
	if (waiting > 0) {
		const what = waiting === 1 ? `1 conversation with ${OWN_AGENT_FULL_NAME.en}, is` : `${waiting} conversations with ${OWN_AGENT_FULL_NAME.en}, are`;
		return `${what} still working, so the update waits instead of cutting their turns off: ${after}`;
	}
	if (drafts > 0) {
		const where = drafts === 1 ? "1 window or tab" : `${drafts} windows or tabs`;
		return `Unsent text in ${where} is not saved yet, so the update waits: it installs and the server restarts by itself once that text is saved, sent or cleared. The Update chip in the app can restart anyway, after asking, or cancel the wait.`;
	}
	if (typing) return "Someone is typing in the app, so the update waits: the server restarts by itself after 30 seconds without typing. Cancel the wait from the Update chip in the app.";
	return "The update waits: the server restarts by itself shortly. Cancel the wait from the Update chip in the app.";
}

/** Project, worktree and trust of the checkout a `dev3 config` call targets. */
async function configTarget(params: Record<string, unknown>): Promise<{ project: Project; worktreePath?: string; foreignCode: boolean }> {
	const projectId = params.projectId as string;
	if (!projectId) throw new Error("projectId is required");
	const project = await data.getProject(projectId);
	if (project.kind === "virtual") throw new Error("Operations boards have no .dev3 config files.");
	const requested = (params.worktreePath as string | undefined) || undefined;
	const tasks = await data.loadTasks(project).catch(() => [] as Task[]);
	const worktreePath = requested ? await projectConfigDir(project, requested, tasks) : undefined;
	// An unknown task's worktree is treated as the user's own, like a launch would.
	const foreignCode = typeof params.taskId === "string" && params.taskId !== ""
		&& tasks.find((t) => t.id === params.taskId)?.foreignCode === true;
	return { project, worktreePath, foreignCode };
}

/**
 * `dev3 config set|unset`: one key (or `key.entry`) in one file. `local`
 * picks config.local.json; `main` picks the project root instead of the task
 * worktree. The CLI has already parsed the value against the schema; the
 * whole file is validated again here before anything is written.
 */
async function editConfigKey(params: Record<string, unknown>, mode: "set" | "unset") {
	const { project, worktreePath, foreignCode } = await configTarget(params);
	if (!repoConfigEnabled(project)) {
		throw new Error("Repository dev3 configuration is disabled for this project — enable \"Use repository dev3 configuration\" in Project Settings first.");
	}
	const { key, sub } = resolveConfigPath(String(params.key ?? ""));
	const local = params.local === true;
	const base = params.main === true || !worktreePath ? project.path : worktreePath;
	// A reviewed branch must not reach the trusted checkout's commands through its agent.
	if (foreignCode && base !== worktreePath && TRUSTED_LAYERS_ONLY_CONFIG_KEYS.has(key)) {
		const reach = getFieldSpec(key).executes ? "can run code" : "copies files into every worktree";
		throw new Error(`${key} ${reach}, and this task holds foreign code: set it from the project's own checkout or Project Settings, not from this worktree.`);
	}
	const file = repoConfig.configFilePath(base, local);
	assertWriteStaysInside(base, file);
	let edit: { previous: unknown; value: unknown };
	try {
		edit = repoConfig.editConfigFile(file, key, sub, mode === "set" ? params.value : undefined);
	} catch (err) {
		if (err instanceof repoConfig.ConfigEditError) throw new Error(err.message);
		throw err;
	}
	if (local) await repoConfig.ensureGitignore(base);
	clearProjectFoldersCache(project.id);
	const layers = repoConfig.listConfigLayers(project, worktreePath, { foreignCode });
	const { shadowedBy, ignoredAsForeign } = repoConfig.describeEditReach(layers, file, key, sub);
	getPushMessage()?.("projectUpdated", { project: await repoConfig.resolveProjectConfig(project) });
	return { file, ...edit, shadowedBy, ignoredAsForeign };
}
