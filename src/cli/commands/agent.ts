import type { AgentConfiguration, CodingAgent } from "../../shared/types";
import { formatTaskRef } from "../../shared/task-refs";
import type { SpawnAgentResult } from "../../shared/conversation-handoff-model";
import type { CliResumeOutcome, ResumePaneReport } from "../../shared/agent-resume";
import type { CliAgentExitOutcome } from "../../shared/agent-exit";
import type { MainAgentOutcome } from "../../shared/main-agent";
import { LEGACY_AGENT_HANDLE_PREFIX, decodeAgentHandle } from "../../shared/agent-handle";
import {
	CLI_EXIT_CODE_AGENT_EXIT_MAIN_AGENT,
	CLI_EXIT_CODE_AGENT_EXIT_NOT_EXTRA,
	CLI_EXIT_CODE_AGENT_PROMOTE_REFUSED,
	CLI_EXIT_CODE_LAUNCH_DECLINED,
	CLI_EXIT_CODE_RESUME_ALREADY_RUNNING,
	CLI_EXIT_CODE_RESUME_UNAVAILABLE,
} from "../../shared/cli-exit-codes";
import type { ParsedArgs } from "../args";
import { expandShortId, resolveProjectId, type CliContext } from "../context";
import { rejectUnknownFlags } from "../flag-validation";
import { launchApprovalTimeoutMs, withWaitHeartbeat } from "../launch-approval";
import { selfPaneId } from "../pane-env";
import { readReasonFlag } from "../approval-reason";
import { exitError, exitUsage } from "../output";
import { sendRequest } from "../socket-client";
import { readStdin } from "../stdin";
import { singleTextInput } from "../text-input";
import { exitOnSenderError, readSenderFlag } from "./sender";

