import { launchDialect } from "../shared/platform-launch";
import { dev3TaskTempPath } from "./temp-paths";

/** The script the session's first pane runs; with a setup script that pane is the setup wrapper. */
export function launchRunScriptPath(taskId: string): string {
	return dev3TaskTempPath(taskId, `run${launchDialect().scriptExtension}`);
}

/** The script a setup-wrapped launch runs the agent from: in its own pane on tmux, below the run script on native. */
export function setupAgentScriptPath(taskId: string): string {
	return dev3TaskTempPath(taskId, `cmd${launchDialect().scriptExtension}`);
}

/** The agent script the missing-binary retry wrapper hands over to. */
export function retryAgentScriptPath(taskId: string): string {
	return dev3TaskTempPath(taskId, `original-cmd${launchDialect().scriptExtension}`);
}
