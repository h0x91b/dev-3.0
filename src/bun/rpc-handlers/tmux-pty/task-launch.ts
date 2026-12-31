import type { LaunchSource } from "../../../shared/telemetry-agent";
import { recordAgentLaunch } from "../../agent-launch-events";
import { forgetPaneExitState } from "../../extra-agent-exit-state";
import { assertTaskWorkspacePresent } from "../../task-workspace-guard";
import type { AgentFamily, CodingAgent, ColumnAgentConfig, PaneSessionEntry, PermissionMode, Project, Task } from "../../../shared/types";
import { ACTIVE_STATUSES, getPrimaryStopTarget, isCoordinatorTask, taskProtocolMode } from "../../../shared/types";
import { rootProjectFor } from "../../ops-worktree";
import { coordinatorLaunchDefault } from "../../../shared/coordinator-launch";
import * as data from "../../data";
import { isDev3Variant, newUserTerminal, terminalIsNative } from "../../../shared/dev3-agent";
import { mainPaneEntry as findMainPaneEntry, withSoleAgentAsMain } from "../../../shared/main-pane-entry";
import * as git from "../../git";
import * as pty from "../../pty-server";
import * as agents from "../../agents";
import { codexAccountIdForHome } from "../../agent-accounts";
import { taskSessionEnv } from "../../task-session-env";
import { autoRoutingContext } from "../../account-router";
import { releaseAutoReservation } from "../../auto-selector";
import { getAgentAdapter } from "../../../shared/agent-adapters/registry";
import { agentKey } from "../../../shared/agent-adapters/families";
import { evaluateCodexModelSupport } from "../../../shared/agent-model-cli-requirements";
import * as portPool from "../../port-pool";
import * as repoConfig from "../../repo-config";
import { loadSettings } from "../../settings";
import { getUserShell } from "../../shell-env";
import { agentInstallCommand } from "../../../shared/agent-install";
import { AgentNotInstalledError, launchBinaryFor, resolveAgentLaunchBinary } from "../../agent-launch-availability";
import { claudeModFlag, setupAgentHooks } from "../../agent-hooks";
import { dropClaudeInboxLinkOf } from "../../../shared/claude-inbox";
import { withClaudeMessageRule } from "../../agent-system-prompt-file";
import { commandLoadsClaudeMod, noteClaudeModLaunch } from "../../claude-mod-launch";
import { isArtifactsOffEnv } from "../../../shared/artifacts-switch";
import { CLAUDE_NO_ARTIFACTS_SETTINGS_PATH, CLAUDE_STATUSLINE_SETTINGS_PATH } from "../../rate-limit-monitor";
import { quoteIfUnsafe } from "../../../shared/agent-adapters/shell";
import { ensureArtifactTemplateEnv } from "../../artifact-template";
import { tmux, DEFAULT_TMUX_SOCKET, isNoTmuxServerError, PANE_ID_FORMAT, TmuxError, taskSessionName } from "../../tmux";
import { markAgentPane } from "../../agent-prompt";
import { noteDev3TypedPrompt } from "../../agent-typed-prompt-claims";
import { launchRunScriptPath, retryAgentScriptPath, setupAgentScriptPath } from "../../launch-script-paths";
import { clearSetupExitCode, clearSetupHandoff, dev3TaskTempPath, setupAgentPanePath, setupExitCodePath, setupSuccessPath } from "../../temp-paths";
import { beginForeignSetup, isSetupPending, stopSetupFailureWatch, watchSetupFailure } from "../../setup-failure-watch";
import { cancelSetupRestore } from "./setup-restore-gate";
import { taskTerminalBackendIdentity } from "../../task-terminal-backend";
import { AGENT_EXITED_METHOD, AGENT_SESSION_STARTED_METHOD, noteAgentLaunched } from "../../agent-session-receipts";
import { hookCliSupports } from "../../hook-cli-capability";
import { claudeSessionStartHookInstalled } from "../../../shared/agent-hooks";
import { closeTaskPane, hasStablePaneIdentity, openAuxPane, type AuxPaneHandle } from "../../task-aux-panes";
import { reapplyMainHalfLayout, withMainHalfLayout } from "../../main-half-layout";
import { getPushMessage, AGENT_ENV_DEFAULTS, buildAgentEnv, buildAgentRetryWrapper, buildCmdScript, buildModelVersionGateWrapper, buildSetupStartupWrapper, buildScriptRunnerCommand, buildTaskLifecycleEnv, withResolvedCodexBinary, agentExitReportArgv, generatedScriptLaunch, generatedScriptName, log, writeLaunchScript } from "../shared-pure";
import { agentLiveFlag } from "../../agent-live-flag";
import { launchDialect } from "../../../shared/platform-launch";
import { devViewerPaneIds, setTmuxSessionPortEnv } from "./dev-servers";
import { dev3ShellPromptEnv } from "../../shell-init";
import { findTaskAcrossProjects } from "./task-state";
import { listNativeTaskAgents, writeNativeAgentAttribution } from "../../native-agent-attribution";
import { prepareOpenCodeLaunch, startOpenCodePrompt, stopOpenCodeServer, writeOpenCodeLaunchScript } from "../../opencode-server";
import { commandWithoutProfile } from "../../../shared/user-profile";
import { beginTaskLaunch, isCurrentTaskLaunch } from "../../task-launch-generation";
import { OWN_AGENT_FULL_NAME } from "../../../shared/own-agent-name";

const MAIN_AGENT_PANE_CAPTURE_ATTEMPTS = 10;

const MAIN_AGENT_PANE_CAPTURE_INTERVAL_MS = 100;

/** One budget for everything a launch does after its agent's session exists (decisions/2026/12/21/bound-post-session-launch-tail.md). */
const POST_SESSION_TAIL_BUDGET_MS = 30_000;
let postSessionTailBudgetMs = POST_SESSION_TAIL_BUDGET_MS;

export function setPostSessionTailBudgetForTests(ms: number | null): void {
	postSessionTailBudgetMs = ms ?? POST_SESSION_TAIL_BUDGET_MS;
}

type PostSessionStep = readonly [name: string, run: () => Promise<unknown>];

/**
 * Bookkeeping once the agent already runs: no step may fail the launch (its failure would tear the
 * live agent down) or hold it in preparation. Past the budget the rest finishes in the background.
 */
async function runPostSessionTail(taskId: string, launch: number | undefined, steps: readonly PostSessionStep[]): Promise<void> {
	const deadline = Date.now() + postSessionTailBudgetMs;
	const settle = async (step: PostSessionStep) => {
		// A Cancel or a newer launch of this card owns its session, pane and ports now.
		if (launch !== undefined && !isCurrentTaskLaunch(taskId, launch)) {
			log.info("Post-session launch step skipped: a newer launch or a teardown superseded it", { taskId: taskId.slice(0, 8), step: step[0] });
			return;
		}
		await step[1]().catch((error) => {
			log.warn("Post-session launch step failed (non-fatal)", { taskId: taskId.slice(0, 8), step: step[0], error: String(error) });
		});
	};
	for (let index = 0; index < steps.length; index++) {
		const work = settle(steps[index]);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finished = await Promise.race([
			work.then(() => true),
			new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())); }),
		]);
		clearTimeout(timer);
		if (finished) continue;
		const rest = steps.slice(index + 1);
		log.warn("Post-session launch steps ran past their budget; the launch goes on and they finish in the background", {
			taskId: taskId.slice(0, 8),
			step: steps[index][0],
			pending: rest.map(([name]) => name),
			budgetMs: postSessionTailBudgetMs,
		});
		void work.then(async () => {
			for (const step of rest) await settle(step);
		});
		return;
	}
}

/** A launch's late bookkeeping must not write onto a card a Cancel, a reset or a newer launch took over. */
function launchStillOwnsTask(task: Task, launch: number | undefined): boolean {
	if (launch !== undefined && !isCurrentTaskLaunch(task.id, launch)) return false;
	return task.status !== "todo" && task.status !== "completed" && task.status !== "cancelled";
}

export async function waitForTaskTmuxSession(taskId: string, socket: string): Promise<void> {
	for (let attempt = 0; attempt < MAIN_AGENT_PANE_CAPTURE_ATTEMPTS; attempt++) {
		if (await pty.tmuxSessionExists(taskId, socket)) return;
		if (attempt < MAIN_AGENT_PANE_CAPTURE_ATTEMPTS - 1) {
			await new Promise((resolve) => setTimeout(resolve, MAIN_AGENT_PANE_CAPTURE_INTERVAL_MS));
		}
	}
	const mismatch = tmux.serverVersionMismatch();
	if (mismatch) {
		throw new Error(
			`tmux ${mismatch.clientVersion} cannot attach to the running tmux ${mismatch.serverVersion} server, ` +
			`so ${taskSessionName(taskId)} was not created. Open the tmux Sessions menu in the header, ` +
			"choose Kill All, then retry.",
		);
	}
	throw new Error(
		`tmux started but did not create session ${taskSessionName(taskId)}. ` +
			"Run `dev3 doctor` to verify the selected tmux binary, then retry.",
	);
}

/**
 * Store the initial agent pane before Codex has emitted its first lifecycle
 * hook. Otherwise Create PR may fall back to a focused shell pane.
 *
 * Setup wrappers are excluded because they initially run in a non-agent pane;
 * their eventual agent pane is captured by the lifecycle hook or exit
 * reconciliation instead — except an OpenCode V2 wrapper, which records the
 * exact pane it creates and passes it here as `knownPaneId`.
 */
async function persistInitialAgentPaneId(
	project: Project,
	task: Task,
	socket: string,
	paneEntry: NonNullable<Task["sessionState"]>["panes"][number],
	knownPaneId?: string,
	launch?: number,
): Promise<string | null> {
	for (let attempt = 0; attempt < MAIN_AGENT_PANE_CAPTURE_ATTEMPTS; attempt++) {
		const paneIds = knownPaneId ? [knownPaneId] : await pty.listPaneIds(task.id, socket);
		if (paneIds.length === 1 && paneIds[0]) {
			// Under the task lock: a restore registering the extras meanwhile must not be overwritten.
			let leftLaunch = false;
			await data.updateTaskWith(project, task.id, (current) => {
				leftLaunch = !launchStillOwnsTask({ ...current, id: task.id }, launch);
				return leftLaunch
					? { updates: {}, result: null }
					: { updates: { sessionState: { panes: [{ ...paneEntry, paneId: paneIds[0] }, ...(current.sessionState?.panes.slice(1) ?? [])] } }, result: null };
			});
			if (leftLaunch) {
				log.warn("Initial agent pane not persisted: the task left its launch meanwhile", { taskId: task.id.slice(0, 8) });
				return null;
			}
			void markAgentPane(socket, paneIds[0]);
			log.info("Persisted initial agent pane ID", {
				taskId: task.id.slice(0, 8),
				paneId: paneIds[0],
			});
			return paneIds[0];
		}

		if (attempt < MAIN_AGENT_PANE_CAPTURE_ATTEMPTS - 1) {
			await new Promise((resolve) => setTimeout(resolve, MAIN_AGENT_PANE_CAPTURE_INTERVAL_MS));
		}
	}

	log.warn("Could not capture initial agent pane ID", { taskId: task.id.slice(0, 8) });
	return null;
}