export async function handleAgent(subcommand: string | undefined, args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	if (subcommand === "list") {
		rejectUnknownFlags(args, ["json"]);
		const resp = await sendRequest(socketPath, "agent.list", {});
		if (!resp.ok) exitError(resp.error || "Failed to list agents");
		const agents = resp.data as Array<Pick<CodingAgent, "id" | "name"> & { configurations: Pick<AgentConfiguration, "id" | "name" | "model" | "effort">[] }>;
		if ("json" in args.flags) {
			process.stdout.write(`${JSON.stringify(agents, null, 2)}\n`);
		} else {
			for (const agent of agents) {
				process.stdout.write(`${agent.id}  ${agent.name}\n`);
				for (const config of agent.configurations) process.stdout.write(`  ${config.id}  ${config.name}\n`);
			}
		}
		return;
	}
	if (subcommand === "resume") return handleResume(args, socketPath, context);
	if (subcommand === "exit") return handleExit(args, socketPath, context);
	if (subcommand === "promote") return handlePromote(args, socketPath, context);
	if (subcommand === "aws-profiles") return handleAwsProfiles(args, socketPath);
	if (subcommand !== "spawn") return exitUsage("Usage: dev3 agent list [--json] | dev3 agent aws-profiles list|set ... | dev3 agent spawn [--task <id>] [--agent <id>] [--config <id>] [--prompt <text>|-] [--handoff [--from <handle>] [--close-source]] [--as-main] [--window [name]] [--reason <text>] [--json] | dev3 agent resume [--task <id>] [--allow-agent-latest] [--account <id|system>] [--as-sender <id>] [--reason <text>] [--json] | dev3 agent exit [--agent <handle> [--now]] [--task <id>] [--project <id>] [--reason <text>] [--json] | dev3 agent promote [--agent <handle>] [--task <id>] [--project <id>] [--reason <text>] [--json]");
	rejectUnknownFlags(args, ["task", "task-id", "project", "agent", "config", "prompt", "handoff", "from", "as-main", "close-source", "window", "json", "reason"]);
	if (args.positional.length) return exitUsage("agent spawn takes flags, not positional arguments");
	const rawTask = args.flags.task || args.flags["task-id"] || context?.taskId;
	if (!rawTask) return exitUsage("No task in context — pass --task <id>.");
	if (args.flags.config && !args.flags.agent) return exitUsage("--config requires --agent (see dev3 agent list).");
	let prompt = singleTextInput(args, "prompt");
	if (prompt === "-") prompt = await readStdin();
	if (prompt !== undefined && !prompt.trim()) return exitUsage("--prompt must not be empty.");
	// A bare `--window` parses as "true": the shared default tab (a literal `--window true` too).
	const windowName = "window" in args.flags ? (args.flags.window === "true" ? "Agents" : args.flags.window.trim()) : undefined;
	if (windowName === "") return exitUsage("--window needs a name or no value (the default tab is Agents).");
	const handoff = "handoff" in args.flags;
	const from = args.flags.from?.trim();
	if (args.flags.from !== undefined && (!from || from === "true")) return exitUsage("--from needs an agent handle. Copy one from `dev3 pane list --task <id>`.");
	if (from && !from.startsWith(LEGACY_AGENT_HANDLE_PREFIX) && !decodeAgentHandle(from)) return exitUsage(`"${from}" is not an agent handle. Copy one from \`dev3 pane list --task <id>\`.`);
	const closeSource = "close-source" in args.flags;
	if ((from || closeSource) && !handoff) return exitUsage("--from and --close-source need --handoff.");
	const projectId = resolveProjectId(args.flags.project, context);
	const params = {
		taskId: expandShortId(rawTask, context),
		...(projectId ? { projectId } : {}),
		...(context?.taskId ? { sourceTaskId: context.taskId } : {}),
		agentId: args.flags.agent ?? null,
		configId: args.flags.config ?? null,
		...(prompt !== undefined ? { prompt } : {}),
		handoff,
		...(from ? { handoffFrom: from } : {}),
		...("as-main" in args.flags ? { asMain: true } : {}),
		...(closeSource ? { closeSource: true } : {}),
		...(windowName ? { window: windowName } : {}),
		...readReasonFlag(args),
	};
	const json = "json" in args.flags;
	// Under --json every outcome carries `ok`, so a caller can branch on one field.
	const writeJson = (payload: object) => {
		if (json) process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
	};
	let resp;
	try {
		resp = await withWaitHeartbeat(sendRequest(socketPath, "agent.spawn", params, { timeoutMs: await launchApprovalTimeoutMs(socketPath) }));
	} catch (err) {
		if (err instanceof Error && err.message.startsWith("Socket timeout")) {
			const message = "Timed out waiting for the launch";
			writeJson({ ok: false, error: message });
			return exitError(message, "A shown dialog may still be open and a later approval can still launch the agent; one never shown is withdrawn once every waiting CLI has gone. Do not blindly retry.");
		}
		writeJson({ ok: false, error: err instanceof Error ? err.message : String(err) });
		throw err;
	}
	if (!resp.ok) {
		const message = resp.error || "Failed to spawn agent";
		writeJson({ ok: false, error: message });
		return exitError(message);
	}
	const result = resp.data as { approved: boolean; stale?: boolean; spawn?: SpawnAgentResult };
	if (!result.approved) {
		const message = result.stale ? "The target task's run ended before approval" : "User declined the launch request";
		writeJson({ ok: false, approved: false, ...(result.stale ? { stale: true } : {}), error: message });
		return exitError(message, "No agent was started.", CLI_EXIT_CODE_LAUNCH_DECLINED);
	}
	// The agent is already running here; a missing pane id must not read as a failure worth retrying.
	if (!result.spawn) {
		const message = "Unexpected response to agent spawn";
		writeJson({ ok: false, error: message });
		return exitError(message);
	}
	if (json) return writeJson({ ok: true, ...result.spawn });
	const { spawn } = result;
	process.stdout.write(`Spawned agent ${spawn.agentId ?? "default"} in pane ${spawn.paneId || "(id unknown)"} (${spawn.backend}${spawn.window ? `, tab "${spawn.window}"` : ""}).\n`);
	if (spawn.main) process.stdout.write("It is now the task's main agent.\n");
	if (spawn.closingSource) process.stdout.write(`Pane ${spawn.closingSource.paneId} (${spawn.closingSource.agent}) closes after its current turn.\n`);
	else if (closeSource) process.stdout.write("The source agent was left running: it changed, or it is still the main agent.\n");
}

