/**
 * A start that the end of dev3 cut off while its worktree was being prepared goes on at the next start of dev3, once
 * and exactly as it was approved. See decisions/2026/12/27/cut-off-start-goes-on.md.
 */
import { createHash } from "node:crypto";
import { isAutoAccountId } from "../../shared/agent-accounts";
import { isExternalSenderRequester } from "../../shared/external-senders";
import { MAX_START_TRIES, type PendingHandoff, type PendingStart, type PreparationLaunch, type StartAsker } from "../../shared/pending-start";
import type { Task } from "../../shared/types";
import { createLogger } from "../logger";
import { collectProcessInfo } from "../port-scanner";
import { killProcessTree, waitForPidsGone } from "../process-reaper";
import { loadSettingsSync } from "../settings";
import type { LifecycleColumn } from "./events";

const log = createLogger("cut-off-start");

const LEFTOVER_EXIT_MS = 10_000;

export const START_CHANGED_REASON = "dev3 closed while this task was being prepared, and the task was changed before dev3 opened again, so the start was dropped. Start it again if you still want it.";
export const START_TRIES_REASON = `dev3 closed ${MAX_START_TRIES} times while this task was being prepared, so it stopped trying. Start it again when you are ready.`;

/** Everything about the task a start depends on, except its agent. */
function taskDigest(task: Task): string {
	const parts = [
		task.description, task.existingBranch, task.baseBranch, task.foreignCode, task.taskType, task.harnessThinkingLevel, task.bedrockProfile,
		task.opsWorkDir, task.opsWorktree, task.attachedRepo, task.ownWorktree, task.taskDirLocation,
	];
	return createHash("sha256").update(JSON.stringify(parts.map((part) => part ?? null))).digest("hex");
}

/** An unnamed agent is the default one, and the default may change while dev3 is closed. */
function defaultAgent(launch: PreparationLaunch | null, task: Task): string | null {
	if (launch?.agentId ?? task.agentId) return null;
	const { defaultAgentId, defaultConfigId } = loadSettingsSync();
	return JSON.stringify([defaultAgentId ?? null, defaultConfigId ?? null]);
}

/** What the write that starts a preparation keeps beside it. `task`: with the launch's own choices on it. */
export function recordStart(
	task: Task,
	runId: string,
	start: { launch: PreparationLaunch | null; origin: LifecycleColumn; asker?: StartAsker; launchSource?: PendingStart["launchSource"] },
): { pendingStart: PendingStart; pendingHandoff: PendingHandoff | null } {
	const { launch, origin, asker } = start;
	return {
		pendingStart: {
			runId, tries: 1, launch, origin,
			...(start.launchSource ? { launchSource: start.launchSource } : {}),
			approved: {
				task: taskDigest(task),
				agentId: task.agentId ?? null,
				configId: task.configId ?? null,
				accountId: task.accountId ?? null,
				defaultAgent: defaultAgent(launch, task),
			},
			...(asker ? { asker } : {}),
		},
		pendingHandoff: asker?.handoff && !isExternalSenderRequester(asker.source) ? { runId, pid: process.pid, source: asker.source, note: asker.note } : null,
	};
}

export function isCutOffStart(task: Task, runId: string): boolean {
	return task.pendingStart?.runId === runId && task.runtimeState?.runtime === "preparing" && task.runtimeState.runId === runId;
}

export function takeOverStart(task: Task, pending: PendingStart, runId: string): Pick<Task, "pendingStart" | "pendingHandoff"> {
	return {
		pendingStart: { ...pending, runId, tries: pending.tries + 1 },
		pendingHandoff: task.pendingHandoff ? { ...task.pendingHandoff, runId, pid: process.pid } : null,
	};
}

/** Whether the start kept on this card still holds. Undefined: none is kept, as on a card an older build wrote. */
export function judgeCutOffStart(task: Task): { goOn: PendingStart } | { drop: string } | undefined {
	const pending = task.pendingStart;
	if (!pending || !isCutOffStart(task, pending.runId)) return undefined;
	if (pending.tries >= MAX_START_TRIES) return { drop: START_TRIES_REASON };
	const { approved } = pending;
	// The launch itself fills in what was not named, so only a named value that differs is a change.
	const differs = (was: string | null, is: string | null | undefined) => was !== null && was !== (is ?? null);
	const changed = taskDigest(task) !== approved.task
		|| differs(approved.agentId, task.agentId)
		|| differs(approved.configId, task.configId)
		|| (!isAutoAccountId(approved.accountId) && differs(approved.accountId, task.accountId))
		|| (approved.defaultAgent !== null && approved.defaultAgent !== (defaultAgent(pending.launch, { ...task, agentId: null }) ?? null));
	return changed ? { drop: START_CHANGED_REASON } : { goOn: pending };
}

/**
 * A `git worktree add` or a copy lives on after dev3 is killed and would write into the folder as it is cleared. Both
 * name the folder on their command line, and dev3 has started nothing there yet.
 */
export async function stopCutOffProcesses(worktreePath: string): Promise<void> {
	// Windows has no `ps`: there a writer that lives on makes removing the folder fail, and the start says so.
	if (process.platform === "win32") return;
	const { cmdlines } = await collectProcessInfo({ maxAgeMs: 0 });
	const pids = [...cmdlines].filter(([, line]) => /^\S*(git|cp)\s/.test(line) && line.split(/\s/).some((word) => word === worktreePath || word.startsWith(`${worktreePath}/`))).map(([pid]) => pid);
	if (pids.length === 0) return;
	log.warn("Stopping what a cut-off start left running", { pids });
	for (const pid of pids) await killProcessTree(pid);
	// git leads its own group, and its checkout child is in it.
	const left = await waitForPidsGone(pids.flatMap((pid) => [pid, -pid]), LEFTOVER_EXIT_MS, 100);
	if (left.length > 0) throw new Error(`A process of the interrupted start still writes into ${worktreePath}, so dev3 did not touch the folder.`);
}
