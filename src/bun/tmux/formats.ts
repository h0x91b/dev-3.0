/**
 * Typed tmux `-F` format declarations and the ONE parser for their output.
 *
 * Every format the app hands to tmux is declared here as an ordered, typed
 * field list; TmuxClient turns a declaration into the `-F` argument and parses
 * stdout back into typed rows. Convention: a single separator (TAB) across all
 * formats, replacing the space / `|` / `\x1f` conventions that used to coexist.
 *
 * Free-text fields (titles, names, commands) that may contain the separator
 * must be declared LAST via `.tail()` — the parser rejoins everything after
 * the fixed fields, so an embedded TAB cannot shift the typed columns. Only
 * one tail field per format, by construction.
 */

import { TMUX_MAIN_HALF_ARRANGEMENT_OPTION, TMUX_MAIN_HALF_LAYOUT_OPTION, TMUX_WINDOW_NAME_OPTION } from "./constants";

export const TMUX_FORMAT_SEPARATOR = "\t";

type FieldKind = "string" | "number" | "flag" | "tail";

interface FieldDef {
	key: string;
	variable: string;
	kind: FieldKind;
}

export interface TmuxFormat<T> {
	/** The `-F` argument: `#{a}\t#{b}\t…`. */
	readonly formatString: string;
	readonly fields: readonly FieldDef[];
	/** Parse one output line; null when it has fewer columns than declared. */
	parseLine(line: string): T | null;
	/** Parse full stdout: one row per non-empty line, malformed lines dropped. */
	parse(stdout: string): T[];
}

class TmuxFormatImpl<T> implements TmuxFormat<T> {
	readonly formatString: string;
	readonly fields: readonly FieldDef[];

	constructor(fields: readonly FieldDef[]) {
		this.fields = fields;
		this.formatString = fields.map((f) => `#{${f.variable}}`).join(TMUX_FORMAT_SEPARATOR);
	}

	parseLine(line: string): T | null {
		const parts = line.split(TMUX_FORMAT_SEPARATOR);
		if (parts.length < this.fields.length) return null;
		const row: Record<string, string | number | boolean> = {};
		for (let i = 0; i < this.fields.length; i++) {
			const field = this.fields[i];
			const raw = field.kind === "tail"
				? parts.slice(i).join(TMUX_FORMAT_SEPARATOR)
				: parts[i];
			switch (field.kind) {
				case "number": {
					const n = Number(raw);
					row[field.key] = Number.isNaN(n) ? 0 : n;
					break;
				}
				case "flag":
					row[field.key] = raw === "1";
					break;
				default:
					row[field.key] = raw;
			}
		}
		return row as T;
	}

	parse(stdout: string): T[] {
		const rows: T[] = [];
		for (const line of stdout.split("\n")) {
			// Only skip truly empty lines — trimming would eat the separator in
			// front of an EMPTY trailing field (e.g. an unset pane title) and
			// silently drop the whole row as "too few columns".
			if (!line) continue;
			const row = this.parseLine(line);
			if (row !== null) rows.push(row);
		}
		return rows;
	}
}

class TmuxFormatBuilder<T extends object> {
	private constructor(private readonly fields: FieldDef[]) {}

	static create(): TmuxFormatBuilder<object> {
		return new TmuxFormatBuilder([]);
	}

	private add<K extends string, V>(key: K, variable: string, kind: FieldKind): TmuxFormatBuilder<T & Record<K, V>> {
		if (this.fields.some((f) => f.kind === "tail")) {
			throw new Error(`tmux format: field "${key}" declared after a tail field`);
		}
		return new TmuxFormatBuilder<T & Record<K, V>>([...this.fields, { key, variable, kind }]);
	}

	string<K extends string>(key: K, variable: string): TmuxFormatBuilder<T & Record<K, string>> {
		return this.add<K, string>(key, variable, "string");
	}

	number<K extends string>(key: K, variable: string): TmuxFormatBuilder<T & Record<K, number>> {
		return this.add<K, number>(key, variable, "number");
	}

	/** tmux boolean flag variable — `"1"` parses to true, anything else false. */
	flag<K extends string>(key: K, variable: string): TmuxFormatBuilder<T & Record<K, boolean>> {
		return this.add<K, boolean>(key, variable, "flag");
	}