/** `dev3 agent promote`: an agent pane takes over as the task's main agent. */
async function handlePromote(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["task", "task-id", "project", "agent", "reason", "json"]);
	if (args.positional.length) return exitUsage("agent promote takes flags, not positional arguments");
	const handle = args.flags.agent?.trim();
	if (args.flags.agent !== undefined && (!handle || handle === "true")) return exitUsage("--agent needs a handle. Copy one from `dev3 pane list --task <id>`.");
	if (handle && !handle.startsWith(LEGACY_AGENT_HANDLE_PREFIX) && !decodeAgentHandle(handle)) return exitUsage(`"${handle}" is not an agent handle. Copy one from \`dev3 pane list --task <id>\`.`);
	const paneId = selfPaneId();
	if (!handle && !paneId) {
		return exitError("dev3 agent promote without --agent must run inside an agent pane, and this shell has no pane id", "Pass --agent <handle> from `dev3 pane list`.", CLI_EXIT_CODE_AGENT_PROMOTE_REFUSED);
	}
	const rawTask = args.flags.task || args.flags["task-id"] || context?.taskId;
	if (!rawTask) return exitUsage("No task in context — pass --task <id>.");
	const projectId = resolveProjectId(args.flags.project, context);
	const params = {
		taskId: expandShortId(rawTask, context),
		...(projectId ? { projectId } : {}),
		...(context?.taskId ? { sourceTaskId: context.taskId } : {}),
		...(paneId ? { selfPaneId: paneId } : {}),
		...(handle ? { agentHandle: handle } : {}),
		...readReasonFlag(args),
	};
	let resp;
	try {
		resp = await withWaitHeartbeat(sendRequest(socketPath, "agent.promote", params, { timeoutMs: await launchApprovalTimeoutMs(socketPath) }));
	} catch (err) {
		if (err instanceof Error && err.message.startsWith("Socket timeout")) {
			return exitError("Timed out waiting for the main-agent request", "A shown dialog may still be open and a later approval still applies it; one never shown is withdrawn once every waiting CLI has gone. Running the same command again waits on that same request.");
		}
		throw err;
	}
	if (!resp.ok) return exitError(resp.error || "Failed to change the main agent");
	const result = resp.data as MainAgentOutcome;
	if (result.outcome === "declined") {
		return exitError(result.stale ? "The target task's run ended before approval" : "User declined changing the main agent", "Nothing changed.", CLI_EXIT_CODE_LAUNCH_DECLINED);
	}
	if (result.outcome === "refused") return exitError(result.message, undefined, CLI_EXIT_CODE_AGENT_PROMOTE_REFUSED);
	if ("json" in args.flags) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
	else if (result.already) process.stdout.write(`Pane ${result.paneId} (${result.agent}) is already the main agent of task ${formatTaskRef(result.seq)}.\n`);
	else process.stdout.write(`Pane ${result.paneId} (${result.agent}) is now the main agent of task ${formatTaskRef(result.seq)}${result.previousPaneId ? `; pane ${result.previousPaneId} keeps running as an extra agent` : ""}.\n`);
}

/**
 * `dev3 agent exit`: an extra agent ends its own session, or the main agent closes one by handle.
 * The app only schedules the exit and answers; the pane closes once its turn is over.
 */
