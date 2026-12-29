import { isSetupPending } from "../../setup-failure-watch";
import { assertTaskWorkspacePresent } from "../../task-workspace-guard";
import { ACTIVE_STATUSES, getPrimaryStopTarget, taskProtocolMode } from "../../../shared/types";
import * as data from "../../data";
import * as git from "../../git";
import { folderWorkDir } from "../../task-folder";
import { taskSessionIds } from "../../task-sessions";
import * as pty from "../../pty-server";
import * as agents from "../../agents";
import { autoRoutingContext } from "../../account-router";
import * as portPool from "../../port-pool";
import * as repoConfig from "../../repo-config";
import { recordFavoriteUsages } from "../../settings";
import { assertLaunchAgentsInstalled } from "../../agent-launch-availability";
import { assertTerminalAgent } from "../../../shared/dev3-agent";
import { isArtifactsOffEnv } from "../../../shared/artifacts-switch";
import { ensureArtifactTemplateEnv } from "../../artifact-template";
import { markAgentPane } from "../../agent-prompt";
import { dev3TaskTempPath } from "../../temp-paths";
import { taskTerminalBackendIdentity } from "../../task-terminal-backend";
import { listNativeTaskAgents, writeNativeAgentAttribution } from "../../native-agent-attribution";
import type { NativeTaskAgent } from "../../../shared/types/task-lifecycle";
import { type AgentPromptDelivery } from "../../../shared/agent-prompt-delivery";
import { handoffPrompt, prepareTaskHandoff, previewTaskHandoff } from "../../conversation-handoff";
import type { HandoffSourceOption, SpawnAgentResult, TaskHandoffOptions } from "../../../shared/conversation-handoff-model";
import { mainPaneEntry, withMainPane, withSoleAgentAsMain } from "../../../shared/main-pane-entry";
import type { AgentFamily, Project, Task } from "../../../shared/types";
import { canBeMainAgent, liveTmuxPaneIds } from "../../main-agent";
import { clearedPromotions } from "../../../shared/harness-chats";
import { agentLabelFrom } from "../../extra-agent-exit";
import { closeHandoffSource, handoffSourceEntry, sourceExitTarget } from "../../handoff-takeover";
import { primaryChat, terminalIsSecondary } from "../../harness-sender";
import { hasStablePaneIdentity, nameCreatedWindow, openTaskPaneInNamedWindow, openTaskPaneWindow, AuxPaneUnavailableError, type AuxPaneHandle } from "../../task-aux-panes";
import { splitExtraAgentPane } from "../../extra-agent-split";
import { NATIVE_FIRST_PANE_ID } from "../../../shared/split-tree";
import { getPushMessage, AGENT_ENV_DEFAULTS, buildAgentEnv, buildCmdScript, generatedScriptLaunch, generatedScriptName, log, writeLaunchScript } from "../shared-pure";
import { agentLiveFlag } from "../../agent-live-flag";
import { applyAgentHooksToCommand, applyModelVersionNotice, discardOpenCodePane, ensureAgentTrust, notifyBedrockProfileMissing, openCodeServerEnv } from "./task-launch";
import { rootProjectFor } from "../../ops-worktree";
import { rememberVariantBedrockProfile } from "../../bedrock-profile-pref";
import { prepareOpenCodeLaunch, startOpenCodePrompt, writeOpenCodeLaunchScript } from "../../opencode-server";
import { assertCanAddTerminalAgent, DEV3_JOIN_TAKEOVER_REFUSAL } from "../../dev3-task-terminal";
import { tmux } from "../../tmux";
import { isDev3Variant } from "../../../shared/dev3-agent";
import { dev3TerminalAlive, openAgentTerminalSession, withDev3TerminalLock } from "./dev3-terminal";
import { markTerminalAttached } from "./task-state";

/** The ended terminal's agents keep their conversations for Resume, never their pane ids: a new terminal hands those out again. */
async function parkEndedPanes(project: Project, taskId: string): Promise<void> {
	await data.updateTaskWith(project, taskId, (current) => ({
		updates: current.sessionState?.panes.length
			? { sessionState: { panes: current.sessionState.panes.filter((pane) => !pane.hunter && !pane.columnAgent).map((pane) => ({ ...pane, paneId: null, parked: true })) } }
			: {},
		result: null,
	}));
}

