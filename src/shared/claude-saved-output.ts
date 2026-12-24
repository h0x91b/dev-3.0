/**
 * Claude Code saves a long command output to `<config dir>/projects/<cwd>/<session>/tool-results/`.
 * It counts most `sed` forms, and `cp`, as an edit of the file they read, and on a managed account
 * (its `projects` links to ~/.claude) that edit always waits for a person
 * (`decisions/2026/12/24/claude-saved-output-prompt.md`).
 */

export const CLAUDE_SAVED_OUTPUT_GUIDANCE =
	"dev3 declined this instead of making you wait for a person; nothing was run. Claude Code counts `sed ... FILE` and `cp FILE` on its own saved output as an edit of that file. " +
	"Use the Read tool, or feed the file through stdin: `sed -n '42,$p' < FILE`, `cat FILE | ...`. If the command also did something else, run that part on its own.";

const MISREAD_COMMAND = /(?:^|[\s;|&(])(?:sed|cp)\s/;

/**
 * Whether this Claude tool hook is a shell call that runs `sed` or `cp` and names a saved output of
 * its own project. Matched by the project folder's name, which every account shares: a resumed
 * conversation still spells the path of the account that wrote it. Only ever a reason to refuse.
 */
export function misreadsClaudeSavedOutput(rawHookInput: string): boolean {
	let payload: { tool_name?: unknown; tool_input?: { command?: unknown }; transcript_path?: unknown } | null;
	try {
		payload = JSON.parse(rawHookInput);
	} catch {
		return false;
	}
	const command = payload?.tool_input?.command;
	if (payload?.tool_name !== "Bash" || typeof command !== "string" || typeof payload.transcript_path !== "string") return false;
	const projectFolder = /^.*[\\/]projects[\\/]([^\\/]+)[\\/]/.exec(payload.transcript_path)?.[1];
	if (!projectFolder || !MISREAD_COMMAND.test(command)) return false;
	return command.replaceAll("\\", "/").split(`/projects/${projectFolder}/`).slice(1).some((rest) => /^[^/\s]+\/tool-results\//.test(rest));
}
