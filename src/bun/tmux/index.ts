/**
 * The dev3 tmux module — the ONLY place allowed to talk to the tmux binary.
 *
 * - client.ts      TmuxClient + the `tmux` singleton (typed subcommands)
 * - formats.ts     typed `-F` format declarations + the one output parser
 * - session-names.ts  dev3 session naming + reverse parser
 * - binary.ts      binary selection + PATH-shim management (internal;
 *                  reachable only via the client's typed surface)
 * - config.ts      bundled tmux config generator + client-cwd policy
 * - themes.ts      Catppuccin plugin payload
 * - alt-click.ts   pure logic for the Alt/Option-click cursor-move gesture
 * - socket-files.ts  the socket FILE on disk: path resolution + sweep decision
 * - socket-sweep.ts  the IO shell that applies that decision at startup
 * - launchd-server.ts  macOS: start the server as a launchd job (TCC attribution)
 * - errors.ts      TmuxError / TmuxSpawnError
 *
 * HARD RULE: never spawn `tmux` directly outside this module — always go
 * through the `tmux` client (see AGENTS.md).
 */
export { tmux, TmuxClient, TmuxMissingCwdError } from "./client";
export type { TmuxClientOptions, SplitOrientation, TmuxLayoutName } from "./client";
export { DEFAULT_TMUX_SOCKET, CAPTURE_SCROLLBACK_START_LINE, TMUX_AGENT_LIVE_OPTION, TMUX_AGENT_PANE_OPTION, TMUX_TASK_TITLE_OPTION, TMUX_WINDOW_NAME_OPTION, TMUX_MAIN_HALF_LAYOUT_OPTION, TMUX_MAIN_HALF_ARRANGEMENT_OPTION } from "./constants";
export {
	tmuxSocketDir,
	tmuxSocketPath,
	removeTmuxSocketFile,
	isSweepCandidate,
	selectSweepableSockets,
	SWEEP_SOCKET_PREFIX,
	SWEEP_MIN_AGE_MS,
} from "./socket-files";
export type { SocketFileFacts, SocketLiveness, SweepDecision } from "./socket-files";
export { sweepDeadTmuxSockets, probeSocketLiveness } from "./socket-sweep";
export type { SweepResult } from "./socket-sweep";
export { TmuxError, isTmuxError, isNoTmuxServerError, TmuxSpawnError, isTmuxSpawnError, TmuxTimeoutError, isTmuxTimeoutError } from "./errors";
export {
	tmuxFormat,
	TMUX_FORMAT_SEPARATOR,
	PANE_ID_FORMAT,
	PANE_ID_PID_FORMAT,
	PANE_PID_FORMAT,
	ALL_PANE_PIDS_FORMAT,
	PANE_SESSION_COMMAND_FORMAT,
	PANE_START_COMMAND_FORMAT,
	SERVER_IDENTITY_FORMAT,
	PANE_SPLIT_LAYOUT_FORMAT,
	MAIN_HALF_LAYOUT_FORMAT,
	WINDOW_SIZE_FORMAT,
	PANE_CURRENT_COMMAND_FORMAT,
	PANE_PID_COMMAND_FORMAT,
	TASK_PANE_COMMAND_FORMAT,
	TERMINAL_READ_FORMAT,
	PANE_IN_MODE_FORMAT,
	PANE_COPY_MODE_FORMAT,
	WINDOW_OVERVIEW_FORMAT,
	PANE_GEOMETRY_FORMAT,
	PANE_SWITCHER_FORMAT,
	PEEK_PANE_FORMAT,
	WINDOW_SWITCHER_FORMAT,
	WINDOW_NAME_FORMAT,
	PANE_WINDOW_FORMAT,
	WINDOW_PANE_FORMAT,
	SEARCH_STATE_FORMAT,
	SESSION_OVERVIEW_FORMAT,
	STATUS_GEOMETRY_FORMAT,
	ALT_CLICK_PANE_FORMAT,
} from "./formats";
export type { TmuxFormat, TmuxFormatRow } from "./formats";
export {
	taskSessionName,
	projectTerminalSessionName,
	devServerSessionName,
	cleanupSessionName,
	devServerSessionForTaskSession,
	devServerSessionsForTaskSession,
	devServerSessionPrefix,
	isDevServerSessionOfTask,
	parseDev3SessionName,
	sessionShortId,
	TASK_SESSION_PREFIX,
	PROJECT_TERMINAL_SESSION_PREFIX,
	DEV_SERVER_SESSION_PREFIX,
	CLEANUP_SESSION_PREFIX,
} from "./session-names";
export type { Dev3SessionKind, ParsedDev3SessionName } from "./session-names";
export {
	tmuxClientCwd,
	PANE_CWD_FORMAT,
	TMUX_LAST_AGENT_PANE_OPTION,
	TMUX_PANE_DIMMING_OPTION,
	TMUX_PANE_TITLES_OPTION,
	tmuxConfigPath,
	activeTmuxConfigPath,
	setActiveTmuxTheme,
	type TmuxTheme,
} from "./config";
export {
	clientCellToWindowCell,
	findAltClickPane,
	altClickIneligibleReason,
	computeAltClickKeys,
	validAltClickPanes,
	parseAltClickPanes,
	isShellCommand,
} from "./alt-click";
export type { AltClickPane } from "./alt-click";