	/**
	 * Final free-text field — consumes the rest of the line, so an embedded
	 * separator in its value cannot shift the preceding typed columns.
	 */
	tail<K extends string>(key: K, variable: string): TmuxFormatBuilder<T & Record<K, string>> {
		return this.add<K, string>(key, variable, "tail");
	}

	build(): TmuxFormat<T> {
		return new TmuxFormatImpl<T>(this.fields);
	}
}

export function tmuxFormat(): TmuxFormatBuilder<object> {
	return TmuxFormatBuilder.create();
}

/** Extract the row type of a format declaration. */
export type TmuxFormatRow<F> = F extends TmuxFormat<infer T> ? T : never;

// ── Format declarations ─────────────────────────────────────────────

/** Bare pane id per line (`%N`). */
export const PANE_ID_FORMAT = tmuxFormat().string("paneId", "pane_id").build();

/** Pane id + the pid of the process the pane was started with — graceful-exit polling. */
export const PANE_ID_PID_FORMAT = tmuxFormat().string("paneId", "pane_id").number("panePid", "pane_pid").build();

/** The server's socket path and pid — the two parts of a pane's `$TMUX` that name a server. */
export const SERVER_IDENTITY_FORMAT = tmuxFormat().string("socketPath", "socket_path").number("serverPid", "pid").build();

/** Pane id + root process pid — port/resource scanning. */
export const PANE_PID_FORMAT = tmuxFormat().number("panePid", "pane_pid").build();

/**
 * Server-wide pane pids (`list-panes -a`). Session name is free text set by
 * users' own tmux usage too, so it rides as the tail field.
 */
export const ALL_PANE_PIDS_FORMAT = tmuxFormat()
	.number("panePid", "pane_pid")
	.tail("sessionName", "session_name")
	.build();

/**
 * One atomic sighting per pane: its id, liveness, THIS server's generation token, and the
 * session holding it. Reading the token here rather than in a second command is what stops
 * a restart from pairing one generation's pane with another's token.
 */
export const PANE_SIGHTING_FORMAT = tmuxFormat()
	.string("paneId", "pane_id")
	.flag("dead", "pane_dead")
	.string("serverToken", "@dev3_server_token")
	.tail("sessionName", "session_name")
	.build();

/** Pane id + the command the pane was started with — viewer-pane discovery. */
export const PANE_START_COMMAND_FORMAT = tmuxFormat()
	.string("paneId", "pane_id")
	.tail("startCommand", "pane_start_command")
	.build();

/** Pane id and pid, its session and the command it was started with — which session an agent's pane sits in. */
export const PANE_SESSION_COMMAND_FORMAT = tmuxFormat()
	.string("paneId", "pane_id")
	.number("panePid", "pane_pid")
	.flag("dead", "pane_dead")
	.string("sessionName", "session_name")
	.tail("startCommand", "pane_start_command")
	.build();

/** Pane pid + current foreground command - the Repo terminal's busy check. */
export const PANE_PID_COMMAND_FORMAT = tmuxFormat()
	.number("panePid", "pane_pid")
	.tail("currentCommand", "pane_current_command")
	.build();

/** What each pane runs and where it sits: the busy check of a task's terminal. */
export const TASK_PANE_COMMAND_FORMAT = tmuxFormat()
	.string("windowId", "window_id")
	.string("paneId", "pane_id")
	.flag("agent", "@dev3_agent")
	.number("panePid", "pane_pid")
	.tail("currentCommand", "pane_current_command")
	.build();

/** Every pane of a session with its tab's number and name: what dev3 Agent's `read_terminal` lists and picks from. */
export const TERMINAL_READ_FORMAT = tmuxFormat()
	.string("windowId", "window_id")
	.number("windowIndex", "window_index")
	.flag("windowActive", "window_active")
	.string("customName", TMUX_WINDOW_NAME_OPTION)
	.string("paneId", "pane_id")
	.number("paneIndex", "pane_index")
	.flag("paneActive", "pane_active")
	.string("hostShort", "host_short")
	.string("host", "host")
	.string("name", "window_name")
	.tail("title", "pane_title")
	.build();

/** Pane id + current foreground command — running-tool discovery (yazi). */
export const PANE_CURRENT_COMMAND_FORMAT = tmuxFormat()
	.string("paneId", "pane_id")
	.tail("currentCommand", "pane_current_command")
	.build();

/** Pane id + copy-mode flag — exit-copy-mode sweep. */
export const PANE_IN_MODE_FORMAT = tmuxFormat()
	.string("paneId", "pane_id")
	.flag("inMode", "pane_in_mode")
	.build();

