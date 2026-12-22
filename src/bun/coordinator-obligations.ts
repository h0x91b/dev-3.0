/**
 * What a terminal coordinator's messages end on: its outstanding obligations from Task Watch, then the board. A dev3
 * Agent coordinator gets the same obligations in its turn's digest (`harness/task-watch-tool.ts`) instead, so its
 * trailer stays the board alone.
 *
 * Obligations come first and the board gives way: a terminal read has about 1 KB, the board returns with the next
 * message, and the coordinator can read it any time. See decisions/2026/12/22/coordinator-obligations-digest.md.
 */
import { OBLIGATION_MAX_CHARS, renderObligations } from "../shared/task-watch-obligations";
import { isCoordinatorTask, type Task } from "../shared/types";
import { utf8Length } from "../shared/pane-input";
import { coordinatorBoardEpilogue } from "./coordinator-board";
import { boardRecipientKey, forgetBoardBaseline, noteObligationsShown, obligationsShown } from "./coordinator-board-baselines";
import { createLogger } from "./logger";
import { loadWatchMemory } from "./task-watch-memory";
import { loadAnnotatedWatchSnapshot } from "./task-watch-memory-service";

const log = createLogger("coordinator-obligations");

const OPEN = "<dev3-obligations>\n";
const CLOSE = "\n</dev3-obligations>";
const SEPARATOR = "\n\n";

/** The obligations block for the main agent of `task`, or "" when it owes nothing new. Never throws. */
export async function coordinatorObligations(task: Task, budgetBytes = Number.POSITIVE_INFINITY, now = Date.now()): Promise<string> {
	if (!isCoordinatorTask(task) || task.foreignCode) return "";
	try {
		if (!(await loadWatchMemory(task.id))) return "";
		const { items } = await loadAnnotatedWatchSnapshot({ parentRef: task.id, includeClosed: false, now });
		const recipient = boardRecipientKey(task.id);
		const wrapper = OPEN.length + CLOSE.length;
		const digest = renderObligations(items, obligationsShown(recipient), now, {
			...(Number.isFinite(budgetBytes) ? { max: Math.min(OBLIGATION_MAX_CHARS, budgetBytes - wrapper) } : {}),
			size: utf8Length,
			more: "`dev3 task watch list`",
		});
		if (!digest) return "";
		noteObligationsShown(recipient, { keys: digest.keys, at: now });
		return `${OPEN}${digest.text}${CLOSE}`;
	} catch (error) {
		log.warn("No obligations on this message", { taskId: task.id.slice(0, 8), error: String(error) });
		return "";
	}
}

/** Everything a message delivered to a coordinator ends on, within `budgetBytes`; "" for any other task. */
export async function coordinatorTrailer(
	task: Task,
	recipient: string,
	options: { obligations: boolean; budgetBytes?: number },
): Promise<string> {
	const obligations = options.obligations ? await coordinatorObligations(task, options.budgetBytes) : "";
	const board = await coordinatorBoardEpilogue(task, recipient);
	if (!obligations || !board) return obligations || board;
	const both = `${obligations}${SEPARATOR}${board}`;
	if (utf8Length(both) <= (options.budgetBytes ?? Number.POSITIVE_INFINITY)) return both;
	forgetBoardBaseline(recipient);
	return obligations;
}
