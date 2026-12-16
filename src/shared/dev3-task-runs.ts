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
	logPath: string;
}

/** The last lines of a run's output, escapes stripped. */
export interface Dev3RunLog {
	exists: boolean;
	text: string;
	bytes: number;
}