const STALE_ACCOUNT_NOTICE_WINDOW_MS = 60_000;
const staleAccountNoticeAt = new Map<string, number>();
const awsProfileNoticeAt = new Map<string, number>();

export function resetStaleAccountNoticesForTests(): void {
	staleAccountNoticeAt.clear();
	awsProfileNoticeAt.clear();
}

/** Tell the user a launch ran without its picked AWS profile (once per window per task). */
export async function notifyBedrockProfileMissing(task: Pick<Task, "id" | "projectId">, now = Date.now()): Promise<void> {
	const last = awsProfileNoticeAt.get(task.id);
	if (last !== undefined && now - last < STALE_ACCOUNT_NOTICE_WINDOW_MS) return;
	awsProfileNoticeAt.set(task.id, now);
	const { pushCliToast } = await import("../shared");
	pushCliToast({
		taskId: task.id,
		projectId: task.projectId,
		level: "info",
		message: "This agent does not have this task's AWS profile, so it launched on the project env. Add a profile with that name in Settings to use it.",
		messageKey: "kanban.launchAwsProfileMissing",
	});
}

/** Tell the user a stored Claude account was removed and the launch used the default one.
 *  Once per task per window: a resume relaunches every pane, and each may carry the same id. */
export async function notifyStaleAccountDropped(task: Pick<Task, "id" | "projectId">, now = Date.now()): Promise<void> {
	const last = staleAccountNoticeAt.get(task.id);
	if (last !== undefined && now - last < STALE_ACCOUNT_NOTICE_WINDOW_MS) return;
	staleAccountNoticeAt.set(task.id, now);
	// Loaded on demand: ../shared pulls in the whole desktop shell, which this module must not.
	const { pushCliToast } = await import("../shared");
	pushCliToast({
		taskId: task.id,
		projectId: task.projectId,
		level: "info",
		message: "The account this task used was removed — launched on the default account.",
		messageKey: "kanban.launchAccountRemoved",
	});
}

/**
 * Register worktree trust for the resolved agent's CLI before spawning it.
 * `launchEnv` is the env the agent will be launched with, so Claude trust and the
 * dev3 skills land in the config dir its `CLAUDE_CONFIG_DIR` names, if any.
 * Claude trust (with MCP pre-approval) is always ensured; Codex/Gemini trust
 * only for their respective CLIs. Codex trust also re-patches ~/.codex/config.toml
 * — stripping the legacy `[profiles.dev3-*]` tables / top-level `profile = "..."`
 * selectors that codex ≥0.134 rejects and (re)writing the per-profile files. All
 * calls are idempotent and non-fatal: a failure logs and continues so a trust
 * hiccup never blocks the launch.
 *
 * MUST run before EVERY agent spawn. It used to be inlined only in the primary
 * task launch; the extra-agent (`spawnAgentInTask`) and bug-hunter panes skipped
 * it, so a spawned Codex pane launched against a stale config.toml and crashed
 * with `--profile dev3-dark cannot be used while ... contains legacy profile`.
 */
export async function ensureAgentTrust(
	worktreePath: string,
	projectPath: string,
	resolvedBaseCmd: string,
	accountId?: string | null,
	foreignCode?: boolean,
	family?: AgentFamily,
	launchEnv?: Record<string, string>,
	origin?: { project: Project; task: Pick<Task, "id" | "seq" | "title" | "projectId"> },
): Promise<void> {
	// dev3's own skills and settings, not a grant to the branch - so foreign code gets them too.
	try {
		if (agents.isClaudeCommand(resolvedBaseCmd, family)) {
			const target = origin && {
				taskId: origin.task.id,
				taskSeq: origin.task.seq,
				taskTitle: origin.task.title,
				projectId: origin.task.projectId,
				projectName: origin.project.name,
			};
			await agents.ensureClaudeConfigDir(launchEnv, worktreePath, process.platform, target);
			// A folder refused before the launch never reaches the re-check above: its env carries no pin.
			if (origin && target && launchEnv) await repoConfig.noticeRefusedProjectClaudeFolder(origin.project, launchEnv, target);
		}
	} catch (err) {
		log.warn("ensure Claude config dir failed (non-fatal)", { worktreePath, error: String(err) });
	}
	// A worktree standing on someone else's branch gets nothing pre-granted: its
	// committed `.claude/settings.json` hooks and `.mcp.json` servers must face the
	// agent's own approval prompts, which is precisely what those prompts are for.
	// The user sees one trust dialog per reviewed branch — the intended cost.
	if (foreignCode) {
		log.info("agent trust skipped — task is marked as foreign code", { worktreePath });
		return;
	}
	// The agent adapter declares which trust routines this agent needs, in order
	// (decision 124). Every adapter includes "claude" first — dev3 has always
	// registered the worktree in ~/.claude.json (harmless superset + MCP
	// pre-approval) for every agent — then any agent-native trust (codex/gemini).
	// A non-Claude launch carries a Codex/agy/... account id; the Claude lookup would throw on it.
	const claudeAccountId = typeof accountId === "string" && !agents.isClaudeCommand(resolvedBaseCmd, family) ? null : accountId;
	for (const kind of getAgentAdapter(resolvedBaseCmd, family).trustKinds) {
		try {
			if (kind === "claude") await agents.ensureClaudeTrust(worktreePath, projectPath, claudeAccountId, launchEnv);
			else if (kind === "codex") await agents.ensureCodexTrust(worktreePath);
			else if (kind === "gemini") await agents.ensureGeminiTrust(worktreePath);
			else if (kind === "copilot") await agents.ensureCopilotTrust(worktreePath, projectPath);
			log.info(`${kind} trust ensured`, { worktreePath });
		} catch (err) {
			log.error(`ensure ${kind} trust failed (non-fatal)`, {
				worktreePath,
				error: String(err),
				stack: (err as Error)?.stack ?? "no stack",
			});
		}
	}
}

export async function applyAgentHooksToCommand(
	worktreePath: string,
	baseCommand: string,
	command: string,
	options?: {
		stopTarget?: Task["status"];
		permissionMode?: PermissionMode;
		family?: AgentFamily;
		env?: Record<string, string>;
	},
): Promise<string> {
	try {
		dropClaudeInboxLinkOf(command);
		const managedFile = isArtifactsOffEnv(options?.env) ? CLAUDE_NO_ARTIFACTS_SETTINGS_PATH : CLAUDE_STATUSLINE_SETTINGS_PATH;
		const managedArg = `--settings ${quoteIfUnsafe(managedFile)}`;
		const passesManaged = command.includes(managedArg);
		const launch = await setupAgentHooks(worktreePath, baseCommand, {
			...options,
			program: command.split(/\s/, 1)[0],
			...(passesManaged ? { claudeSettingsFile: managedFile } : {}),
		});
		let next = command;
		if (launch?.claudeSettingsFile) {
			const swapped = `--settings ${quoteIfUnsafe(launch.claudeSettingsFile)}`;
			next = next.replace(managedArg, () => swapped);
		}
		const hookFlag = launch?.flag;
		if (!hookFlag) {
			noteClaudeModLaunch(next, launch?.modRefused);
			return next;
		}
		// Codex gets a bare flag by design: its hook definitions live in the user's
		// config.toml, because the payload that used to travel here as
		// `-c hooks={...}` never survived the Windows command line. omp gets
		// `--hook <path>` — one short path to the generated extension.
		const firstSeparator = next.search(/\s/);
		const flagged = firstSeparator < 0 ? `${next} ${hookFlag}` : `${next.slice(0, firstSeparator)} ${hookFlag}${next.slice(firstSeparator)}`;
		noteClaudeModLaunch(flagged);
		return commandLoadsClaudeMod(flagged) ? withClaudeMessageRule(flagged) : flagged;
	} catch (err) {
		if (agentKey(baseCommand, options?.family) === "claude") {
			const mod = await claudeModFlag(command.split(/\s/, 1)[0]!, options?.env);
			noteClaudeModLaunch(command, "modRefused" in mod ? mod.modRefused : "unknown");
		}
		log.warn("setupAgentHooks failed (non-fatal)", {
			worktreePath,
			error: String(err),
		});
		return command;
	}
}

/**
 * Start a task's primary terminal on the native backend (seq 1292).
 *
 * Runs the SAME wrapper script the tmux path runs, handed over as an explicit
 * executable + argv so no shell re-parses it. It creates no tmux session and
 * probes none, which also means the tmux-only follow-ups are absent by
 * construction: there is no pane id to persist, session-environment already
 * arrives through the wrapper's exports, and the virtual-project side shell is a
 * multi-view feature the native backend does not serve yet.
 */
async function launchNativeTaskSession(
	project: Project,
	task: Task,
	worktreePath: string,
	runScriptPath: string,
	taskEnv: Record<string, string>,
	userShell: string,
): Promise<void> {
	const env = { ...dev3ShellPromptEnv(worktreePath), ...taskEnv };
	// The dialect decides how the wrapper is invoked: a POSIX login shell running
	// the `.sh`, or `powershell.exe -File` running the `.ps1`.
	const launch = launchDialect().scriptLaunch(runScriptPath, { cwd: worktreePath, env, shellPath: userShell });
	await pty.createNativeTaskSession(
		task.id,
		project.id,
		worktreePath,
		{ executable: launch.executable, argv: launch.argv },
		env,
	);
	if (project.kind === "virtual") {
		log.info("Native task terminal: skipping the virtual-project side shell (single view)", {
			taskId: task.id.slice(0, 8),
		});
	}
	log.info("launchTaskPty DONE — native session created", { taskId: task.id.slice(0, 8) });
}

/** How to raise the Codex version. Deliberately not a single command: dev3 does
 *  not know which package manager put the binary there, and a `brew upgrade` line
 *  printed to an npm install is worse than naming both. */
const CODEX_UPGRADE_COMMAND = "brew upgrade codex   (npm: npm install -g @openai/codex@latest)";

/**
 * Prefix a Codex launch with the model/CLI mismatch notice when the installed
 * binary predates the model the preset pins (#1667). Returns `command`
 * untouched for every other case — another agent, an unreadable
 * `codex --version`, a model with no known floor, a third-party backend.
 */