async function handleExit(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["task", "task-id", "project", "agent", "now", "reason", "json"]);
	if (args.positional.length) return exitUsage("agent exit takes flags, not positional arguments");
	const handle = args.flags.agent?.trim();
	if (args.flags.agent !== undefined && (!handle || handle === "true")) return exitUsage("--agent needs a handle. Copy one from `dev3 pane list --task <id>`.");
	// An older dev3's handle passes through: the app says why it is refused.
	if (handle && !handle.startsWith(LEGACY_AGENT_HANDLE_PREFIX) && !decodeAgentHandle(handle)) return exitUsage(`"${handle}" is not an agent handle. Copy one from \`dev3 pane list --task <id>\`.`);
	const now = "now" in args.flags;
	if (now && args.flags.now !== "true") return exitUsage("--now takes no value.");
	if (now && !handle) return exitUsage("--now needs --agent <handle>: your own exit already runs the moment this turn ends.");
	const paneId = selfPaneId();
	if (!handle && !paneId) {
		return exitError("dev3 agent exit without --agent must run inside an agent pane, and this shell has no pane id", "Pass --agent <handle> from `dev3 pane list` to close another extra agent.", CLI_EXIT_CODE_AGENT_EXIT_NOT_EXTRA);
	}
	const rawTask = args.flags.task || args.flags["task-id"] || context?.taskId;
	if (!rawTask) return exitUsage("No task in context — pass --task <id>.");
	const projectId = resolveProjectId(args.flags.project, context);
	const params = {
		taskId: expandShortId(rawTask, context),
		...(projectId ? { projectId } : {}),
		...(context?.taskId ? { sourceTaskId: context.taskId } : {}),
		...(paneId ? { selfPaneId: paneId } : {}),
		...(handle ? { agentHandle: handle } : {}),
		...(now ? { now: true } : {}),
		...readReasonFlag(args),
	};
	let resp;
	try {
		resp = await withWaitHeartbeat(sendRequest(socketPath, "agent.exit", params, { timeoutMs: await launchApprovalTimeoutMs(socketPath) }));
	} catch (err) {
		if (err instanceof Error && err.message.startsWith("Socket timeout")) {
			return exitError("Timed out waiting for the exit request", "A shown dialog may still be open and a later approval can still schedule the exit; one never shown is withdrawn once every waiting CLI has gone. Running the same command again waits on that same request.");
		}
		throw err;
	}
	if (!resp.ok) return exitError(resp.error || "Failed to schedule the agent exit");
	const result = resp.data as CliAgentExitOutcome;
	if (result.outcome === "declined") {
		return exitError(result.stale ? "The target task's run ended before approval" : "User declined closing the agent", "Nothing was scheduled.", CLI_EXIT_CODE_LAUNCH_DECLINED);
	}
	if (result.outcome === "refused") {
		return exitError(result.message, undefined, result.reason === "main-agent" ? CLI_EXIT_CODE_AGENT_EXIT_MAIN_AGENT : CLI_EXIT_CODE_AGENT_EXIT_NOT_EXTRA);
	}
	if ("json" in args.flags) {
		process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
	} else {
		process.stdout.write(`${describeScheduledExit(result)}\n`);
	}
}

/** Says what the close waits on, so an idle-looking pane that stays open is never a mystery. */
export function describeScheduledExit(result: Extract<CliAgentExitOutcome, { outcome: "scheduled" }>): string {
	const head = result.already ? `Exit already scheduled for pane ${result.paneId} (${result.agent}).` : `Exit scheduled for pane ${result.paneId} (${result.agent}).`;
	if (result.self) return `${head} It closes after your current turn ends. End your turn now.`;
	if (result.wait === "now") return `${head} Closing it now.`;
	const latest = `or in ${formatDeadline(result.deadlineSeconds)} at the latest`;
	if (result.wait === "turn-end") return `${head} It is mid-turn: it closes when that turn ends, ${latest}. --now never cuts a running turn.`;
	return `${head} dev3 has no turn report from this agent, so it closes once a turn end is reported, ${latest}. Add --now to ask it to quit right away.`;
}

