/**
 * The `<dev3-board>` snapshot dev3 appends to every message it delivers to a
 * coordinator agent.
 *
 * A coordinator's picture of the board used to be a snapshot it had to refresh
 * by hand (`COORDINATOR_PROMPT`: "not a feed"), which cost a tool call and only
 * happened when the agent remembered. The gap that actually burned: the user
 * walks the child tasks, changes things, comes back to the coordinator and asks
 * a question — and the coordinator answers from a picture taken before that walk.
 *
 * So the snapshot rides the delivery instead: `renderCoordinatorBoard` is called
 * by `coordinatorBoardEpilogue` (`src/bun/coordinator-board.ts`), which
 * `deliverToTarget` hands to `deliverAgentPrompt` as its epilogue — the one seam
 * behind immediate `dev3 message` sends, the "Send to agent" UI and scheduled fires.
 *
 * KNOWN LIMITATION: the user typing into the pane himself carries no block, since
 * those keystrokes reach the pty directly and nothing hooks that path.
 * `COORDINATOR_PROMPT` names the gap and tells a coordinator to re-read the board
 * when the user speaks to it after a silence.
 *
 * Three rules hold this together:
 *  - Board state is a PASSENGER of a turn, never its driver. Nothing here may
 *    wake an agent up; a timer that pushed the board into a pane on its own
 *    would make the coordinator chatter and burn tokens on "nothing changed".
 *  - The first board a recipient gets is whole; after that only the rows that
 *    changed ride along, and nothing at all when nothing changed. A full board
 *    on every message put ~12k characters into the model's history per report.
 *    See `decisions/2026/12/21/send-coordinator-board-changes-only.md`.
 *  - The right-hand column is how long the task has sat in its column, NOT how
 *    long its terminal has been silent. tmux's `window_activity` looked like the
 *    better signal and is not: an app-wide redraw repaints every idle shell at
 *    once, so 45 of 60 panes carry one identical timestamp that jumps in a herd.
 *    See `decisions/2026/08/25/board-age-is-column-age-not-terminal-silence.md`.
 *
 * This module holds the contract plus the pure renderer; `src/bun/coordinator-board.ts`
 * fills that contract from live task state. See
 * `decisions/2026/08/25/ride-the-board-in-on-messages-to-a-coordinator.md`.
 */

import { plainText } from "./plain-text";
import { formatTaskRef } from "./task-refs";
import { formatAge } from "./task-peek";

/** How far back a finished task still shows up in the snapshot. */
export const BOARD_FINISHED_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Safety valve, not a product limit. A real board carries 20-30 live tasks and
 * a similar number finished in a day, which is well inside this. The cap exists
 * so a filter that one day stops filtering cannot pour a 1700-row board into
 * every single turn.
 */
export const BOARD_MAX_ROWS = 100;

/** How many finished tasks a whole board lists: the rest is a count, each was news once. */
export const BOARD_FINISHED_ROWS = 5;

export interface BoardRow {
	taskId: string;
	seq: number;
	/** Set only for a task in a live variant group; drives the `:N (id)` form. */
	variantIndex: number | null;
	/** Does another live task on this board still answer to the same seq? */
	seqShared: boolean;
	title: string;
	/** `P0`…`P4`. The rows are already sorted by it, so it names what it sees. */
	priority: string;
	/** Built-in status, or the custom column's name when the task sits in one. */
	column: string;
	hibernated: boolean;
	draft: boolean;
	/** ISO time the task entered the column it is in now; null on a legacy task. */
	columnSince: string | null;
	/** ISO time the task reached completed/cancelled; null for a live task. */
	finishedAt: string | null;
}

export interface BoardSnapshot {
	/** ISO time the snapshot was taken. */
	at: string;
	projectName: string;
	live: BoardRow[];
	/** The newest {@link BOARD_FINISHED_ROWS} of them, or more when more are news. */
	finished: BoardRow[];
	/** How many finished in the window, listed or not. */
	finishedCount: number;
	/** Live rows dropped by {@link BOARD_MAX_ROWS}; never silently truncated. */
	omitted: number;
}