export async function applyModelVersionNotice(
	taskId: string,
	command: string,
	opts: {
		/** What the launch execs, when the caller already resolved it; else derived from `agentId`. */
		binary?: string;
		agentId?: string | null;
		baseCmd: string;
		family: AgentFamily | undefined;
		launchModel: string | undefined;
		userShell?: string;
	},
): Promise<string> {
	if (agentKey(opts.baseCmd, opts.family) !== "codex") return command;
	// The binary the launch execs (a custom path included), the same one the
	// model picker asks, so the two never disagree about the version.
	const binary = opts.binary ?? launchBinaryFor(opts.agentId ?? "", opts.baseCmd, await loadSettings());
	let support = evaluateCodexModelSupport(opts.launchModel, await agents.getCodexVersionCached(binary));
	if (support.status !== "too-old") return command;
	// A cached "too old" is re-read before it costs a paused launch: a version
	// manager's shim can upgrade Codex without the file on disk changing.
	support = evaluateCodexModelSupport(opts.launchModel, await agents.getCodexVersionCached(binary, { fresh: true }));
	if (support.status !== "too-old") return command;

	log.warn("Codex CLI predates the launch model", {
		taskId: taskId.slice(0, 8),
		model: support.model,
		installed: support.installed,
		required: support.required,
	});
	const script = buildModelVersionGateWrapper({
		model: support.model,
		installedVersion: support.installed,
		requiredVersion: support.required,
		binaryName: "codex",
		upgradeCmd: CODEX_UPGRADE_COMMAND,
		alternativeHint: "Or pick a preset on an older model — those run on the installed version.",
		command,
	});
	const scriptPath = dev3TaskTempPath(taskId, generatedScriptName("model-version-notice"));
	await writeLaunchScript(scriptPath, script);
	return buildScriptRunnerCommand(scriptPath, { shellPath: opts.userShell });
}

/**
 * A new agent run supersedes the previous run's failure, but only once the replacement
 * is committed: a launch that throws earlier must keep the verdict that tells Resume
 * its conversation never existed. Decided on the row under the lock, since the previous
 * run's report may have landed after this task was read.
 */
