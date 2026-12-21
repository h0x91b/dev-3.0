import { isDev3Variant } from "../shared/dev3-agent";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { mainPaneEntry } from "../shared/main-pane-entry";
import { ACTIVE_STATUSES, type Task } from "../shared/types";
import { agentPidsUnder, readAgentProcessEvidence, resolveAgentExitTargets } from "./agent-graceful-exit";
import { isSameAgentProcess } from "./agent-process-signature";
import { agentPromptLedger } from "./agent-prompt-ledger";
import * as data from "./data";
import { hasChat, primaryChat } from "./harness-sender";
import { canBeMainAgent, invalidateMainAgentChoices } from "./main-agent";
import { readPaneAgentIdentity } from "./scheduled-message-author";

function formerTerminal(task: Task, paneId: string) {
	const primary = primaryChat(task);
	const entry = mainPaneEntry(task.sessionState?.panes ?? []);
	if (!primary || !hasChat(task, primary) || isDev3Variant(task) || taskTerminalBackendIdentity(task) !== "tmux"
		|| task.runtimeState?.runtime === "tearing-down" || task.hibernated || task.shuttingDown || task.preparing || !ACTIVE_STATUSES.includes(task.status)
		|| !entry || entry.paneId !== paneId || !canBeMainAgent(entry)) {
		throw new Error("This pane is no longer the former terminal agent.");
	}
	return entry;
}

/** A busy agent cannot read a quit command. Signal only its verified child process, leaving the pane and session intact. */
export async function stopFormerPrimary(projectId: string, taskId: string, paneId: string): Promise<void> {
	const project = await data.getProject(projectId);
	await agentPromptLedger.run(taskId, async () => {
		const task = await data.getTask(project, taskId);
		const entry = formerTerminal(task, paneId);
		const identity = await readPaneAgentIdentity(task, paneId);
		if (!identity.ok) throw new Error(identity.detail);
		const signature = identity.author.agentProcess;
		const pid = Number(signature.split("@")[0]);
		const target = (await resolveAgentExitTargets(task)).find((candidate) => candidate.paneId === paneId);
		const evidence = await readAgentProcessEvidence(0);
		if (!target || !evidence || !agentPidsUnder(target, evidence).includes(pid)) {
			throw new Error("Could not verify the terminal agent process.");
		}
		const current = formerTerminal(await data.getTask(project, taskId), paneId);
		if (current.agentCmd !== entry.agentCmd || current.sessionId !== entry.sessionId || !(await isSameAgentProcess(signature))) {
			throw new Error("The terminal agent changed before it could be stopped.");
		}
		process.kill(pid, "SIGTERM");
		invalidateMainAgentChoices(taskId);
	});
}