type SpawnAgentParams = Parameters<typeof spawnAgentInTaskOnce>[0];

/** Where a dev3 chat leads, the first agent that joins may have to open the terminal, so joins there take turns. */
export async function spawnAgentInTask(params: SpawnAgentParams): Promise<SpawnAgentResult> {
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	if (!terminalIsSecondary(task)) return spawnAgentInTaskOnce(params);
	return withDev3TerminalLock(task.id, () => spawnAgentInTaskOnce(params));
}

async function spawnAgentInTaskOnce(params: {
	prompt?: string;
	taskId: string;
	projectId: string;
	agentId: string | null;
	configId: string | null;
	accountId?: string | null;
	/** AWS profile pick (see LaunchVariant); absent → the task's own pick. */
	bedrockProfile?: string | null;
	/** Hand the new agent a retelling of this task's newest conversation. */
	handoff?: boolean;
	/** With `handoff`: retell this agent pane's own conversation instead of the newest. tmux only. */
	handoffFromPaneId?: string;
	/** The new agent becomes the task's main agent. tmux only. */
	asMain?: boolean;
	/** With `handoff`: close the agent it came from once its current turn ends. tmux only. */
	closeSource?: boolean;
	/** The user asked for this pane from the UI: focus moves to it. Absent → background. */
	focus?: boolean;
	/** tmux only: open the pane in this named window of the task session (created when missing). */
	window?: string;
}): Promise<SpawnAgentResult> {
	log.info("→ spawnAgentInTask", {
		taskId: params.taskId.slice(0, 8), agentId: params.agentId, configId: params.configId, handoff: params.handoff === true,
		handoffFrom: params.handoffFromPaneId ?? null, asMain: params.asMain === true, closeSource: params.closeSource === true, promptChars: params.prompt?.length ?? 0,
	});

	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);

	assertCanAddTerminalAgent(task);
	// dev3's own conversation keeps the task: a joining agent only assists, beside it.
	const dev3 = isDev3Variant(task);
	if (dev3 && (params.handoff || params.handoffFromPaneId || params.asMain || params.closeSource || params.window)) {
		throw new Error(DEV3_JOIN_TAKEOVER_REFUSAL);
	}
	if (dev3 && (task.hibernated || task.preparing || task.shuttingDown || task.draft || !ACTIVE_STATUSES.includes(task.status))) {
		throw new Error("The task is not running: wake it before adding an agent.");
	}
	if (!task.worktreePath) {
		throw new Error("Task has no worktree — cannot spawn agent");
	}
	assertTaskWorkspacePresent(project, task.worktreePath, task);
	assertTerminalAgent(params.agentId);
	await assertLaunchAgentsInstalled([{ agentId: params.agentId, configId: params.configId }]);

	if ((params.handoffFromPaneId || params.closeSource) && !params.handoff) {
		throw new Error("Choosing the agent to hand off from, or closing it, needs a handoff.");
	}
	if ((params.handoffFromPaneId || params.asMain || params.closeSource) && taskTerminalBackendIdentity(task) === "native") {
		throw new Error("Taking over as the main agent, choosing the agent to hand off from and closing it need a tmux task terminal.");
	}
	const registeredAtStart = task.sessionState?.panes ?? [];
	let sourceEntry = params.handoffFromPaneId ? handoffSourceEntry(registeredAtStart, params.handoffFromPaneId) : undefined;

	// Written BEFORE the split on purpose: a conversation that cannot be retold
	// must fail with no pane opened, rather than leave a bare agent standing where
	// the user asked for a takeover.
	const handoff = params.handoff
		? await prepareTaskHandoff(task, {
			...(folderWorkDir(project, task) ? { containerDir: git.taskDir(project, task) } : {}),
			sessionIds: sourceEntry?.sessionId ? [sourceEntry.sessionId] : taskSessionIds(project, task, task.worktreePath),
		})
		: null;
	if (params.handoff && !handoff) {
		throw new Error(sourceEntry
			? `Nothing to hand over from pane ${sourceEntry.paneId}: its conversation has no parseable transcript in this worktree.`
			: "Nothing to hand over: no parseable agent transcript has been written for this task yet.");
	}

	// The source to close is the pane whose conversation was retold; closing the main agent
	// hands its role to the new one, or the task would be left with no main agent at all.
	if (params.closeSource && !sourceEntry) {
		sourceEntry = registeredAtStart.find((pane) => canBeMainAgent(pane) && !!pane.sessionId && pane.sessionId === handoff?.sessionId);
		if (!sourceEntry) throw new Error("The conversation being handed over belongs to no running agent pane, so there is no source agent to close. Nothing was started.");
	}
	// With a chat primary the terminal's main pane is not the main agent: closing it hands no role on.
	const asMain = params.asMain === true || (params.closeSource === true && !primaryChat(task) && sourceEntry === mainPaneEntry(registeredAtStart));
	const closeTarget = params.closeSource && sourceEntry ? await sourceExitTarget(task, sourceEntry) : null;

	// The pointer rides the new agent's own command line, the way a task's first
	// launch carries its description. It used to be typed into the pane afterwards
	// and held until the pane went quiet — but the hold is deferred by ANY human
	// keystroke in the task, and the user is invariably still typing in the pane he
	// spawned this from, so the pointer sat there until he pressed Enter (seq 1775).
	const rootProject = rootProjectFor(project, task);
	const ctx: agents.TemplateContext = {
		taskTitle: "",
		taskDescription: handoff ? handoffPrompt(handoff, params.prompt) : (params.prompt ?? ""),
		projectName: project.name,
		projectPath: rootProject.path,
		worktreePath: task.worktreePath,
	};

	let tmuxCmd: string;
	let extraEnv: Record<string, string>;
	let resolvedBaseCmd = "";
	let resolvedAgentFamily: AgentFamily | undefined;
	let resolvedLaunchModel: string | undefined;
	let openCodeLaunch: agents.ResolvedAgentCommand["openCodeLaunch"];
	let openCodeSessionId: string | null = null;
	let launchedAgentId = params.agentId;
	let launchedConfigId = params.configId;

	// Pre-assign a session ID for Claude so we can recover this pane later
	const freshSessionId = crypto.randomUUID();
	// Per-launch account for THIS extra pane (independent of the main pane's).
	const projectEnv = await repoConfig.resolveProjectEnv(rootProject, task.worktreePath, { foreignCode: task.foreignCode });
	const artifactTemplateEnv = ensureArtifactTemplateEnv(project, task, task.worktreePath);
	const reservationKey = `${task.id}:spawn:${freshSessionId}`;
	const cmdOptions: agents.CommandOptions = {
		sessionId: freshSessionId,
		accountId: params.accountId,
		projectEnv,
		foreignCode: task.foreignCode,
		setupPending: task.foreignCode && isSetupPending(task.id),
		bedrockProfile: params.bedrockProfile !== undefined ? params.bedrockProfile : task.bedrockProfile,
		autoRouting: await autoRoutingContext(project, reservationKey, projectEnv),
		protocolMode: taskProtocolMode(project, task),
		artifactsOff: isArtifactsOffEnv(artifactTemplateEnv),
	};
	let launchAccountId = params.accountId;
	let launchBedrockProfile: string | null | undefined;
	let projectLogin = false;
	rememberVariantBedrockProfile(project.id, [params]);

	if (params.agentId) {
		const resolved = await agents.resolveCommandForAgent(params.agentId, params.configId, ctx, cmdOptions);
		tmuxCmd = resolved.command;
		extraEnv = resolved.extraEnv;
		resolvedBaseCmd = resolved.config?.baseCommandOverride || resolved.agent?.baseCommand || "";
		resolvedAgentFamily = resolved.agentFamily;
		resolvedLaunchModel = resolved.launchModel;
		openCodeLaunch = resolved.openCodeLaunch;
		if (resolved.resolvedAccountId !== undefined) launchAccountId = resolved.resolvedAccountId;
		if (resolved.projectLoginKept) launchAccountId = undefined;
		projectLogin = !!resolved.projectLoginKept;
		launchBedrockProfile = resolved.resolvedBedrockProfile;
		if (resolved.bedrockProfileMissing) await notifyBedrockProfileMissing(task);
		launchedAgentId = resolved.agent?.id ?? params.agentId;
		launchedConfigId = resolved.config?.id ?? params.configId;
	} else {
		const resolved = await agents.resolveCommandForProject(
			rootProject,
			task.title,
			// A takeover replaces the brief: the retelling already carries the original
			// request, so re-launching on the raw description would start the work twice.
			handoff || params.prompt !== undefined ? ctx.taskDescription : task.description,
			task.worktreePath,
			undefined,
			cmdOptions,
		);
		tmuxCmd = resolved.command;
		extraEnv = resolved.extraEnv;
		resolvedBaseCmd = resolved.config?.baseCommandOverride || resolved.agent?.baseCommand || "";
		resolvedAgentFamily = resolved.agentFamily;
		resolvedLaunchModel = resolved.launchModel;
		openCodeLaunch = resolved.openCodeLaunch;
		if (resolved.resolvedAccountId !== undefined) launchAccountId = resolved.resolvedAccountId;
		if (resolved.projectLoginKept) launchAccountId = undefined;
		projectLogin = !!resolved.projectLoginKept;
		launchBedrockProfile = resolved.resolvedBedrockProfile;
		if (resolved.bedrockProfileMissing) await notifyBedrockProfileMissing(task);
		launchedAgentId = resolved.agent?.id ?? null;
		launchedConfigId = resolved.config?.id ?? null;
	}

	// Register trust / re-patch the agent's config before spawning. The primary
	// task launch does this; without it a spawned Codex pane runs against a stale
	// config.toml and crashes on the legacy-profile check (see ensureAgentTrust).
	const env: Record<string, string> = {
		...AGENT_ENV_DEFAULTS,
		...projectEnv,
		...buildAgentEnv(extraEnv, task.id),
		...artifactTemplateEnv,
	};
	await ensureAgentTrust(task.worktreePath, rootProject.path, resolvedBaseCmd, launchAccountId, task.foreignCode, resolvedAgentFamily, env, { project: rootProject, task });
	tmuxCmd = await applyAgentHooksToCommand(task.worktreePath, resolvedBaseCmd, tmuxCmd, {
		env,
		stopTarget: getPrimaryStopTarget(project.autoReviewEnabled, task.taskType),
		family: resolvedAgentFamily,
	});
	tmuxCmd = await applyModelVersionNotice(task.id, tmuxCmd, {
		agentId: launchedAgentId,
		baseCmd: resolvedBaseCmd,
		family: resolvedAgentFamily,
		launchModel: resolvedLaunchModel,
	});

	const existingPorts = portPool.getPortAssignments(task.id);
	if (existingPorts.length > 0) {
		Object.assign(env, portPool.buildPortEnv(existingPorts));
	}

	const scriptPath = dev3TaskTempPath(task.id, generatedScriptName(`spawn-${Date.now()}`));
	const socket = pty.getSessionSocket(params.taskId);

	// The extra agent joins the column right of the main pane, whatever pane has focus.
	// Not an auxiliary purpose: "+ Agent" panes coexist by design, a purpose owns one pane.
	let handle: AuxPaneHandle | undefined;
	// The terminal a chat took over from may have ended since; a terminal agent that leads has its own recovery screen instead.
	const native = taskTerminalBackendIdentity(task) === "native";
	const opensTerminal = terminalIsSecondary(task) && !(native && params.window) && !(await dev3TerminalAlive(task));
	try {
		if (openCodeLaunch) {
			const prepared = await prepareOpenCodeLaunch({ taskId: task.id, baseCommand: resolvedBaseCmd, cwd: task.worktreePath, env: openCodeServerEnv(project, task, task.worktreePath, env), spec: openCodeLaunch });
			tmuxCmd = prepared.command;
			Object.assign(env, prepared.passwordEnv);
			openCodeSessionId = prepared.sessionId;
			await writeOpenCodeLaunchScript(task.id, openCodeSessionId, scriptPath, buildCmdScript(tmuxCmd, env, { agentLiveFlag: agentLiveFlag({ baseCommand: resolvedBaseCmd, family: resolvedAgentFamily, tmuxBackend: taskTerminalBackendIdentity(task) === "tmux" }) }));
		} else {
			await writeLaunchScript(scriptPath, buildCmdScript(tmuxCmd, env, { agentLiveFlag: agentLiveFlag({ baseCommand: resolvedBaseCmd, family: resolvedAgentFamily, tmuxBackend: taskTerminalBackendIdentity(task) === "tmux" }) }), { private: true });
		}
		// A surviving session may not have been reattached since the app restarted: re-point its hooks first.
		if (params.window && !opensTerminal && taskTerminalBackendIdentity(task) === "tmux") {
			const session = pty.getSessionTmuxName(task.id);
			await pty.installPaneHooks(session, socket);
			await pty.refreshStalePaneHooks(socket, session);
		}
		if (opensTerminal) {
			// Before the agent starts: its first hook would otherwise rewrite the ended agent's conversation id.
			if (!dev3) await parkEndedPanes(project, task.id);
			handle = await openAgentTerminalSession(project, task, task.worktreePath, { tmux: `bash "${scriptPath}"`, native: generatedScriptLaunch(scriptPath) });
			if (params.window) await nameCreatedWindow(handle.paneId, params.window, socket);
		} else if (params.window) {
			handle = await openTaskPaneInNamedWindow({
				task,
				placement: "right",
				size: "",
				cwd: task.worktreePath,
				env: { DEV3_TASK_ID: task.id, DEV3_WORKTREE_ROOT: task.worktreePath },
				socket,
				tmuxCommand: `bash "${scriptPath}"`,
				nativeLaunch: generatedScriptLaunch(scriptPath),
				windowName: params.window,
			});
		} else {
			// The handoff and trust steps above are slow: panes may have been registered since `task` was read.
			// A main agent that left takes its entry with it: a lone survivor anchors as main, several extras have none.
			const stored = (await data.getTask(project, task.id)).sessionState?.panes ?? [];
			const registered = dev3 ? stored : withSoleAgentAsMain(stored);
			// A dev3 task's terminal has no main agent: the first agent that joined anchors the layout.
			const main = dev3 ? registered.find((pane) => !!pane.paneId && !pane.parked) : mainPaneEntry(registered);
			if (dev3 && !main) {
				// Only the user's own shell is there: the agent opens beside it, never inside its window.
				handle = await openTaskPaneWindow({
					task,
					placement: "right",
					size: "",
					cwd: task.worktreePath,
					env: { DEV3_TASK_ID: task.id, DEV3_WORKTREE_ROOT: task.worktreePath },
					socket,
					tmuxCommand: `bash "${scriptPath}"`,
					nativeLaunch: generatedScriptLaunch(scriptPath),
					windowName: "agent",
				});
				if (params.focus && handle.paneId) await tmux.selectWindow(handle.paneId, { socket, bestEffort: true });
			} else {
				handle = await splitExtraAgentPane({
					task,
					mainPaneId: native ? NATIVE_FIRST_PANE_ID : main?.paneId ?? null,
					extraPaneIds: native
						? (await listNativeTaskAgents(task)).map((agent) => agent.paneId)
						: registered.filter((pane) => pane !== main).flatMap((pane) => (pane.paneId ? [pane.paneId] : [])),
					cwd: task.worktreePath,
					env: { DEV3_TASK_ID: task.id, DEV3_WORKTREE_ROOT: task.worktreePath },
					socket,
					tmuxCommand: `bash "${scriptPath}"`,
					nativeLaunch: generatedScriptLaunch(scriptPath),
					focus: params.focus === true,
				});
			}
		}
		// A V2 pane must be findable by its id, or closing it could not stop its server.
		if (openCodeSessionId && !hasStablePaneIdentity(handle)) throw new Error("OpenCode session could not be registered because the new pane has no stable identity.");
	} catch (err) {
		if (openCodeSessionId) await discardOpenCodePane(task, handle, socket, openCodeSessionId);
		log.error("spawnAgentInTask failed", { taskId: params.taskId.slice(0, 8), error: String(err) });
		throw new Error(
			err instanceof AuxPaneUnavailableError
				? "Failed to spawn agent: the task terminal is not running, so there is no pane to split — start the task first."
				: `Failed to spawn agent: ${err instanceof Error ? err.message : String(err)}`,
		);
	}

	const newPaneId = handle.paneId || null;
	if (handle.backend === "tmux" && newPaneId) void markAgentPane(socket, newPaneId);

	// sessionState.panes is the tmux pane registry — recovery and `handlePaneExited`
	// reconcile it against live tmux panes. A native pane is owned by the coordinator
	// record instead, so writing it here would leave a phantom entry forever.
	const paneEntry = {
		main: false,
		paneId: newPaneId,
		agentCmd: resolvedBaseCmd,
		sessionId: openCodeSessionId ?? (agents.supportsPreAssignedSessionId(resolvedBaseCmd, resolvedAgentFamily) ? freshSessionId : null),
		agentId: launchedAgentId,
		configId: launchedConfigId,
		accountId: launchAccountId,
		agentFamily: resolvedAgentFamily,
		...(launchBedrockProfile !== undefined ? { bedrockProfile: launchBedrockProfile } : {}),
		...(projectLogin ? { projectLogin: true } : {}),
		...(params.window ? { window: params.window } : {}),
	};
	// The first pane of a native terminal is the task's recorded first agent, so there the agent is stored like a launched one.
	const nativeFirst = opensTerminal && handle.backend === "native";
	if (handle.backend === "native" && (!nativeFirst || openCodeSessionId)) {
		const { sessionId, paneId: _paneId, bedrockProfile: _bedrockProfile, projectLogin: _projectLogin, ...attribution } = paneEntry;
		await writeNativeAgentAttribution(scriptPath, openCodeSessionId ? { ...attribution, sessionId } : attribution, { required: !!openCodeSessionId });
	}
	let tookMain = false;
	try {
		// A lone agent left behind by a closed main pane is the task's own: flag it before a second one joins.
		const storedPanes = (await data.getTask(project, task.id)).sessionState?.panes ?? [];
		// A dev3 task keeps no parked agents (nothing resumes them) and never hands its role to one.
		const existingPanes = dev3 ? storedPanes.filter((pane) => !pane.parked) : opensTerminal ? storedPanes : withSoleAgentAsMain(storedPanes);
		const appended = [...existingPanes, paneEntry];
		const promoted = asMain && newPaneId && handle.backend === "tmux" ? withMainPane(appended, newPaneId) : null;
		tookMain = !!promoted;
		const updates = {
			// The task-level agent is the one Start Fresh relaunches; a dev3 task's stays dev3.
			...(dev3 ? {} : { agentId: launchedAgentId, configId: launchedConfigId }),
			...(handle.backend === "tmux" ? { sessionState: { panes: promoted ?? appended } } : nativeFirst ? { sessionState: { panes: [{ ...paneEntry, main: true, paneId: null }, ...existingPanes.map((pane) => ({ ...pane, main: false }))] } } : {}),
		};
		// A new main agent also outranks a chat still waiting on its summary to take the role.
		const updated = !promoted
			? await data.updateTask(project, task.id, updates)
			: (await data.updateTaskWith(project, task.id, (current) => ({
				updates: { ...updates, ...(current.primaryChatId ? { primaryChatId: null } : {}), ...clearedPromotions(current) },
				result: null,
			}))).task;
		if (asMain && !tookMain) log.warn("The new agent could not take over as main: its pane has no id", { taskId: params.taskId.slice(0, 8) });
		getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
		if (opensTerminal) await markTerminalAttached(project, updated);
		if (openCodeSessionId && openCodeLaunch?.prompt) await startOpenCodePrompt(task.id, openCodeSessionId, openCodeLaunch.prompt);
		log.info("Recorded the spawned agent", {
			taskId: params.taskId.slice(0, 8),
			backend: handle.backend,
			paneCount: handle.backend === "tmux" ? existingPanes.length + 1 : existingPanes.length,
		});
	} catch (err) {
		// An unregistered V2 pane would keep a server nobody can stop: undo it instead.
		if (openCodeSessionId) {
			await discardOpenCodePane(task, handle, socket, openCodeSessionId);
			throw new Error(`OpenCode session could not be registered to its pane; the pane was closed: ${String(err)}`);
		}
		log.error("Failed to append pane to sessionState (non-fatal)", { error: String(err) });
	}

	// Bump the favorite usage counter if this launched combo is starred (best-effort).
	void recordFavoriteUsages([{ agentId: launchedAgentId, configId: launchedConfigId, bedrockProfile: cmdOptions.bedrockProfile }]);

	let handoffResult: SpawnAgentResult["handoff"] = null;
	if (handoff) {
		// Nothing is typed and nothing waits: the pointer went in as the launch
		// prompt above, so it is the agent's first turn the moment it boots. Typing
		// into the pane is what could not be timed — the launch cannot miss.
		const delivery: AgentPromptDelivery = { status: "delivered", reason: "launch-prompt" };
		handoffResult = { path: handoff.path, chars: handoff.chars, source: handoff.source, delivery };
		log.info("Handed the conversation to the spawned agent", {
			taskId: params.taskId.slice(0, 8),
			chars: handoff.chars,
			delivery: delivery.status,
		});
	}

	const closingSource = closeTarget ? await closeHandoffSource(project, task.id, closeTarget) : null;

	log.info("← spawnAgentInTask done", { taskId: params.taskId.slice(0, 8) });
	return {
		paneId: handle.paneId,
		backend: handle.backend,
		agentId: launchedAgentId,
		configId: launchedConfigId,
		...(params.window ? { window: params.window } : {}),
		handoff: handoffResult,
		main: tookMain,
		closingSource,
	};
}