/** Titles are short imperatives by convention; this only catches the outliers. */
const MAX_TITLE = 64;

/**
 * How to read a board, said on the whole one only. It goes there and not just into `COORDINATOR_PROMPT`: a user can
 * replace that prompt, and a whole board is what every recipient gets first and again after a compaction dev3 sees.
 */
const INSTRUCTION =
	"Use this instead of `dev3 tasks list`. Highest priority first; the last column is when the task entered its column, not how busy its agent is. "
	+ "Later boards list only changed rows. None comes when the user types to you: after a silence, page `dev3 tasks list --open`.";

/** Only a board that shows such a row says how to address it. */
const VARIANT_INSTRUCTION = " Address a `v<index> (id)` row by that id.";

const instruction = (text: string, rows: BoardRow[]): string => text + (rows.some((row) => row.seqShared) ? VARIANT_INSTRUCTION : "");

/**
 * How a coordinator must name and address this task. A plain task travels as
 * the readable `<seq:N>`. A task whose seq is still shared by a live sibling
 * cannot: `dev3 message --task seq:N` is ambiguous there, and the id in
 * parentheses is the only address that works (see `agentReplyRef`). The variant
 * index rides along because that is what the user calls it in conversation.
 */
export function boardRef(row: BoardRow): string {
	if (!row.seqShared) return formatTaskRef(row.seq);
	const variant = row.variantIndex != null ? ` v${row.variantIndex}` : "";
	return `${formatTaskRef(row.seq)}${variant} (${row.taskId.slice(0, 8)})`;
}

/** Column names are free text when the column is a custom one. */
const MAX_COLUMN = 40;

/**
 * The right-hand column: when the task last landed where it is. Deliberately NOT
 * "quiet 41m", the wording this replaced — that promised terminal silence, and a
 * task can sit in one column for an hour with its agent typing the whole time.
 */
function activityCell(row: BoardRow, nowMs: number): string {
	// Finished wins over hibernated: once a task is done, WHEN it finished is the
	// fact the coordinator needs, and hibernation is bookkeeping about its memory.
	if (row.finishedAt !== null) {
		return `finished ${formatAge(nowMs - Date.parse(row.finishedAt))}`;
	}
	if (row.draft) return "draft, never started";
	if (row.hibernated) return "hibernated";
	if (row.columnSince === null) return "moved at an unknown time";
	return `moved ${formatAge(nowMs - Date.parse(row.columnSince))}`;
}

/** Columns are padded to the widest cell present, never to a fixed budget — the
 * padding is there so the eye finds a column, not so every board looks alike. */
function renderRows(rows: BoardRow[], nowMs: number): string[] {
	const refs = rows.map(boardRef);
	const titles = rows.map((r) => plainText(r.title, MAX_TITLE));
	const columns = rows.map((r) => plainText(r.column, MAX_COLUMN));
	const width = (cells: string[]) => Math.max(0, ...cells.map((c) => c.length));
	const refWidth = width(refs);
	const priorityWidth = width(rows.map((r) => r.priority));
	const columnWidth = width(columns);
	const titleWidth = width(titles);
	return rows.map((row, i) =>
		(`${refs[i].padEnd(refWidth)}  ${row.priority.padEnd(priorityWidth)}  `
			+ `${columns[i].padEnd(columnWidth)}  `
			+ `${titles[i].padEnd(titleWidth)}  ${activityCell(row, nowMs)}`).trimEnd(),
	);
}

/**
 * What makes a row "changed" for the delta. The relative age printed in the last
 * column is NOT part of it — it moves on every message — but the absolute times
 * it is computed from are: a task that left and re-entered a column moved.
 */