function formatDeadline(seconds: number): string {
	return seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

function describePane(pane: ResumePaneReport): string {
	const who = `${pane.agentId ?? "default agent"}${pane.configId ? ` / ${pane.configId}` : ""}`;
	const conversation = pane.mode === "fresh" ? "cannot resume — would start over"
		: pane.sessionId ? `conversation ${pane.sessionId} (${pane.mode})`
		: pane.mode === "fresh-session" ? "new conversation — none of its own survives (fresh-session)"
		: "harness's own latest conversation";
	const where = pane.status === "resumed" ? `pane ${pane.paneId ?? "(id not captured yet)"}` : pane.detail ? `${pane.status}: ${pane.detail}` : "not resumed";
	return `  #${pane.index}${pane.index === 0 ? " main " : " extra"}  ${who}  ${conversation}  ${where}\n`;
}

/** Same managed path as the terminal's Resume Session button — never a reset or a new worktree, and never the task brief again. */
async function handleResume(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["task", "task-id", "project", "allow-agent-latest", "account", "as-sender", "json", "reason"]);
	if (args.positional.length) return exitUsage("agent resume takes flags, not positional arguments");
	const accountId = parseResumeAccountFlag(args);
	// A sender's resume goes through the same approval dialog an agent's does.
	const asSender = readSenderFlag(args, "as-sender", context);
	const rawTask = args.flags.task || args.flags["task-id"] || context?.taskId;
	if (!rawTask) return exitUsage("No task in context — pass --task <id>.");
	const json = "json" in args.flags;
	const projectId = resolveProjectId(args.flags.project, context);
	const params = {
		taskId: expandShortId(rawTask, context),
		...(projectId ? { projectId } : {}),
		...(context?.taskId ? { sourceTaskId: context.taskId } : {}),
		...(asSender ? { asSender } : {}),
		allowAgentLatest: "allow-agent-latest" in args.flags,
		...(accountId !== undefined ? { accountId } : {}),
		...readReasonFlag(args),
	};
	let resp;
	try {
		resp = await withWaitHeartbeat(sendRequest(socketPath, asSender ? "agent.resumeAsSender" : "agent.resume", params, { timeoutMs: await launchApprovalTimeoutMs(socketPath) }));
	} catch (err) {
		if (err instanceof Error && err.message.startsWith("Socket timeout")) {
			return exitError("Timed out waiting for the resume", "A shown dialog may still be open and a later approval still resumes the task; one never shown is withdrawn once every waiting CLI has gone. Running the same command again waits on that same request.");
		}
		throw err;
	}
	if (!resp.ok) {
		exitOnSenderError(resp.error);
		return exitError(resp.error || "Failed to resume the task");
	}
	reportResumeOutcome(resp.data as CliResumeOutcome, json);
}

/** `--account <id|system>` on a resume: undefined keeps each pane's saved account, null is the system login. */
export function parseResumeAccountFlag(args: ParsedArgs): string | null | undefined {
	if (!("account" in args.flags)) return undefined;
	const value = args.flags.account.trim();
	if (!value || value === "true") return exitUsage("--account needs a Claude account id (see Settings → Accounts), or `system` for the default ~/.claude login.");
	return value === "system" ? null : value;
}

/** Shared with `dev3 task wake --resume`, which reports the same outcome with the same exit codes. */
export function reportResumeOutcome(result: CliResumeOutcome, json: boolean): void {
	if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
	switch (result.outcome) {
		case "resumed": {
			const { resume } = result;
			if (!json) {
				const session = resume.tmux ? ` (tmux session ${resume.tmux.session})` : "";
				process.stdout.write(`Resumed task ${formatTaskRef(resume.seq)} on ${resume.backend}${session}${resume.woke ? ", woken from hibernation" : ""}:\n`);
				for (const pane of resume.panes) process.stdout.write(describePane(pane));
			}
			return;
		}
		case "already-running":
			return exitError(`Task ${formatTaskRef(result.seq)} already has a running terminal (${result.backend}) — nothing was resumed`, "Use dev3 peek to look at it, or dev3 agent spawn to add an agent.", CLI_EXIT_CODE_RESUME_ALREADY_RUNNING);
		case "unavailable": {
			const panes = (result.panes ?? []).map((pane) => describePane(pane).trim());
			const hint = result.reason === "session-id-unknown"
				? [...panes, "Pass --allow-agent-latest to resume each harness's own latest conversation anyway."].join("\n")
				: panes.length ? panes.join("\n") : undefined;
			return exitError(`Cannot resume task ${formatTaskRef(result.seq)}: ${result.message}`, hint, CLI_EXIT_CODE_RESUME_UNAVAILABLE);
		}
		case "declined":
			return exitError(result.stale ? "The target task's run ended before approval" : "User declined the resume request", "Nothing was resumed.", CLI_EXIT_CODE_LAUNCH_DECLINED);
	}
}

