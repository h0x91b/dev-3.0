/**
 * What a chat still does with no turn running: its subagents, the background commands whose end it waits for,
 * and a question its coordinator has. Read
 * from the run ledger, where the desks that run them write. The card, Task Watch and automations all ask here.
 */
import { awaitedCommands, type CommandRecord, commandAlive, commandState } from "./command-state";
import { lastRunHeld, type LedgerRecord } from "./ledger";
import { questionState } from "./questions";
import { liveSubagents, subagentAlive, type SubagentRecord, subagentState } from "./subagent-state";

export interface WorkBeside {
	subagents: SubagentRecord[];
	commands: CommandRecord[];
	/** Its question waits for the task's coordinator, and nothing here waits for the user. */
	coordinator?: { seq: number; asked?: true };
	/** They run, but the card waits for them no longer. */
	released?: true;
}

/** Null when nothing goes on that would wake the agent. After the user's Stop or a failed run a command's end wakes nobody. */
export function workBeside(records: readonly LedgerRecord[], dir: string): WorkBeside | null {
	const subagents = liveSubagents(records);
	const running = awaitedCommands(records);
	const commands = running.length && !lastRunHeld(records, dir) ? running : [];
	const coordinator = heldByCoordinator(records);
	return subagents.length || commands.length || coordinator ? { subagents, commands, ...(coordinator ? { coordinator } : {}) } : null;
}

function heldByCoordinator(records: readonly LedgerRecord[]): WorkBeside["coordinator"] {
	const { open } = questionState(records);
	const held = open[0]?.coordinator;
	return held && open.every((question) => question.coordinator) ? { seq: held.seq, ...(open.every((question) => question.coordinator?.asked) ? { asked: true as const } : {}) } : undefined;
}

/** The commands a card let go of while they still run: it says so, instead of looking finished. */
export function releasedWork(records: readonly LedgerRecord[]): WorkBeside | null {
	const commands = commandState(records).commands.filter((command) => command.released && commandAlive(command));
	return commands.length ? { subagents: [], commands, released: true } : null;
}

/** At boot: results that start the next turn by themselves, of work that ended or died with an earlier dev3. */
export function resultsDue(records: readonly LedgerRecord[], dir: string): boolean {
	const commands = commandState(records);
	const subagents = subagentState(records);
	const due = commands.notices.some(({ end }) => !end.quiet) || commands.commands.some((command) => !command.end && !commandAlive(command))
		|| subagents.notices.some(({ quiet }) => !quiet) || subagents.children.some((child) => !child.end && !subagentAlive(child));
	return due && !lastRunHeld(records, dir);
}