/** Copy-mode flag plus the key table it reads (`emacs` / `vi`) — leaving copy-mode for typed keys. */
export const PANE_COPY_MODE_FORMAT = tmuxFormat()
	.string("paneId", "pane_id")
	.flag("inMode", "pane_in_mode")
	.string("modeKeys", "mode-keys")
	.build();

/**
 * Copy-mode search state — the terminal ⌘F bar. `search_count` goes STALE
 * after a miss (tmux keeps the previous hit's number), so consumers must
 * gate on `present`: matches = present ? count : 0.
 */
export const SEARCH_STATE_FORMAT = tmuxFormat()
	.flag("present", "search_present")
	.number("count", "search_count")
	.build();

/**
 * Window overview for the layout snapshot (`getTmuxLayout`). `window_layout`
 * never contains a tab (classic string or tmux 3.8 JSON), so only the
 * free-text window name needs the tail slot.
 */
export const WINDOW_OVERVIEW_FORMAT = tmuxFormat()
	.number("index", "window_index")
	.flag("active", "window_active")
	.number("panes", "window_panes")
	.flag("zoomed", "window_zoomed_flag")
	.string("layout", "window_layout")
	.tail("name", "window_name")
	.build();

/** Per-pane geometry + command for the layout snapshot (`list-panes -s`). */
export const PANE_GEOMETRY_FORMAT = tmuxFormat()
	.number("windowIndex", "window_index")
	.string("paneId", "pane_id")
	.flag("active", "pane_active")
	.number("left", "pane_left")
	.number("top", "pane_top")
	.number("width", "pane_width")
	.number("height", "pane_height")
	.string("command", "pane_current_command")
	.tail("title", "pane_title")
	.build();

/**
 * Every pane of a session with its window, cell geometry, agent tag and launch
 * command — what `dev3 pane run` needs to pick which pane to split (seq 2124).
 */
export const PANE_SPLIT_LAYOUT_FORMAT = tmuxFormat()
	.string("windowId", "window_id")
	.string("paneId", "pane_id")
	.number("width", "pane_width")
	.number("height", "pane_height")
	.flag("dead", "pane_dead")
	.string("agentTag", "@dev3_agent")
	.tail("startCommand", "pane_start_command")
	.build();

/**
 * Every pane of a session with its activity and its window's zoom flag, the main-half layout dev3 last
 * applied to that window, how it arranged the right half and the window's current layout: what the main-half layout
 * needs to decide whether it may re-cut a window.
 */
export const MAIN_HALF_LAYOUT_FORMAT = tmuxFormat()
	.string("windowId", "window_id")
	.flag("windowActive", "window_active")
	.number("paneIndex", "pane_index")
	.string("paneId", "pane_id")
	.flag("paneActive", "pane_active")
	.flag("zoomed", "window_zoomed_flag")
	.string("stored", TMUX_MAIN_HALF_LAYOUT_OPTION)
	.string("arrangement", TMUX_MAIN_HALF_ARRANGEMENT_OPTION)
	.string("layout", "window_layout")
	.build();

/** A window's id and its size in cells. */
export const WINDOW_SIZE_FORMAT = tmuxFormat()
	.string("windowId", "window_id")
	.number("width", "window_width")
	.number("height", "window_height")
	.build();

/**
 * Everything a read-only pane capture must report about a pane, in one sweep. No free-text
 * field, so there is no tail slot: a capture deliberately carries no title, command, or any
 * other process fact.
 */
export const PANE_CAPTURE_FORMAT = tmuxFormat()
	.string("paneId", "pane_id")
	.number("width", "pane_width")
	.number("height", "pane_height")
	.flag("dead", "pane_dead")
	.number("pid", "pane_pid")
	// tmux exposes no per-process start time (`pane_start_time` is empty), so the
	// server's session-creation epoch is the closest thing to a start signature:
	// it changes when the whole server does, which is when `%N` ids restart.
	.number("serverEpoch", "session_created")
	.number("historySize", "history_size")
	.flag("alternateScreen", "alternate_on")
	.build();

/**
 * Pane list for the narrow-viewport pane switcher. `pane_title` defaults to
 * the hostname, so `host_short` rides along to detect an unset title.
 */