interface AwsProfilesView {
	agentId: string;
	name: string;
	profiles: Array<{ name: string; awsProfile: string; region?: string; awsFiles?: Record<string, string> }>;
	defaultProfile: string | null;
}

/** `<name>=<AWS_PROFILE>[,<AWS_REGION>]` → one profile entry. */
export function parseAwsProfileSpec(spec: string): { name: string; awsProfile: string; region?: string } {
	const eq = spec.indexOf("=");
	if (eq <= 0) throw new Error(`--profile "${spec}" must look like <name>=<AWS_PROFILE>[,<AWS_REGION>].`);
	const name = spec.slice(0, eq).trim();
	const [awsProfile = "", region = "", ...extra] = spec.slice(eq + 1).split(",").map((part) => part.trim());
	if (!name || !awsProfile || extra.length) throw new Error(`--profile "${spec}" must look like <name>=<AWS_PROFILE>[,<AWS_REGION>].`);
	return { name, awsProfile, ...(region ? { region } : {}) };
}

function printAwsProfiles(view: AwsProfilesView): void {
	process.stdout.write(`${view.agentId}  ${view.name}\n`);
	if (view.profiles.length === 0) process.stdout.write("  (no profiles: the project env decides)\n");
	for (const p of view.profiles) {
		const mark = p.name === view.defaultProfile ? "*" : " ";
		const files = Object.entries(p.awsFiles ?? {}).map(([key, path]) => `  ${key}=${path}`).join("");
		process.stdout.write(`  ${mark} ${p.name}  AWS_PROFILE=${p.awsProfile}${p.region ? `  AWS_REGION=${p.region}` : ""}${files}\n`);
	}
}

/** List or replace the AWS profiles a Bedrock agent offers in the launch dialog. */
async function handleAwsProfiles(args: ParsedArgs, socketPath: string): Promise<void> {
	const action = args.positional[0];
	const json = "json" in args.flags;
	if (action === "list") {
		rejectUnknownFlags(args, ["agent", "json"]);
		const resp = await sendRequest(socketPath, "agent.awsProfiles.list", args.flags.agent ? { agentId: args.flags.agent } : {});
		if (!resp.ok) return exitError(resp.error || "Failed to list AWS profiles");
		const views = resp.data as AwsProfilesView[];
		if (json) process.stdout.write(`${JSON.stringify(views, null, 2)}\n`);
		else if (views.length === 0) process.stdout.write("No agent is on an Amazon Bedrock backend.\n");
		else views.forEach(printAwsProfiles);
		return;
	}
	if (action !== "set") return exitUsage("Usage: dev3 agent aws-profiles list [--agent <id>] [--json] | dev3 agent aws-profiles set --agent <id> (--profile <name>=<AWS_PROFILE>[,<AWS_REGION>]... | --clear) [--default <name> | --no-default] [--json]");
	rejectUnknownFlags(args, ["agent", "profile", "default", "no-default", "clear", "json"]);
	if (!args.flags.agent) return exitUsage("--agent is required (see dev3 agent aws-profiles list).");
	const specs = args.repeated?.profile ?? (args.flags.profile ? [args.flags.profile] : []);
	const clear = "clear" in args.flags;
	if (clear === specs.length > 0) return exitUsage("Pass the full list as --profile flags, or --clear to remove every profile.");
	let profiles;
	try {
		profiles = specs.map(parseAwsProfileSpec);
	} catch (err) {
		return exitUsage(err instanceof Error ? err.message : String(err));
	}
	const resp = await sendRequest(socketPath, "agent.awsProfiles.set", {
		agentId: args.flags.agent,
		profiles,
		...(args.flags.default ? { defaultProfile: args.flags.default } : "no-default" in args.flags ? { defaultProfile: null } : {}),
	});
	if (!resp.ok) return exitError(resp.error || "Failed to set AWS profiles");
	const view = resp.data as AwsProfilesView;
	if (json) process.stdout.write(`${JSON.stringify(view, null, 2)}\n`);
	else printAwsProfiles(view);
}
