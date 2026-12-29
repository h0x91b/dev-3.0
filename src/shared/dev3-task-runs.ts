/** What a dev3 task runs without a terminal: its project's dev servers and package or make scripts. */
export type Dev3RunKind = "dev-server" | "script";

/** One run of a dev3 task, as its Output tab lists it. */
export interface Dev3RunView {
	kind: Dev3RunKind;
	/** The dev server's name, or the script's (a make target included). */
	name: string;
	running: boolean;
	/** Set once it ended on its own; null while it runs, after a stop, or when the code was not recorded. */
	exitCode: number | null;
	/** The user (or a teardown) stopped it. */
	stopped: boolean;
	startedAt: string;
	/** This start replaced the same run while it was up, so it is not news. */
	restarted: boolean;
	logPath: string;
}

/** Where a reader stands in a run's log: a new start of the run begins a new log. */
export interface Dev3RunLogCursor {
	startedAt: string;
	offset: number;
	/** The offset is in the coloured copy of the log. */
	coloured: boolean;
}

/** What a run printed since the cursor: plain text, or with its colour and style codes from a coloured copy. */
export interface Dev3RunLog {
	text: string;
	/** Pass it with the next read; null when the run has no record. */
	cursor: Dev3RunLogCursor | null;
	/** The cursor was another start's: drop what is on screen. */
	reset: boolean;
	/** Output before `text` was left out. */
	skipped: boolean;
}
