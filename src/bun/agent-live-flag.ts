/**
 * The launch wrapper's agent-live tmux flag (`TMUX_AGENT_LIVE_OPTION`), which Shift-select
 * quoting requires before it pastes. See `decisions/2026/12/16/shift-select-quotes-into-agent-prompt.md`.
 */

import { basename } from "node:path";
// Submodules, not the `./tmux` barrel: the flag is plain data for a script, and launch-path
// tests replace the barrel wholesale.
import { isShellCommand } from "./tmux/alt-click";
import { getTmuxBinary } from "./tmux/binary";
import { TMUX_AGENT_LIVE_OPTION } from "./tmux/constants";

/**
 * The `agentLiveFlag` option for `buildCmdScript`, or undefined when the launched command is
 * no agent: nothing, or a shell (a `bash` task, a custom harness that is a shell), which would
 * run a quote line as `> file`.
 */
export function agentLiveFlag(baseCommand: string | undefined): { tmuxBinary: string; option: string } | undefined {
	const program = baseCommand?.trim().split(/\s+/)[0];
	if (!program || isShellCommand(basename(program))) return undefined;
	return { tmuxBinary: getTmuxBinary(), option: TMUX_AGENT_LIVE_OPTION };
}