export function boardRowSignature(row: BoardRow): string {
	return JSON.stringify([
		boardRef(row),
		plainText(row.title, MAX_TITLE),
		row.priority,
		plainText(row.column, MAX_COLUMN),
		row.hibernated,
		row.draft,
		row.columnSince,
		row.finishedAt,
	]);
}

export interface BoardDelta {
	/** ISO time of this board. */
	at: string;
	/** ISO time of the board this one updates: the recipient's last delivered board. */
	since: string;
	projectName: string;
	/** Whole-board counts, so the recipient still knows the board's size. */
	liveCount: number;
	finishedCount: number;
	live: BoardRow[];
	finished: BoardRow[];
	/** Tasks that were live on the earlier board and no longer exist. */
	removed: { seq: number; taskId: string; seqShared: boolean; variantIndex: number | null }[];
	omitted: number;
}

/** Must stand alone: an agent can lose the earlier board and its explanation without dev3 knowing (Codex compacts with no hook). */
const DELTA_INSTRUCTION = "Changed rows only; all others are unchanged. Earlier board not in your context: `dev3 tasks list --open`.";

/** Render the rows of a {@link BoardDelta} as a `<dev3-board since="…">` block; "" when nothing changed. */
export function renderCoordinatorBoardDelta(delta: BoardDelta, now: Date): string {
	if (delta.live.length + delta.finished.length + delta.removed.length === 0) return "";
	const nowMs = now.getTime();
	const out: string[] = [
		`<dev3-board at="${escapeAttr(delta.at)}" since="${escapeAttr(delta.since)}" project="${escapeAttr(delta.projectName)}"`
		+ ` live="${delta.liveCount}" finished-24h="${delta.finishedCount}">`,
		instruction(DELTA_INSTRUCTION, delta.live),
		"",
		...renderRows(delta.live, nowMs),
		...delta.removed.map((row) => `${boardRef({ ...row, title: "", priority: "", column: "", hibernated: false, draft: false, columnSince: null, finishedAt: null })}  ${REMOVED_CELL}`),
	];
	if (delta.finished.length > 0) {
		out.push("");
		out.push("Finished in the last 24 hours:");
		out.push(...renderRows(delta.finished, nowMs));
	}
	if (delta.omitted > 0) {
		out.push("");
		out.push(`(${delta.omitted} more rows not shown — the board is over the ${BOARD_MAX_ROWS}-row cap.)`);
	}
	out.push("</dev3-board>");
	return out.join("\n");
}

/** The cell a deleted task's row carries in a delta. */
export const REMOVED_CELL = "deleted";

function escapeAttr(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Render the snapshot as the `<dev3-board>` block. `now` is injected so the
 * output is deterministic in tests. Returns "" for a snapshot with no rows at
 * all — an empty block is noise in every turn, and a coordinator with nothing
 * on its board learns nothing from being told so on repeat.
 */
export function renderCoordinatorBoard(snapshot: BoardSnapshot, now: Date): string {
	const rows = [...snapshot.live, ...snapshot.finished];
	if (rows.length === 0) return "";
	const nowMs = now.getTime();

	const out: string[] = [
		`<dev3-board at="${escapeAttr(snapshot.at)}" project="${escapeAttr(snapshot.projectName)}"`
		+ ` live="${snapshot.live.length}" finished-24h="${snapshot.finishedCount}">`,
		instruction(INSTRUCTION, rows),
		"",
		...renderRows(snapshot.live, nowMs),
	];

	if (snapshot.finished.length > 0) {
		out.push("");
		out.push("Finished in the last 24 hours:");
		out.push(...renderRows(snapshot.finished, nowMs));
		const older = snapshot.finishedCount - snapshot.finished.length;
		if (older > 0) out.push("", `(${older} more finished earlier: \`dev3 tasks list\`.)`);
	}

	if (snapshot.omitted > 0) {
		out.push("");
		out.push(`(${snapshot.omitted} more rows not shown — the board is over the ${BOARD_MAX_ROWS}-row cap.)`);
	}

	out.push("</dev3-board>");
	return out.join("\n");
}
