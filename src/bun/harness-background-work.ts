/**
 * What each dev3 Agent chat waits for with no turn running, for its card. In memory only: whatever runs beside a turn
 * ends with this dev3, and the chat says it anew whenever it changes.
 */
import type { HarnessBackgroundWork } from "../shared/harness-conversation";
import { visibleApprovalText } from "../shared/visible-text";
import type { WorkBeside } from "./harness/beside";

type Push = ((name: string, payload: unknown) => void) | null | undefined;

const COMMAND_CHARS = 200;
const works = new Map<string, WorkBeside>();

function viewOf({ subagents, commands, released, coordinator }: WorkBeside): HarnessBackgroundWork {
	const [first] = commands;
	return {
		subagents: subagents.length,
		commands: commands.length,
		...(released ? { released } : {}),
		...(coordinator ? { coordinator } : {}),
		...(first ? { command: visibleApprovalText(first.command).replace(/\s+/g, " ").trim().slice(0, COMMAND_CHARS), ...(first.title ? { title: first.title } : {}), elapsedMs: Math.max(0, Date.now() - Date.parse(first.startedAt)) } : {}),
	};
}

const factsOf = (work: WorkBeside | null | undefined) => (work ? JSON.stringify([work.released === true, work.subagents.map(({ id }) => id), work.commands.map(({ id }) => id), work.coordinator]) : "");

export function noteBackgroundWork(taskId: string, work: WorkBeside | null, push: Push): void {
	const same = factsOf(works.get(taskId)) === factsOf(work);
	if (work) works.set(taskId, work);
	else works.delete(taskId);
	if (!same) push?.("harnessBackgroundWork", { taskId, work: work && viewOf(work) });
}

/** By conversation key, for a view that just opened. */
export function backgroundWorkNow(): Record<string, HarnessBackgroundWork> {
	return Object.fromEntries([...works].map(([taskId, work]) => [taskId, viewOf(work)]));
}
