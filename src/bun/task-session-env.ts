import { join } from "node:path";
import { AGY_ACCOUNT_DIR_ENV, AGY_ACCOUNT_ENV_KEYS, AGY_ACCOUNT_HOME_DIR, ENV_UNSET } from "../shared/agent-accounts";

/** The env a task's tmux session keeps. An agy account's HOME and markers ride only in the launch
 *  script: the session env reaches every later pane of the task (a shell, another agent), and HOME
 *  cannot be unset the way the markers are. A HOME that is not the account's is the user's own and stays. */
export function taskSessionEnv(env: Record<string, string>): Record<string, string> {
	const dir = env[AGY_ACCOUNT_DIR_ENV];
	if (!dir || dir === ENV_UNSET || env.HOME !== join(dir, AGY_ACCOUNT_HOME_DIR)) return env;
	const kept = { ...env };
	delete kept.HOME;
	for (const key of AGY_ACCOUNT_ENV_KEYS) if (kept[key] !== ENV_UNSET) delete kept[key];
	return kept;
}
