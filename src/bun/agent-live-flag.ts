/**
 * The launch wrapper's agent-live tmux flag (`TMUX_AGENT_LIVE_OPTION`), which Shift-select
 * quoting requires before it pastes. See `decisions/2026/12/16/shift-select-quotes-into-agent-prompt.md`.
 */

import { basename } from "node:path";
import { KNOWN_AGENT_COMMANDS, autoAgentFamily } from "../shared/agent-adapters/families";
import type { AgentFamily } from "../shared/types";
// Submodules, not the `./tmux` barrel: the flag is plain data for a script, and launch-path
// tests replace the barrel wholesale.
import { isShellCommand } from "./tmux/alt-click";
import { getTmuxBinary } from "./tmux/binary";
import { TMUX_AGENT_LIVE_OPTION } from "./tmux/constants";

/**
 * The `agentLiveFlag` option for `buildCmdScript`, or undefined unless this is a tmux launch
 * of an agent CLI dev3 knows (declared or detected family). A generic `none` harness may be a
 * shell in disguise (`env bash`, a script that execs one, `ssh`, `tmux attach`), and a shell
 * runs a quote line as `> file`, so it never gets the flag. Native panes have no dev3 tmux pane.
 */
export function agentLiveFlag(launch: {
	baseCommand: string | undefined;
	family: AgentFamily | undefined;
	tmuxBackend: boolean;
}): { tmuxBinary: string; option: string } | undefined {
	const program = launch.baseCommand?.trim().split(/\s+/)[0];
	if (!launch.tmuxBackend || !program || isShellCommand(basename(program))) return undefined;
	const family = launch.family ?? autoAgentFamily(program);
	if (!KNOWN_AGENT_COMMANDS.includes(family)) return undefined;
	return { tmuxBinary: getTmuxBinary(), option: TMUX_AGENT_LIVE_OPTION };
}