async function clearSupersededLaunchFailure(project: Project, task: Task, ownLaunchId: string | null, launch?: number): Promise<void> {
	try {
		// A failure recorded for this very launch (it exited at once) is its own verdict, not a superseded one.
		await data.updateTaskWith(project, task.id, (current) => ({
			updates: launchStillOwnsTask({ ...current, id: task.id }, launch) && current.launchFailure && current.launchFailure.sessionId !== ownLaunchId ? { launchFailure: undefined } : {},
			result: null,
		}));
	} catch (err) {
		log.warn("Could not clear the previous launch failure (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
	}
	task.launchFailure = undefined;
}

/**
 * A never-started relaunch writes its new session id into pane 0 before the terminal exists. If the launch
 * then throws, that id names nothing and would hide the never-started verdict (which compares ids), so the
 * prior binding goes back — only when pane 0 still holds the id this attempt wrote.
 */
async function restoreNeverStartedMain(project: Project, task: Task, prior: PaneSessionEntry, attemptId: string): Promise<void> {
	try {
		await data.updateTaskWith(project, task.id, (current) => {
			const panes = current.sessionState?.panes;
			if (!panes?.length || panes[0].sessionId !== attemptId) return { updates: {}, result: null };
			return { updates: { sessionState: { panes: [prior, ...panes.slice(1)] } }, result: null };
		});
	} catch (err) {
		log.warn("Could not restore the main pane's prior binding (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

/**
 * Closes a failed OpenCode V2 launch's terminal and server. Pane 0 gets its prior binding back only
 * once both are confirmed gone; otherwise the attempted binding stays, so the cleanup can be retried.
 */
async function rollbackOpenCodeLaunch(
	project: Project,
	task: Task,
	prior: Task["sessionState"],
	sessionId: string,
	closeTerminal: () => Promise<void>,
): Promise<string[]> {
	const errors: string[] = [];
	await closeTerminal().catch((error) => errors.push(`terminal: ${String(error)}`));
	await stopOpenCodeServer(task.id, sessionId).catch((error) => errors.push(`server: ${String(error)}`));
	if (errors.length > 0) {
		log.error("OpenCode launch rollback is incomplete", { taskId: task.id.slice(0, 8), errors });
		return errors;
	}
	try {
		// The prior terminal is gone: written back unparked, the next reconcile would drop its extras.
		const parked = prior && { ...prior, panes: prior.panes.map((pane) => ({ ...pane, paneId: null, parked: true })) };
		await data.updateTaskWith(project, task.id, (current) => ({
			updates: current.sessionState?.panes[0]?.sessionId === sessionId ? { sessionState: parked } : {},
			result: null,
		}));
	} catch (err) {
		log.warn("Could not restore the main pane binding after a failed OpenCode launch", { taskId: task.id.slice(0, 8), error: String(err) });
	}
	return errors;
}

export const HARNESS_TASK_HAS_NO_TERMINAL_ERROR = `A task of ${OWN_AGENT_FULL_NAME.en}, runs as a chat and has no terminal session`;

type LaunchTaskPtyArgs = Parameters<typeof launchTaskPtyOnce> extends [unknown, ...infer Rest] ? Rest : never;

export async function launchTaskPty(...args: LaunchTaskPtyArgs): ReturnType<typeof launchTaskPtyOnce> {
	const [project, task, worktreePath, , , , , opts] = args;
	// The one door every terminal launch passes: a harness task's agent runs in dev3, never in a pane.
	if (isDev3Variant(task)) throw new Error(HARNESS_TASK_HAS_NO_TERMINAL_ERROR);
	assertTaskWorkspacePresent(project, worktreePath, task);
	// A launch that replaces the session ends a pending reopen's wait to add its extra agents; a reconnect does not.
	if (!opts?.skipSessionPersist) cancelSetupRestore(task.id);
	const priorMain = task.sessionState?.panes?.[0];
	const priorSessionState = task.sessionState;
	// Set once the replacement session exists: after that the new id is live and must keep its binding.
	const progress: LaunchProgress = { sessionCreated: false, openCodeCommitted: false, ...(opts?.skipSessionPersist ? {} : { launch: beginTaskLaunch(task.id) }) };
	try {
		return await launchTaskPtyOnce(progress, ...args);
	} catch (err) {
		if (progress.openCodeSessionId && !progress.openCodeCommitted) {
			const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
			await rollbackOpenCodeLaunch(project, task, priorSessionState, progress.openCodeSessionId, async () => {
				if (!progress.sessionCreated) return;
				if (taskTerminalBackendIdentity(task) === "native") return await pty.destroySessionAwaited(task.id, socket);
				await tmux.killSession(taskSessionName(task.id), { socket });
				pty.destroySession(task.id, socket);
			});
		} else if (!progress.sessionCreated && opts?.freshWithTaskPrompt && opts.freshSessionId && priorMain) {
			await restoreNeverStartedMain(project, task, priorMain, opts.freshSessionId);
		}
		throw err;
	}
}

/** An OpenCode V2 session is rolled back on failure until its prompt has been handed over. */
interface LaunchProgress {
	sessionCreated: boolean;
	/** This launch's token (task-launch-generation); a reconnect takes none and supersedes nothing. */
	launch?: number;
	openCodeSessionId?: string;
	openCodeCommitted: boolean;
}

async function launchTaskPtyOnce(
	progress: LaunchProgress,
	project: Project,
	task: Task,
	worktreePath: string,
	agentId?: string | null,
	configId?: string | null,
	runSetup = false,
	resume = false,
	opts?: {
		sessionId?: string;
		skipSessionPersist?: boolean;
		branchName?: string;
		accountId?: string | null;
		/** AWS profile pick (see LaunchVariant); absent → the task's stored one. */
		bedrockProfile?: string | null;
		/** The resumed pane ran on the project folder's own login (`PaneSessionEntry.projectLogin`). */
		projectLogin?: boolean;
		codexHome?: string;
		/** Open a plain shell headed by this line instead of the agent, parking the stored panes
		 *  for a later resume: a Codex reopen that cannot pick a conversation, or a wake with a plain shell. */
		shellNotice?: string;
		/** A resume whose pane has no conversation left of its own: start it on this
		 *  new id, with no brief, rather than `--continue` into another pane's. */
		freshSessionId?: string;
		/** With `freshSessionId`: the first launch never created its conversation, so the
		 *  new one gets the original task description instead of an empty brief. */
		freshWithTaskPrompt?: boolean;
		/** A resume writes the saved extras as parked, so a pane exit before they are restored cannot drop them. */
		parkExtras?: boolean;
		/** Called once the session exists and the launch is committed, before the post-session steps. */
		onAgentStarted?: () => void;
		/** Present only on a new conversation, never a reconnect or reopen. */
		launchSource?: LaunchSource;
	},
): Promise<string | null | undefined> {
	// First, before any trust/hook/config write: tmux would start a missing cwd in $HOME.
	assertTaskWorkspacePresent(project, worktreePath, task);
	const priorSessionState = task.sessionState;
	// Scripts and agent env see the repo as the project root; `project` itself keeps keying the task file.
	const rootProject = rootProjectFor(project, task);
	// Only a fresh coordinator launch with no picked agent; every other task keeps the global default.
	if (!agentId && !resume && !opts?.shellNotice && isCoordinatorTask(task)) {
		const coordinator = coordinatorLaunchDefault(await agents.getAllAgents(), await loadSettings());
		if (coordinator) ({ agentId, configId } = coordinator);
	}
	const sessionId = opts?.sessionId;
	const accountId = opts?.codexHome
		? codexAccountIdForHome(opts.codexHome) ?? null
		: opts?.accountId !== undefined ? opts.accountId : task.accountId;
	const bedrockProfile = opts?.bedrockProfile !== undefined ? opts.bedrockProfile : task.bedrockProfile;
	const skipSessionPersist = opts?.skipSessionPersist ?? false;
	const nativeBackend = taskTerminalBackendIdentity(task) === "native";
	const artifactTemplateEnv = ensureArtifactTemplateEnv(project, task, worktreePath);
	log.info("launchTaskPty START", {
		taskId: task.id.slice(0, 8),
		projectId: project.id.slice(0, 8),
		worktreePath,
		agentId: agentId ?? "none",
		configId: configId ?? "none",
		runSetup,
		resume,
		sessionId: sessionId ?? "none",
		skipSessionPersist,
	});

	// Only a new launch supersedes previous setup markers. Reconnects do not start an agent.
	if (!skipSessionPersist) {
		if (task.setupFailedExitCode != null) {
			await data.updateTask(project, task.id, { setupFailedExitCode: null, setupFailedAgentRunning: null });
			task.setupFailedExitCode = null;
			task.setupFailedAgentRunning = null;
		}
		stopSetupFailureWatch(task.id);
		clearSetupExitCode(task.id);
		clearSetupHandoff(task.id);
	}

	const resumeFresh = resume && !!opts?.freshSessionId;
	// A resume that reopens its own conversation keeps the pane's saved account unless Auto picks one; a fresh
	// session (never-started or conversation-less) routes like a first launch.
	const resumesConversation = resume && !resumeFresh;
	const ctx: agents.TemplateContext = {
		taskTitle: task.title,
		taskDescription: resumeFresh && !opts?.freshWithTaskPrompt ? "" : task.description,
		projectName: project.name,
		projectPath: rootProject.path,
		worktreePath,
	};
	// The brief reaches the agent as a launch argument, and Claude Code fires
	// UserPromptSubmit for it exactly as if the user had typed it. Leave the
	// receipt here or every task's own description is recorded as the user's
	// first message.
	noteDev3TypedPrompt(task.id, ctx.taskDescription);

	let tmuxCmd: string;
	let extraEnv: Record<string, string>;
	let resolvedBaseCmd = "";
	let resolvedPermissionMode: PermissionMode | undefined;
	let resolvedAgentFamily: AgentFamily | undefined;
	let resolvedLaunchModel: string | undefined;
	let openCodeLaunch: agents.ResolvedAgentCommand["openCodeLaunch"];
	let openCodeSessionId: string | null = null;
	let env: Record<string, string>;
	let mainPaneEntry: NonNullable<Task["sessionState"]>["panes"][number] | null = null;
	const projectEnv = await repoConfig.resolveProjectEnv(rootProject, worktreePath, { foreignCode: task.foreignCode });
	const reservationKey = `${task.id}:${crypto.randomUUID()}`;
	// The account the session really runs on: the default applied, or Auto's pick.
	let launchAccountId = accountId;
	let accountPick: agents.ResolvedAgentCommand["accountPick"];
	let staleAccountDropped = false;
	let projectLoginKept = false;
	let freshLaunchSessionId: string | null = null;
	let agentFromDefault = false;
	let launchBedrockProfile: string | null | undefined;
	let paneConfigId: string | null | undefined;
	let matchedAgent: CodingAgent | null = null;
	let checkedBinary: ReturnType<typeof resolveAgentLaunchBinary> | undefined;

	try {
		// Recovery carries the pane's account alongside its session id. Older pane
		// snapshots fall back to the task selection; undefined uses the default.
		const cmdOptions: agents.CommandOptions = {
			accountId,
			accountFromStore: typeof accountId === "string" ? true : undefined,
			projectEnv,
			bedrockProfile,
			foreignCode: task.foreignCode,
			// A fresh launch cleared the previous setup markers above and owns the next setup.
			setupPending: runSetup && !!project.setupScript.trim(),
			reconnect: skipSessionPersist,
			protocolMode: taskProtocolMode(project, task),
			artifactsOff: isArtifactsOffEnv(artifactTemplateEnv),
			...(opts?.projectLogin ? { projectLogin: true } : {}),
		};
		let freshSessionId: string | null = null;
		// A launch that resolved an agent records the preset it ran; only one that resolved none follows the card's.
		let presetFollowsTask = true;
		if (!skipSessionPersist && !opts?.shellNotice) {
			cmdOptions.autoRouting = await autoRoutingContext(project, reservationKey, projectEnv);
		}

		if (resumeFresh) {
			cmdOptions.sessionId = opts?.freshSessionId;
		} else if (resume) {
			cmdOptions.resume = true;
			if (sessionId) cmdOptions.sessionId = sessionId;
		} else {
			// Fresh launch — always generate a new UUID.
			// Claude rejects --session-id if the UUID was already used;
			// stored session IDs are only for --resume.
			freshSessionId = crypto.randomUUID();
			freshLaunchSessionId = freshSessionId;
			cmdOptions.sessionId = freshSessionId;
		}

		if (opts?.shellNotice) {
			// A normal launch that runs no agent: throwing instead would fail a
			// preparation and let its cleanup remove the worktree.
			tmuxCmd = launchDialect().print(opts.shellNotice);
			extraEnv = {};
		} else if (agentId) {
			log.info("Resolving command for agent", { agentId, configId });
			const resolved = await agents.resolveCommandForAgent(agentId, configId ?? null, ctx, Object.keys(cmdOptions).length ? cmdOptions : undefined);
			presetFollowsTask = false;
			if (!configId) configId = resolved.config?.id ?? null;
			tmuxCmd = resolved.command;
			extraEnv = resolved.extraEnv;
			matchedAgent = resolved.agent;
			resolvedBaseCmd = resolved.config?.baseCommandOverride || resolved.agent?.baseCommand || "";
			resolvedPermissionMode = resolved.config?.permissionMode;
			resolvedAgentFamily = resolved.agentFamily;
			resolvedLaunchModel = resolved.launchModel;
			openCodeLaunch = resolved.openCodeLaunch;
			if (resolved.resolvedAccountId !== undefined) launchAccountId = resolved.resolvedAccountId;
			projectLoginKept = !!resolved.projectLoginKept;
			if (projectLoginKept) launchAccountId = undefined;
			accountPick = resolved.accountPick;
			staleAccountDropped = !!resolved.staleAccountDropped;
			launchBedrockProfile = resolved.resolvedBedrockProfile;
			if (resolved.bedrockProfileMissing) await notifyBedrockProfileMissing(task);
		} else {
			log.info("Resolving command for project", { projectName: project.name });
			const resolved = await agents.resolveCommandForProject(
				rootProject,
				task.title,
				ctx.taskDescription,
				worktreePath,
				undefined,
				Object.keys(cmdOptions).length ? cmdOptions : undefined,
			);
			tmuxCmd = resolved.command;
			extraEnv = resolved.extraEnv;
			matchedAgent = resolved.agent;
			resolvedBaseCmd = resolved.config?.baseCommandOverride || resolved.agent?.baseCommand || "";
			resolvedPermissionMode = resolved.config?.permissionMode;
			resolvedAgentFamily = resolved.agentFamily;
			resolvedLaunchModel = resolved.launchModel;
			openCodeLaunch = resolved.openCodeLaunch;
			if (resolved.resolvedAccountId !== undefined) launchAccountId = resolved.resolvedAccountId;
			projectLoginKept = !!resolved.projectLoginKept;
			if (projectLoginKept) launchAccountId = undefined;
			accountPick = resolved.accountPick;
			staleAccountDropped = !!resolved.staleAccountDropped;
			// No pick runs the global default. Name it on the pane only: the task keeps
			// following the default on its next launch.
			if (resolved.agent) {
				agentId = resolved.agent.id;
				configId = resolved.config?.id ?? null;
				agentFromDefault = true;
				presetFollowsTask = false;
			}
			launchBedrockProfile = resolved.resolvedBedrockProfile;
			if (resolved.bedrockProfileMissing) await notifyBedrockProfileMissing(task);
		}
		if (!skipSessionPersist && matchedAgent && resolvedBaseCmd && resolvedBaseCmd !== "bash") {
			checkedBinary = resolveAgentLaunchBinary(matchedAgent.id, resolvedBaseCmd, await loadSettings());
			// A delayed retry must not reuse a foreign workspace grant.
			if (task.foreignCode && !checkedBinary.resolvedPath && !checkedBinary.unverifiable
				&& getAgentAdapter(resolvedBaseCmd, resolvedAgentFamily).command === "agy") {
				throw new AgentNotInstalledError({
					agentId: matchedAgent.id, agentName: matchedAgent.name,
					binaryName: checkedBinary.binaryName, customPath: checkedBinary.customPath,
					installCommand: agentInstallCommand(matchedAgent, process.platform),
				});
			}
		}
		// A removed account the pin replaced must not be stored again.
		if (staleAccountDropped && launchAccountId === accountId) launchAccountId = undefined;
		if (staleAccountDropped) await notifyStaleAccountDropped(task);

		if (opts?.codexHome) extraEnv.CODEX_HOME = opts.codexHome;

		// Lifecycle env first so an explicit agent-config extraEnv can override it.
		// These vars reach the agent session, and — crucially — the setup script
		// below: a git-ignored hook (e.g. installed by the b44 CLI into
		// .dev3/config.local.json) only exists at the project root, so the script
		// command must be resolvable as "$DEV3_PROJECT_PATH/.dev3/<hook>.sh".
		// dev3's own defaults first, then project env (Project Settings / .dev3
		// config) — overridable by lifecycle DEV3_* vars and per-agent-config env.
		// Built before the OpenCode V2 server starts: that server runs the agent's tools.
		env = {
			...AGENT_ENV_DEFAULTS,
			...projectEnv,
			...buildTaskLifecycleEnv(rootProject, task, worktreePath, opts?.branchName),
			...buildAgentEnv(extraEnv, task.id),
			...artifactTemplateEnv,
		};

		const portCount = project.portCount ?? 0;
		if (portCount > 0) {
			try {
				const ports = await portPool.allocatePorts(task.id, portCount);
				Object.assign(env, portPool.buildPortEnv(ports));
				log.info("Port env vars injected", { taskId: task.id.slice(0, 8), ports });
			} catch (err) {
				log.error("Port allocation failed (non-fatal)", {
					taskId: task.id.slice(0, 8),
					portCount,
					error: String(err),
				});
			}
		}

		// A reconnect reattaches to the agent already running in tmux: never a second conversation.
		if (openCodeLaunch && !skipSessionPersist) {
			const prepared = await prepareOpenCodeLaunch({ taskId: task.id, baseCommand: resolvedBaseCmd, cwd: worktreePath, env, spec: openCodeLaunch });
			tmuxCmd = prepared.command;
			Object.assign(env, prepared.passwordEnv);
			openCodeSessionId = prepared.sessionId;
			progress.openCodeSessionId = prepared.sessionId;
		}

		paneConfigId = presetFollowsTask ? configId ?? task.configId : configId ?? null;
		// Persist session state as pane[0] for the main agent pane.
		// Skip when reconnecting to an existing tmux session (sessionState is already correct).
		if (!skipSessionPersist && !opts?.shellNotice) {
			// An agent that cannot take a pre-assigned id starts fresh and ignores it: storing it would resume nothing later.
			const effectiveSessionId = openCodeSessionId ?? (resumeFresh ? (agents.supportsPreAssignedSessionId(resolvedBaseCmd, resolvedAgentFamily) ? opts?.freshSessionId : null)
				: resume ? sessionId
				: (agents.supportsPreAssignedSessionId(resolvedBaseCmd, resolvedAgentFamily) ? freshSessionId : null));
			// This write replaces pane[0] wholesale, so an origin store the resolver
			// still needs has to be carried across it. It belongs to one specific id:
			// a substituted id was found in this worktree's own store, so it drops.
			const priorMain = task.sessionState?.panes?.[0];
			const carriedOriginCwd = resume && effectiveSessionId && effectiveSessionId === priorMain?.sessionId
				? priorMain.sessionOriginCwd ?? undefined
				: undefined;
			// A resume passes the pane's own agent back in, so the default marker rides along with it.
			const carriedDefault = resume && !!priorMain?.agentFromDefault && agentId === priorMain.agentId;
			// A resume keeps the pane's saved account unless Auto picked one or the saved one was dropped.
			const keepsSavedAccount = resumesConversation && !accountPick && !staleAccountDropped && !projectLoginKept;
			const paneAccountId = keepsSavedAccount ? accountId
				: (agentKey(resolvedBaseCmd, resolvedAgentFamily) === "codex" ? codexAccountIdForHome(extraEnv.CODEX_HOME) : undefined) ?? launchAccountId;
			const paneEntry = {
				main: true,
				agentCmd: resolvedBaseCmd,
				sessionId: effectiveSessionId ?? null,
				agentId: agentId ?? task.agentId,
				configId: paneConfigId,
				accountId: paneAccountId,
				agentFamily: resolvedAgentFamily,
				sessionOriginCwd: carriedOriginCwd,
				agentFromDefault: agentFromDefault || carriedDefault || undefined,
				...(launchBedrockProfile !== undefined ? { bedrockProfile: launchBedrockProfile } : {}),
				...(projectLoginKept ? { projectLogin: true } : {}),
			};
			mainPaneEntry = paneEntry;
			const sessionState = { panes: [paneEntry, ...(resume ? task.sessionState?.panes.slice(1).map((pane) => ({ ...pane, paneId: null, ...(opts?.parkExtras ? { parked: true } : {}) })) ?? [] : [])] };
			// A routed launch pins its pick on the task too, so Start Fresh, reconnect
			// and legacy-pane resume read a concrete account instead of routing again.
			const routedPatch: Partial<Task> = accountPick
				? { accountId: accountPick.accountId, accountPick: { reason: accountPick.reason, at: new Date().toISOString() } }
				// A removed stored account is cleared on the task, so the notice does not repeat and the
				// task follows the default again — `null` would pin it to the system login instead.
				: staleAccountDropped ? { accountId: undefined } : {};
			// Pin the resolved AWS profile so a later relaunch of this task does not
			// drift onto a changed agent default.
			if (launchBedrockProfile !== undefined) routedPatch.bedrockProfile = launchBedrockProfile;
			try {
				await data.updateTask(project, task.id, { sessionState, ...routedPatch });
				log.info("Persisted sessionState", { taskId: task.id.slice(0, 8), sessionId: paneEntry.sessionId });
			} catch (err) {
				if (openCodeSessionId) throw err;
				log.error("Failed to persist sessionState (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
			}
		} else if (!skipSessionPersist && opts?.shellNotice && task.sessionState?.panes.length) {
			// No live pane runs these any more: their paneIds name the dead session, and
			// the pane reconciler would drop every entry the moment a split exits.
			const panes = task.sessionState.panes.map((pane) => ({ ...pane, paneId: null, parked: true }));
			await data.updateTask(project, task.id, { sessionState: { panes } });
		}

		log.info("Command resolved", { tmuxCmd: commandWithoutProfile(tmuxCmd), envKeys: Object.keys(extraEnv) });
	} catch (err) {
		releaseAutoReservation(reservationKey);
		log.error("Failed to resolve command", {
			taskId: task.id.slice(0, 8),
			error: String(err),
			stack: (err as Error)?.stack ?? "no stack",
		});
		throw err;
	}

	const userShell = getUserShell();
	const dialect = launchDialect();

	// A plain shell runs no agent, so there is nothing to trust — and nothing to write into ~/.claude.json.
	if (!opts?.shellNotice) {
		await ensureAgentTrust(worktreePath, rootProject.path, resolvedBaseCmd, launchAccountId, task.foreignCode, resolvedAgentFamily, env, { project: rootProject, task });
	}

	// Hooks splice a flag after the command's FIRST token, so they must land on the
	// agent's own command line — applied after the retry wrapper below, `--hook`
	// went to the wrapper's shell (`zsh --hook …`: "no such option").
	const stopTarget = getPrimaryStopTarget(project.autoReviewEnabled, task.taskType);
	tmuxCmd = await applyAgentHooksToCommand(worktreePath, resolvedBaseCmd, tmuxCmd, {
		env,
		stopTarget,
		permissionMode: resolvedPermissionMode,
		family: resolvedAgentFamily,
	});

	// A fresh Claude session reports SessionStart once it is past its startup
	// dialogs; remember the spawn so the handoff and the wrapper's exit report can
	// tell "still at the trust prompt" from "running" (#2034). A resume sends no
	// SessionStart (the hook matcher excludes it), so it gets a launch id per spawn.
	// Never on a reconnect: the agent already running there kept its old session.
	const trackedSessionId = opts?.shellNotice || skipSessionPersist ? null
		: resumeFresh ? opts?.freshSessionId ?? null
		: resume ? null
		: freshLaunchSessionId;
	let exitReport: string[] | undefined;
	let registeredLaunchId: string | null = null;
	if (trackedSessionId && agents.supportsPreAssignedSessionId(resolvedBaseCmd, resolvedAgentFamily)
		&& getAgentAdapter(resolvedBaseCmd, resolvedAgentFamily).hooksSpec()?.kind === "claude"
		&& claudeSessionStartHookInstalled(worktreePath)
		// An older shared CLI sends neither receipt: gating on it would drop the
		// handoff and print "Unknown command" at every exit, so keep today's path.
		&& await hookCliSupports(AGENT_SESSION_STARTED_METHOD) && await hookCliSupports(AGENT_EXITED_METHOD)) {
		noteAgentLaunched(task.id, trackedSessionId, { startReceipts: true });
		registeredLaunchId = trackedSessionId;
		exitReport = agentExitReportArgv(task.id, trackedSessionId);
	} else if (!opts?.shellNotice && !skipSessionPersist && resolvedBaseCmd && resolvedBaseCmd !== "bash"
		&& await hookCliSupports(AGENT_EXITED_METHOD)) {
		// No start receipts here (Codex, Gemini, a Claude resume…): a bare launch id
		// still ties the exit to this spawn, and only a non-zero code moves the card.
		const launchId = crypto.randomUUID();
		noteAgentLaunched(task.id, launchId, { startReceipts: false });
		registeredLaunchId = launchId;
		exitReport = agentExitReportArgv(task.id, launchId);
	}

	if (checkedBinary && matchedAgent) {
		const { binaryName, resolvedPath: binaryPath, unverifiable } = checkedBinary;
		if (!binaryPath && !unverifiable) {
			// Only reachable past the launch-boundary check (a resume, or a binary
			// removed mid-preparation): the pane waits for the install instead.
			const installCmd = agentInstallCommand(matchedAgent, process.platform)
				?? `Install "${binaryName}" and make sure it's on your PATH`;

			log.warn("Agent binary not found, creating retry wrapper", { binaryName, installCmd });

			const originalCmdPath = retryAgentScriptPath(task.id);
			const originalCmd = buildCmdScript(tmuxCmd, env, { keepShell: true, shellPath: userShell, exitReport, agentLiveFlag: agentLiveFlag({ baseCommand: resolvedBaseCmd, family: resolvedAgentFamily, tmuxBackend: !nativeBackend }) });
			if (openCodeSessionId) await writeOpenCodeLaunchScript(task.id, openCodeSessionId, originalCmdPath, originalCmd);
			else await writeLaunchScript(originalCmdPath, originalCmd, { private: true });
			// The retry wrapper hands over to that script; nothing outside it may report again.
			exitReport = undefined;

			const retryScript = buildAgentRetryWrapper({ binaryName, installCmd, originalCmdPath, shellPath: userShell });

			const retryScriptPath = dev3TaskTempPath(task.id, `agent-check${dialect.scriptExtension}`);
			await writeLaunchScript(retryScriptPath, retryScript);
			tmuxCmd = buildScriptRunnerCommand(retryScriptPath, { shellPath: userShell });
			log.info("Replaced tmuxCmd with agent-check retry wrapper");
		} else if (binaryPath && binaryName === "codex") {
			const launched = withResolvedCodexBinary(tmuxCmd, binaryName, binaryPath);
			if (launched !== tmuxCmd) log.info("Codex launched by its resolved path", { binaryPath });
			tmuxCmd = launched;
		}
		tmuxCmd = await applyModelVersionNotice(task.id, tmuxCmd, {
			binary: binaryPath ?? resolvedBaseCmd,
			baseCmd: resolvedBaseCmd,
			family: resolvedAgentFamily,
			launchModel: resolvedLaunchModel,
			userShell,
		});
	}

	const launchSource = skipSessionPersist || opts?.shellNotice ? undefined
		: opts?.launchSource ?? (resumesConversation ? undefined : "person");
	const reportLaunch = () => {
		if (launchSource && matchedAgent && (!checkedBinary || checkedBinary.resolvedPath || checkedBinary.unverifiable)) {
			recordAgentLaunch(matchedAgent.id, launchSource, resolvedPermissionMode);
		}
	};
	let waitForSetup = false;
	let isSetupWrapper = false;
	if (runSetup && project.setupScript.trim()) {
		const setupScriptLaunchMode = project.setupScriptLaunchMode ?? "parallel";
		const prefix = dev3TaskTempPath(task.id);
		const ext = dialect.scriptExtension;
		const setupPath = `${prefix}-setup${ext}`;
		const cmdPath = setupAgentScriptPath(task.id);
		const startupPath = `${prefix}-startup${ext}`;

		await writeLaunchScript(setupPath, project.setupScript + "\n");
		const commandScript = buildCmdScript(tmuxCmd, env, { keepShell: true, shellPath: userShell, exitReport, agentLiveFlag: agentLiveFlag({ baseCommand: resolvedBaseCmd, family: resolvedAgentFamily, tmuxBackend: !nativeBackend }) });
		if (openCodeSessionId) await writeOpenCodeLaunchScript(task.id, openCodeSessionId, cmdPath, commandScript);
		else await writeLaunchScript(cmdPath, commandScript, { private: true });
		exitReport = undefined;

		waitForSetup = !!openCodeSessionId || (!!launchSource && (nativeBackend || setupScriptLaunchMode === "blocking"));
		const startupScript = buildSetupStartupWrapper({
			setupPath,
			cmdPath,
			worktreePath,
			shellPath: userShell,
			nativeBackend,
			launchMode: setupScriptLaunchMode,
			setupExitPath: setupExitCodePath(task.id),
			...(task.foreignCode ? { setupSuccessPath: beginForeignSetup(task.id, "startup") }
				: waitForSetup ? { setupSuccessPath: setupSuccessPath(task.id) } : {}),
			...(openCodeSessionId ? { setupAgentPanePath: setupAgentPanePath(task.id) } : {}),
		});
		await writeLaunchScript(startupPath, startupScript);
		tmuxCmd = buildScriptRunnerCommand(startupPath, { shellPath: userShell });
		isSetupWrapper = true;
		// Which offer the pane may make is decided HERE, where the wrapper's shape is
		// known — a parallel tmux launch has already split the agent pane above, so a
		// later failure finds it alive. Native ignores launchMode and always gates.
		const agentRunning = !nativeBackend && setupScriptLaunchMode === "parallel";
		// A V2 launch whose setup fails, or whose prompt cannot start, is rolled back. The agent pane is
		// bound first: if the cleanup fails, the pane left alive still owns (and later stops) its server.
		const rollbackSetupLaunch = async (sessionId: string, agentPaneId: string | null, reason: string): Promise<boolean> => {
			const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
			const bindingErrors = !nativeBackend && agentPaneId && mainPaneEntry
				? await persistInitialAgentPaneId(project, task, socket, mainPaneEntry, agentPaneId).then(() => [], (error) => [`binding: ${String(error)}`])
				: [];
			const errors = await rollbackOpenCodeLaunch(project, task, priorSessionState, sessionId, async () => {
				if (nativeBackend) await pty.destroySessionAwaited(task.id, socket);
				else if (agentPaneId) await tmux.killPane(agentPaneId, { socket });
				else {
					await tmux.killSession(taskSessionName(task.id), { socket });
					pty.destroySession(task.id, socket);
				}
			});
			if (errors.length === 0) return true;
			getPushMessage()?.("cliToast", {
				taskId: task.id,
				projectId: project.id,
				message: `OpenCode setup failed (${reason}); cleanup is incomplete (${[...bindingErrors, ...errors].join("; ")}). The attempted session binding was retained so cleanup can be retried.`,
				level: "error",
			});
			return false;
		};
		const v2SessionId = openCodeSessionId;
		// Only this process can see the wrapper's verdict — see setup-failure-watch.
		watchSetupFailure(task.id, async (exitCode, agentPaneId) => {
			const rolledBack = v2SessionId ? await rollbackSetupLaunch(v2SessionId, agentPaneId, `setup exited with code ${exitCode}`) : true;
			const updated = await data.updateTask(project, task.id, {
				setupFailedExitCode: exitCode,
				setupFailedAgentRunning: v2SessionId ? !rolledBack : agentRunning,
			});
			getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
		}, {
			// A V2 brief waits for setup to succeed and for its exact pane to be recorded.
			onSuccess: v2SessionId
				? async (agentPaneId) => {
					try {
						if (!nativeBackend) {
							if (!agentPaneId) throw new Error("Setup completed without recording the OpenCode agent pane ID.");
							await persistInitialAgentPaneId(project, task, task.tmuxSocket ?? DEFAULT_TMUX_SOCKET, mainPaneEntry!, agentPaneId);
						}
						if (openCodeLaunch?.prompt) await startOpenCodePrompt(task.id, v2SessionId, openCodeLaunch.prompt);
						reportLaunch();
					} catch (error) {
						if (await rollbackSetupLaunch(v2SessionId, agentPaneId, String(error))) {
							getPushMessage()?.("cliToast", {
								taskId: task.id,
								projectId: project.id,
								message: `OpenCode setup launch was rolled back: ${String(error)}`,
								level: "error",
							});
						}
						throw error;
					}
				}
				: waitForSetup ? reportLaunch : undefined,
			onTimeout: v2SessionId
				? () => getPushMessage()?.("cliToast", {
					taskId: task.id,
					projectId: project.id,
					message: "OpenCode setup has not reported success within one hour; its initial prompt was not sent. Rerun setup or resume the task to continue.",
					messageKey: "kanban.openCodeSetupWatchExpired",
					level: "info",
				})
				: undefined,
		});
	}

	const runScriptPath = launchRunScriptPath(task.id);
	// A setup script and its fallback shell are not the agent: they keep the user's HOME, while the agent script above keeps the account's.
	const runScript = buildCmdScript(tmuxCmd, isSetupWrapper ? taskSessionEnv(env) : env, {
		keepShell: !isSetupWrapper,
		shellPath: userShell,
		exitReport,
		agentLiveFlag: isSetupWrapper ? undefined : agentLiveFlag({ baseCommand: resolvedBaseCmd, family: resolvedAgentFamily, tmuxBackend: !nativeBackend }),
	});
	if (openCodeSessionId) await writeOpenCodeLaunchScript(task.id, openCodeSessionId, runScriptPath, runScript);
	else await writeLaunchScript(runScriptPath, runScript, { private: true });
	if (nativeBackend && openCodeSessionId) {
		await writeNativeAgentAttribution(runScriptPath, {
			agentCmd: resolvedBaseCmd,
			sessionId: openCodeSessionId,
			agentId: agentId ?? task.agentId,
			configId: paneConfigId,
			accountId: launchAccountId,
			agentFamily: resolvedAgentFamily,
		}, { required: true });
	}
	const wrapperCmd = buildScriptRunnerCommand(runScriptPath, { shellPath: userShell });

	log.info("Creating PTY session", {
		taskId: task.id.slice(0, 8),
		worktreePath,
		command: tmuxCmd.slice(0, 200),
		scriptPath: runScriptPath,
		envKeys: Object.keys(env),
	});

	// Everything above is backend-neutral on purpose: the same resolved agent
	// command, hooks, trust, account, env, ports, and wrapper script feed both
	// backends. Only the session itself differs.
	if (nativeBackend) {
		await launchNativeTaskSession(project, task, worktreePath, runScriptPath, taskSessionEnv(env), userShell);
		progress.sessionCreated = true;
		// Behind a setup wrapper the brief waits for its verdict instead (onSuccess above).
		if (openCodeSessionId && openCodeLaunch?.prompt && !isSetupWrapper) await startOpenCodePrompt(task.id, openCodeSessionId, openCodeLaunch.prompt);
		progress.openCodeCommitted = true;
		opts?.onAgentStarted?.();
		if (!waitForSetup) reportLaunch();
		if (!skipSessionPersist && !opts?.shellNotice) {
			await runPostSessionTail(task.id, progress.launch, [["clearSupersededLaunchFailure", () => clearSupersededLaunchFailure(project, task, registeredLaunchId, progress.launch)]]);
		}
		return launchAccountId;
	}

	try {
		const sessionSocket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
		// For virtual ops, only add the split-right shell on a FRESH session — not
		// when reconnecting to an existing one (recovery) — to avoid duplicate panes.
		let sessionPreexisted = false;
		if (project.kind === "virtual") {
			sessionPreexisted = await tmux.hasSession(taskSessionName(task.id), { socket: sessionSocket });
		}
		pty.createSession(task.id, project.id, worktreePath, wrapperCmd, taskSessionEnv(env), sessionSocket);
		// Bun.spawn returning only proves that the client process started. A broken
		// binary or dynamic-loader failure can still make it exit immediately without
		// creating a tmux session. Gate preparation on the session itself so those
		// asynchronous launch failures are reverted and surfaced like spawn errors.
		await waitForTaskTmuxSession(task.id, sessionSocket);
		progress.sessionCreated = true;
		log.info("launchTaskPty DONE — PTY session created", { taskId: task.id.slice(0, 8) });
		const bindsMainPane = !skipSessionPersist && !isSetupWrapper && !!mainPaneEntry;
		// OpenCode's binding and brief commit the launch, so they stay inside it: a failure there rolls back.
		if (openCodeSessionId && bindsMainPane) {
			const paneId = await persistInitialAgentPaneId(project, task, sessionSocket, mainPaneEntry!, undefined, progress.launch);
			// The brief must never run in a session no known pane owns.
			if (!paneId) throw new Error("OpenCode session could not be bound to a tmux pane.");
		}
		if (openCodeSessionId && openCodeLaunch?.prompt && !isSetupWrapper) await startOpenCodePrompt(task.id, openCodeSessionId, openCodeLaunch.prompt);
		if (!isSetupWrapper) progress.openCodeCommitted = true;
		opts?.onAgentStarted?.();
		if (!waitForSetup) reportLaunch();
		await runPostSessionTail(task.id, progress.launch, [
			...(!openCodeSessionId && bindsMainPane
				? [["bindMainPane", () => persistInitialAgentPaneId(project, task, sessionSocket, mainPaneEntry!, undefined, progress.launch)] as const]
				: []),
			...(!skipSessionPersist && !opts?.shellNotice
				? [["clearSupersededLaunchFailure", () => clearSupersededLaunchFailure(project, task, registeredLaunchId, progress.launch)] as const]
				: []),
			["setPortEnv", () => setTmuxSessionPortEnv(task.id, sessionSocket)] as const,
			...(project.kind === "virtual" && !sessionPreexisted
				? [["addVirtualShellPane", () => addVirtualShellPane(task, worktreePath, sessionSocket, userShell)] as const]
				: []),
		]);
		return launchAccountId;
	} catch (err) {
		log.error("pty.createSession FAILED", {
			taskId: task.id.slice(0, 8),
			error: String(err),
			stack: (err as Error)?.stack ?? "no stack",
		});
		throw err;
	}
}

/**
 * For a virtual ("Operations") task: after the main agent PTY session is up, add
 * a split-right interactive shell pane in the same working dir, so every
 * operation has both the agent (left) and a ready shell (right). Non-fatal: any
 * failure just leaves the agent pane alone. Waits for the freshly-created tmux
 * session to come up before splitting.
 */
export async function addVirtualShellPane(task: Task, worktreePath: string, socket: string, userShell: string): Promise<void> {
	const session = taskSessionName(task.id);
	try {
		let ready = false;
		for (let i = 0; i < 40; i++) {
			if (await tmux.hasSession(session, { socket })) { ready = true; break; }
			await new Promise((r) => setTimeout(r, 100));
		}
		if (!ready) {
			log.warn("Virtual shell pane: session never came up, skipping split", { taskId: task.id.slice(0, 8) });
			return;
		}
		let paneId: string | null = null;
		try {
			// The session holds only the agent pane here, so it is the main pane even before the registry says so.
			const mainPaneId = await tmux.activePaneId(session, { socket });
			({ paneId } = await withMainHalfLayout(
				task,
				socket,
				async () => {
					const split = await tmux.splitWindow({
						target: session,
						orientation: "horizontal",
						printPaneId: true,
						env: { DEV3_TASK_ID: task.id, DEV3_WORKTREE_ROOT: worktreePath },
						cwd: worktreePath,
						command: userShell,
						socket,
					});
					return { paneId: split.paneId ?? "" };
				},
				{ mainPaneId },
			));
		} catch (err) {
			if (!(err instanceof TmuxError)) throw err;
			log.warn("Virtual shell pane split failed (non-fatal)", { taskId: task.id.slice(0, 8), exitCode: err.exitCode });
			return;
		}
		if (paneId) {
			tmux.setOption(session, "pane-border-status", "top", { socket }).catch(() => {});
			// The split is a background one, so the agent keeps focus; `-T` only titles.
			await tmux.selectPane(paneId, { socket, title: "Shell" }).catch(() => {});
			log.info("Virtual shell pane created", { taskId: task.id.slice(0, 8), paneId });
		} else {
			log.warn("Virtual shell pane split failed (non-fatal)", { taskId: task.id.slice(0, 8), exitCode: 0 });
		}
	} catch (err) {
		log.warn("Virtual shell pane creation failed (non-fatal)", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

export async function launchColumnAgent(
	project: Project,
	task: Task,
	agentConfig: ColumnAgentConfig,
	options: { paneTitle: string; onExitCommand?: string },
): Promise<void> {
	const worktreePath = task.worktreePath;
	if (!worktreePath) {
		log.warn("launchColumnAgent: no worktreePath, skipping", { taskId: task.id.slice(0, 8) });
		return;
	}
	assertTaskWorkspacePresent(project, worktreePath, task);

	const { agentId, configId, prompt: rawPrompt } = agentConfig;
	const rootProject = rootProjectFor(project, task);
	const baseBranch = task.baseBranch || project.defaultBaseBranch || "main";
	// `{baseBranch}` becomes the ref this task is actually compared against — a
	// column agent told to diff against `origin/<base>` in a repo with no remote
	// reviews nothing at all.
	const compareRef = project.kind === "virtual" && task.attachedRepo
		? await git.resolveReadOnlyCompareRef(task.attachedRepo, baseBranch)
		: await git.resolveCompareRef(project.path, baseBranch);
	const prompt = rawPrompt.replace(/\{baseBranch\}/g, compareRef);

	log.info("launchColumnAgent START", {
		taskId: task.id.slice(0, 8),
		agentId,
		configId,
		paneTitle: options.paneTitle,
	});

	const socket = pty.getSessionSocket(task.id);

	const ctx: agents.TemplateContext = {
		taskTitle: `${options.paneTitle}: ${task.title}`,
		taskDescription: prompt,
		projectName: project.name,
		projectPath: rootProject.path,
		worktreePath,
	};
	// A column agent runs in the same worktree, so its own launch prompt reaches
	// the prompt-submit hook under this task's id too.
	noteDev3TypedPrompt(task.id, prompt);

	let tmuxCmd: string;
	let extraEnv: Record<string, string>;
	let resolvedBaseCmd = "";
	let resolvedPermissionMode: PermissionMode | undefined;
	let resolvedAgentFamily: AgentFamily | undefined;
	let launchAccountId: string | null | undefined;
	let openCodeLaunch: agents.ResolvedAgentCommand["openCodeLaunch"];
	let openCodeSessionId: string | null = null;
	const projectEnv = await repoConfig.resolveProjectEnv(rootProject, worktreePath, { foreignCode: task.foreignCode });
	const artifactTemplateEnv = ensureArtifactTemplateEnv(project, task, worktreePath);
	const reservationKey = `${task.id}:column:${crypto.randomUUID()}`;

	try {
		// A column agent is a fresh session nobody picked an account for: it follows
		// the default, which routes when the default is Auto.
		const resolved = await agents.resolveCommandForAgent(agentId, configId, ctx, {
			skipSystemPrompt: true,
			artifactsOff: isArtifactsOffEnv(artifactTemplateEnv),
			// Names the session, so that how it was launched can be looked up when a message is addressed to it.
			sessionId: crypto.randomUUID(),
			projectEnv,
			foreignCode: task.foreignCode,
			setupPending: task.foreignCode && isSetupPending(task.id),
			autoRouting: await autoRoutingContext(project, reservationKey, projectEnv),
			// The column's own pick, else the AWS account the task itself runs on.
			bedrockProfile: agentConfig.bedrockProfile !== undefined ? agentConfig.bedrockProfile : task.bedrockProfile,
		});
		tmuxCmd = resolved.command;
		extraEnv = resolved.extraEnv;
		resolvedBaseCmd = resolved.config?.baseCommandOverride || resolved.agent?.baseCommand || "";
		resolvedPermissionMode = resolved.config?.permissionMode;
		resolvedAgentFamily = resolved.agentFamily;
		launchAccountId = resolved.resolvedAccountId;
		openCodeLaunch = resolved.openCodeLaunch;
		if (resolved.bedrockProfileMissing) await notifyBedrockProfileMissing(task);
	} catch (err) {
		releaseAutoReservation(reservationKey);
		log.error("launchColumnAgent: failed to resolve command", { error: String(err) });
		throw err;
	}
	const env = {
		...AGENT_ENV_DEFAULTS,
		...projectEnv,
		...buildAgentEnv(extraEnv, task.id),
		...artifactTemplateEnv,
	};
	await ensureAgentTrust(worktreePath, rootProject.path, resolvedBaseCmd, launchAccountId, task.foreignCode, resolvedAgentFamily, env, { project: rootProject, task });
	tmuxCmd = await applyAgentHooksToCommand(worktreePath, resolvedBaseCmd, tmuxCmd, {
		env,
		stopTarget: getPrimaryStopTarget(project.autoReviewEnabled, task.taskType),
		permissionMode: resolvedPermissionMode,
		family: resolvedAgentFamily,
	});
	if (openCodeLaunch) {
		const prepared = await prepareOpenCodeLaunch({ taskId: task.id, baseCommand: resolvedBaseCmd, cwd: worktreePath, env: openCodeServerEnv(project, task, worktreePath, env), spec: openCodeLaunch });
		tmuxCmd = prepared.command;
		Object.assign(env, prepared.passwordEnv);
		openCodeSessionId = prepared.sessionId;
	}

	let handle: AuxPaneHandle | undefined;
	try {
		const scriptPath = dev3TaskTempPath(task.id, generatedScriptName("col-agent"));
		const script = buildCmdScript(tmuxCmd, env, {
			paneTitle: options.paneTitle,
			onExitCommand: options.onExitCommand,
			agentLiveFlag: agentLiveFlag({ baseCommand: resolvedBaseCmd, family: resolvedAgentFamily, tmuxBackend: taskTerminalBackendIdentity(task) === "tmux" }),
		});
		if (openCodeSessionId) await writeOpenCodeLaunchScript(task.id, openCodeSessionId, scriptPath, script);
		else await writeLaunchScript(scriptPath, script, { private: true });

		// The seam owns placement and dedup: the `columnAgent` purpose keeps at most one
		// live pane per task, re-found by the command it was launched with, so a repeated
		// activation REPLACES the review agent — and refuses to launch if it cannot prove
		// the old one is gone. A native task never reaches tmux from here.
		handle = await openAuxPane({
			task,
			purpose: "columnAgent",
			placement: "right",
			size: "40%",
			cwd: worktreePath,
			env: { DEV3_TASK_ID: task.id, DEV3_WORKTREE_ROOT: worktreePath },
			socket,
			title: options.paneTitle,
			tmuxCommand: `bash "${scriptPath}"`,
			nativeLaunch: generatedScriptLaunch(scriptPath),
		});
		if (openCodeSessionId) {
			// A V2 pane must be findable by its id, or closing it could not stop its server.
			if (!hasStablePaneIdentity(handle)) throw new Error("OpenCode column-agent session has no stable pane identity.");
			const paneId = handle.paneId;
			const attribution = { agentCmd: resolvedBaseCmd, sessionId: openCodeSessionId, agentId, configId, agentFamily: resolvedAgentFamily };
			if (handle.backend === "tmux") {
				await data.updateTaskWith(project, task.id, (current) => ({
					updates: { sessionState: { panes: [...(current.sessionState?.panes ?? []), { ...attribution, paneId, main: false, columnAgent: true }] } },
					result: undefined,
				}));
			} else {
				await writeNativeAgentAttribution(scriptPath, attribution, { required: true });
			}
			if (openCodeLaunch?.prompt) await startOpenCodePrompt(task.id, openCodeSessionId, openCodeLaunch.prompt);
		}
	} catch (error) {
		if (openCodeSessionId) await discardOpenCodePane(task, handle, socket, openCodeSessionId);
		throw error;
	}

	recordAgentLaunch(agentId, "automation", resolvedPermissionMode);
	log.info("launchColumnAgent DONE", { taskId: task.id.slice(0, 8), backend: handle.backend, paneId: handle.paneId });
}

/** V2 runs the agent's tools in its server, not the TUI, so the server gets the task env a primary launch builds. */
export function openCodeServerEnv(project: Project, task: Task, worktreePath: string, env: Record<string, string>): Record<string, string> {
	const ports = portPool.getPortAssignments(task.id);
	return {
		...AGENT_ENV_DEFAULTS,
		...buildAgentEnv(env, task.id),
		...buildTaskLifecycleEnv(rootProjectFor(project, task), task, worktreePath),
		...(ports.length > 0 ? portPool.buildPortEnv(ports) : {}),
	};
}

/** Undoes a V2 pane whose registration or prompt failed: the pane, its entry and its server. */
export async function discardOpenCodePane(task: Task, handle: AuxPaneHandle | undefined, socket: string, sessionId: string): Promise<void> {
	if (handle && hasStablePaneIdentity(handle)) {
		await closeTaskPane(task, handle, socket).catch((error) => {
			log.warn("Could not close an unregistered OpenCode pane", { taskId: task.id.slice(0, 8), error: String(error) });
		});
		if (handle.backend === "tmux") await handlePaneExited(task.id, handle.paneId);
	}
	await stopOpenCodeServer(task.id, sessionId);
}

export function cleanupTaskTmuxState(taskId: string): void {
	cancelSetupRestore(taskId);
	// One viewer pane per dev server, all keyed under this task.
	for (const key of [...devViewerPaneIds.keys()]) {
		if (key.startsWith(`${taskId}::`)) devViewerPaneIds.delete(key);
	}
}

/**
 * On ANY pane exit the pane is already gone when the hook runs, so tmux runs the CURRENT window's
 * hook and the URL's session may be another task's or none: other tasks recording the pane are
 * reconciled too, when active, not hibernated and on the same tmux socket (pane ids are per server).
 */
export async function routePaneExited(sessionTaskId: string | null, paneId: string): Promise<void> {
	const taskIds = new Set<string>(sessionTaskId ? [sessionTaskId] : []);
	try {
		const owners: Task[] = [];
		let socket = DEFAULT_TMUX_SOCKET;
		const projects = [...await data.loadProjects(), ...await data.loadVirtualProjects()];
		for (const project of projects) {
			for (const task of await data.loadTasks(project)) {
				if (task.id === sessionTaskId) socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
				if (task.sessionState?.panes.some((pane) => pane.paneId === paneId)) owners.push(task);
			}
		}
		for (const task of owners) {
			if (ACTIVE_STATUSES.includes(task.status) && !task.hibernated && (task.tmuxSocket ?? DEFAULT_TMUX_SOCKET) === socket) taskIds.add(task.id);
		}
	} catch (err) {
		log.warn("Could not look up the owner of an exited pane (non-fatal)", { paneId, error: String(err) });
	}
	await Promise.all([...taskIds].map((id) => handlePaneExited(id, paneId)));
}

/** A pane was killed from inside tmux (no pane-exited fires): forget its agent and re-cut the task's main window. */
export async function routePaneKilled(sessionName: string): Promise<void> {
	// Resolved from the stored tasks: after an app restart no terminal may be open for this session yet.
	for (const project of [...await data.loadProjects(), ...await data.loadVirtualProjects()]) {
		const found = (await data.loadTasks(project)).find((task) => taskSessionName(task.id) === sessionName);
		if (!found) continue;
		if (found.hibernated || !ACTIVE_STATUSES.includes(found.status)) return;
		await forgetClosedAgentPanes(found.id);
		const task = await data.getTask(project, found.id);
		await reapplyMainHalfLayout(task, task.tmuxSocket ?? DEFAULT_TMUX_SOCKET);
		return;
	}
}

/**
 * The panes of `candidates` that sit in a window of this task: one holding a live recorded pane, or the
 * session's first window (where a launch starts, so the main pane lives there). Unknown windows keep every candidate.
 */
async function inTaskWindows(candidates: string[], recorded: PaneSessionEntry[], taskId: string, socket: string): Promise<string[]> {
	const windowOf = new Map((await pty.listPaneWindows(taskId, socket)).map((row) => [row.paneId, row.windowId]));
	if (windowOf.size === 0) return candidates;
	const taskWindows = new Set(recorded.flatMap((p) => (p.paneId && windowOf.get(p.paneId) ? [windowOf.get(p.paneId)!] : [])));
	const first = [...windowOf.values()].reduce((a, b) => (Number(b.slice(1)) < Number(a.slice(1)) ? b : a));
	taskWindows.add(first);
	return candidates.filter((id) => !windowOf.has(id) || taskWindows.has(windowOf.get(id)!));
}

/**
 * Called when a tmux pane exits. Reconciles sessionState against live panes
 * rather than matching by exact paneId — this handles setup panes, unmanaged
 * panes, and entries that never got a paneId assigned.
 *
 * Algorithm:
 * 1. Remove entries whose paneId is set and not in the live pane set.
 * 2. If exactly one entry has paneId=null and exactly one live pane is
 *    unmatched, assign it (the setup pane exited, leaving the real agent).
 * 3. If no live panes remain and null-paneId entries exist, remove them too.
 * 4. If no non-parked, non-hunter entry is left, park removed entries (paneId null, keeping
 *    sessionId) so Resume continues them: all when no pane is left or none is named and there is no
 *    main; else the main, the exited one and any that never got a pane. The rest and hunters drop.
 * 5. If the task-level agent belonged to a removed pane, put the surviving main
 *    pane's agent back on the task and push the update to the renderer.
 */
export async function handlePaneExited(taskId: string, exitedPaneId: string): Promise<void> {
	await reconcileSavedAgents(taskId, exitedPaneId);
	// After the reconcile, so a lone survivor promoted to main counts as the main pane.
	try {
		const { task } = await findTaskAcrossProjects(taskId);
		if (task) await reapplyMainHalfLayout(terminalIsNative(task) ? { ...task, terminalBackend: "native" } : task, task.tmuxSocket ?? DEFAULT_TMUX_SOCKET);
	} catch (err) {
		log.warn("Could not re-cut the window after a pane exit (non-fatal)", { taskId: taskId.slice(0, 8), error: String(err) });
	}
}

/**
 * Drops saved agents whose pane is closed, for the closes that name no pane: `tmux kill-pane` and `kill-window`,
 * or a kill while the app was down. Otherwise every later resume starts them again. Changes nothing unless tmux
 * lists live panes, and never throws. Why: decisions/2026/12/29/closed-agent-panes-stay-closed.md
 */
export async function forgetClosedAgentPanes(taskId: string): Promise<void> {
	await reconcileSavedAgents(taskId, null);
}

/** `exitedPaneId` null: no pane is named, so only entries whose recorded pane is gone are judged. */
async function reconcileSavedAgents(taskId: string, exitedPaneId: string | null): Promise<void> {
	if (exitedPaneId) forgetPaneExitState(taskId, exitedPaneId);
	try {
		const { task: found, project } = await findTaskAcrossProjects(taskId);
		if (!found || !project) return;
		const seen = found.sessionState?.panes ?? [];
		// A native pane is owned by its launch-script sidecar, not sessionState: only its server needs stopping.
		if (taskTerminalBackendIdentity(found) === "native") {
			if (!exitedPaneId) return;
			const owner = (await listNativeTaskAgents(found, { includeDead: true })).find((pane) => pane.paneId === exitedPaneId);
			if (owner?.sessionId) {
				try { await stopOpenCodeServer(taskId, owner.sessionId); }
				catch (error) { log.warn("Could not stop OpenCode after its native pane exited", { taskId: taskId.slice(0, 8), error: String(error) }); }
			}
			return;
		}
		if (!seen.length) return;

		// tmux is asked before the write lock is taken: a slow server must not stall every task write.
		const socket = found.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
		const livePaneIds = new Set(await pty.listPaneIds(taskId, socket));
		if (!exitedPaneId && !livePaneIds.size) return;
		// A pane the user moved to another tmux session is not closed: only a server-wide listing shows it.
		const elsewhere = new Set<string>();
		if (seen.some((p) => p.paneId && p.paneId !== exitedPaneId && !livePaneIds.has(p.paneId))) {
			try {
				for (const row of await tmux.listPanes(PANE_ID_FORMAT, { scope: "server", socket })) elsewhere.add(row.paneId);
			} catch (error) {
				log.warn("Could not list every pane of the tmux server", { taskId: taskId.slice(0, 8), error: String(error) });
				// Unless no server runs, an empty list of the task's own panes does not prove that its session is gone.
				if (!exitedPaneId || (!livePaneIds.size && !isNoTmuxServerError(error))) return;
				// Unknown is not closed, unless the whole session is gone: then every agent is parked below.
				if (livePaneIds.size) for (const pane of seen) if (pane.paneId) elsewhere.add(pane.paneId);
			}
		}
		for (const pane of seen) {
			// Closed: the named pane, and any that a non-empty listing no longer shows.
			if (!pane.paneId || (pane.paneId !== exitedPaneId && (!livePaneIds.size || livePaneIds.has(pane.paneId) || elsewhere.has(pane.paneId)))) continue;
			// The named pane was forgotten on entry, before the task lookup.
			if (pane.paneId !== exitedPaneId) forgetPaneExitState(taskId, pane.paneId);
			if (!pane.sessionId) continue;
			try { await stopOpenCodeServer(taskId, pane.sessionId); }
			catch (error) { log.warn("Could not stop OpenCode after its tmux pane exited", { taskId: taskId.slice(0, 8), error: String(error) }); }
		}
		// Only an entry without a pane can adopt one, so only then are the windows worth asking for.
		const mayAdopt = !!exitedPaneId && livePaneIds.size > 0 && seen.some(p => !p.paneId && !p.parked);
		const taskWindowPanes = new Set(mayAdopt ? await inTaskWindows([...livePaneIds], seen, taskId, socket) : []);
		const seenPaneIds = new Set(seen.flatMap(p => (p.paneId ? [p.paneId] : [])));

		// The list is reconciled as stored under the lock, so a write that landed since `found` was read is kept.
		const { task: updated, result: restoreAgent } = await data.updateTaskWith(project, taskId, (task) => {
			const panes = task.sessionState?.panes ?? [];
			if (!panes.length) return { updates: {}, result: false };

			// Parked entries belong to no live pane (a saved conversation): never adopted, never dropped.
			// Step 1: remove entries with a known paneId that is no longer alive. An id first stored after the
			// live panes were listed belongs to a pane born since, so it stays — unless it is the pane that just exited.
			let surviving = panes.filter(p => p.parked || !p.paneId || livePaneIds.has(p.paneId) || (p.paneId !== exitedPaneId && (elsewhere.has(p.paneId) || !seenPaneIds.has(p.paneId))));

			// Step 2: try to assign paneId to null entries via 1:1 matching
			const matchedIds = new Set(surviving.filter(p => p.paneId).map(p => p.paneId!));
			const unmatchedLive = [...livePaneIds].filter(id => !matchedIds.has(id));
			// With no pane named, an entry still waiting for its pane is mid-launch: left alone.
			const nullEntries = exitedPaneId ? surviving.filter(p => !p.paneId && !p.parked) : [];
			// Adopt only among panes of the task's own windows: a shell in a user's extra tab must not block it.
			const unmatchedInTaskWindows = nullEntries.length === 1 ? unmatchedLive.filter(id => taskWindowPanes.has(id)) : [];

			let adoptedFrom: (typeof panes)[number] | undefined;
			if (nullEntries.length === 1 && unmatchedInTaskWindows.length === 1) {
				adoptedFrom = nullEntries[0];
				// High confidence: the one unmatched live pane is the one null entry's agent
				const adopted = { ...nullEntries[0], paneId: unmatchedInTaskWindows[0] };
				surviving = surviving.map(p => p === nullEntries[0] ? adopted : p);
				log.info("Reconciled paneId for unmatched entry", { taskId: taskId.slice(0, 8), paneId: unmatchedInTaskWindows[0] });
			} else if (unmatchedLive.length === 0 && nullEntries.length > 0) {
				// No live panes left to match — these agents are dead
				surviving = surviving.filter(p => p.parked || !!p.paneId);
			}

			// A dev3 task's terminal agents only assist: nothing resumes them and none ever becomes its agent.
			const dev3 = isDev3Variant(task);
			// The last agent pane is gone: keep its conversation id by parking instead of dropping.
			// With no pane named, an entry still waiting for its pane is not an agent that is left.
			if (!dev3 && !surviving.some(p => !p.parked && !p.hunter && !p.columnAgent && (exitedPaneId || p.paneId))) {
				const kept = new Set(surviving);
				const main = findMainPaneEntry(panes);
				// While panes are still live, any other removed agent that had a pane was closed on its own. With
				// no pane named and no main, all are kept: an agent that comes back beats nothing to resume.
				const parks = (p: (typeof panes)[number]) => !p.paneId || !livePaneIds.size || p === main || (exitedPaneId ? p.paneId === exitedPaneId : !main);
				surviving = panes.flatMap(p => kept.has(p) ? [p] : !p.hunter && !p.columnAgent && parks(p) ? [{ ...p, paneId: null, parked: true }] : []);
			}

			// Its session outlives the last agent only through a shell someone left there: that is the user's terminal now.
			const shellLeft = dev3 && livePaneIds.size > 0 && !task.userTerminal && !surviving.some(p => p.paneId && !p.parked);

			const removed = panes.filter(p => p !== adoptedFrom && !surviving.includes(p));
			// The main pane left with one agent beside it: that agent is the task's now, or no message could reach it.
			if (!dev3) surviving = withSoleAgentAsMain(surviving);

			if (surviving.length !== panes.length || surviving.some((p, i) => p.paneId !== panes[i].paneId || p.parked !== panes[i].parked || p.main !== panes[i].main)) {
				// spawnAgentInTask writes the task-level agent. When the pane it points at is gone, restore it
				// from the surviving main pane (flagged at launch or promoted above); hunter and legacy unflagged panes never do.
				const sameAgent = (p: { agentId?: string | null; configId?: string | null }) =>
					(p.agentId ?? null) === (task.agentId ?? null) && (p.configId ?? null) === (task.configId ?? null);
				const owner = surviving.find(p => p.main && !p.parked);
				const restoreAgent = !!owner && removed.some(sameAgent) && !surviving.some(p => !p.parked && sameAgent(p));
				log.info("Reconciled sessionState after pane exit", {
					taskId: taskId.slice(0, 8),
					before: panes.length,
					after: surviving.length,
					livePanes: [...livePaneIds],
				});
				return {
					updates: {
						sessionState: { panes: surviving },
						...(shellLeft ? { userTerminal: newUserTerminal() } : {}),
						...(restoreAgent ? { agentId: owner.agentId ?? null, configId: owner.configId ?? null } : {}),
					},
					// A dev3 task's Terminal tab follows its agents, so every change reaches the renderer.
					result: restoreAgent || dev3,
				};
			}
			return { updates: {}, result: false };
		});
		if (restoreAgent) getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	} catch (err) {
		log.warn("Could not reconcile the saved agents (non-fatal)", { taskId: taskId.slice(0, 8), error: String(err) });
	}
}