/**
 * What a handoff from this task would retell. Answered from the transcripts on
 * disk, so a task whose agent never wrote one gets a plain null and the picker
 * offers nothing rather than an option that would fail on click.
 */
export async function previewTaskHandoffHandler(params: { taskId: string; projectId: string }): Promise<TaskHandoffOptions | null> {
	const project = await data.getProject(params.projectId);
	const task = await data.getTask(project, params.taskId);
	try {
		const newest = await previewTaskHandoff(task, { sessionIds: taskSessionIds(project, task, task.worktreePath) });
		if (!newest) return null;
		return { newest, sources: await handoffSources(task) };
	} catch (error) {
		log.warn("previewTaskHandoff failed; offering no handoff", { taskId: params.taskId.slice(0, 8), error: String(error) });
		return null;
	}
}

/** Each live agent pane's own conversation, main first. A pane whose transcript cannot be read is left out. */
async function handoffSources(task: Task): Promise<HandoffSourceOption[]> {
	if (taskTerminalBackendIdentity(task) === "native") return [];
	const panes = task.sessionState?.panes ?? [];
	const live = await liveTmuxPaneIds(task);
	const candidates = panes.filter((pane) => canBeMainAgent(pane) && !!pane.sessionId && live.includes(pane.paneId!));
	if (candidates.length === 0) return [];
	// With a chat primary no terminal pane is the main agent.
	const main = primaryChat(task) ? undefined : mainPaneEntry(panes);
	const agents = await agentsList();
	const sources = await Promise.all(candidates.map(async (pane): Promise<HandoffSourceOption | null> => {
		const preview = await previewTaskHandoff(task, { sessionIds: [pane.sessionId!] }).catch(() => null);
		return preview ? { paneId: pane.paneId!, main: pane === main, agent: agentLabelFrom(agents, pane), preview } : null;
	}));
	return sources.filter((source): source is HandoffSourceOption => source !== null).sort((a, b) => Number(b.main) - Number(a.main));
}

async function agentsList() {
	return agents.getAllAgents().catch(() => []);
}

/** The "+ Agent" and bug-hunter panes of a native task, which sessionState.panes does not record. */
export async function getNativeTaskAgents(params: { taskId: string; projectId: string }): Promise<NativeTaskAgent[]> {
	try {
		const project = await data.getProject(params.projectId);
		return await listNativeTaskAgents(await data.getTask(project, params.taskId));
	} catch (error) {
		log.warn("getNativeTaskAgents failed", { taskId: params.taskId.slice(0, 8), error: String(error) });
		return [];
	}
}