export const PANE_SWITCHER_FORMAT = tmuxFormat()
	.string("paneId", "pane_id")
	.flag("active", "pane_active")
	.flag("zoomed", "window_zoomed_flag")
	.string("command", "pane_current_command")
	.string("hostShort", "host_short")
	.tail("title", "pane_title")
	.build();

/**
 * Pane list for `dev3 peek` — liveness plus the freshest activity time tmux can
 * give. There is deliberately no per-pane activity variable in the format:
 * `pane_last_activity` / `pane_activity` do not exist (verified against a live
 * tmux 3.6a), so `windowActivity` (epoch seconds, per WINDOW) is the honest
 * signal and peek labels it as window-level.
 */
export const PEEK_PANE_FORMAT = tmuxFormat()
	.string("paneId", "pane_id")
	.flag("active", "pane_active")
	.flag("dead", "pane_dead")
	.flag("alternateScreen", "alternate_on")
	.number("windowActivity", "window_activity")
	.string("command", "pane_current_command")
	.string("hostShort", "host_short")
	.tail("title", "pane_title")
	.build();

/**
 * Every pane of a session with the window it sits in — enough to close a window
 * safely: which one is active, and whether it holds an agent pane (`@dev3_agent`).
 */
export const WINDOW_PANE_FORMAT = tmuxFormat()
	.string("windowId", "window_id")
	.flag("windowActive", "window_active")
	.string("paneId", "pane_id")
	.flag("agent", "@dev3_agent")
	.build();

/**
 * Window list for the in-app window navigator (desktop rail/tabs and the
 * narrow switcher). Pane fields describe each window's ACTIVE pane; `pane_title`
 * defaults to the hostname, so both of its forms ride along to detect an unset title.
 */
export const WINDOW_SWITCHER_FORMAT = tmuxFormat()
	.string("windowId", "window_id")
	.number("index", "window_index")
	.flag("active", "window_active")
	.number("panes", "window_panes")
	.number("activity", "window_activity")
	.flag("bell", "window_bell_flag")
	.string("hostShort", "host_short")
	.string("host", "host")
	.string("name", "window_name")
	.string("customName", "@dev3_window_name")
	// The zoom-independent layout; neither the classic string nor the JSON of tmux 3.8 holds a tab.
	.string("layout", "window_layout")
	.tail("title", "pane_title")
	.build();

/**
 * What names a window: its `@dev3_window_name` and, only while automatic-rename is off,
 * `window_name`. With it on, `window_name` is just the running command (`zsh`).
 * Free text rides in `customName` and the tail, as in WINDOW_SWITCHER_FORMAT.
 */
export const WINDOW_NAME_FORMAT = tmuxFormat()
	.string("windowId", "window_id")
	.number("index", "window_index")
	.flag("autoRename", "automatic-rename")
	.string("customName", "@dev3_window_name")
	.tail("name", "window_name")
	.build();

/** Which window each pane of a session sits in (`list-panes -s`). */
export const PANE_WINDOW_FORMAT = tmuxFormat()
	.string("paneId", "pane_id")
	.string("windowId", "window_id")
	.build();

/** Session overview for the tmux sessions screen. */
export const SESSION_OVERVIEW_FORMAT = tmuxFormat()
	.string("name", "session_name")
	.number("windowCount", "session_windows")
	.number("createdAt", "session_created")
	.tail("cwd", "pane_current_path")
	.build();

/** Status-bar reservation probe (`display-message`) for the layout snapshot. */
export const STATUS_GEOMETRY_FORMAT = tmuxFormat()
	.number("clientHeight", "client_height")
	.number("windowHeight", "window_height")
	.string("status", "status")
	.tail("statusPosition", "status-position")
	.build();

/**
 * Pane hit-testing data for the Alt/Option-click cursor-move gesture.
 * `pane_current_command` goes LAST so a (theoretical) separator in the
 * command name cannot shift the numeric fields.
 */
export const ALT_CLICK_PANE_FORMAT = tmuxFormat()
	.string("paneId", "pane_id")
	.flag("active", "pane_active")
	.number("left", "pane_left")
	.number("top", "pane_top")
	.number("width", "pane_width")
	.number("height", "pane_height")
	.flag("inMode", "pane_in_mode")
	.flag("dead", "pane_dead")
	.number("cursorX", "cursor_x")
	.number("cursorY", "cursor_y")
	.flag("zoomed", "window_zoomed_flag")
	.tail("command", "pane_current_command")
	.build();
