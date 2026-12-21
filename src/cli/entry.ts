/**
 * Entry point of the compiled `dev3` binary. Claude Code re-runs `dev3 statusline` on every
 * conversation update in every agent, so that call skips the full router (its module graph
 * and its task-store read); see decisions/2026/12/21/statusline-fast-path-entry.md.
 */
import { claudeStatusLineFastPath } from "./statusline-argv";

const statusLine = claudeStatusLineFastPath(process.argv.slice(2));
if (statusLine) {
	const [{ installEpipeGuard, exitOnUnhandledError }, { handleStatusLine }] = await Promise.all([
		import("./epipe"),
		import("./commands/statusline"),
	]);
	installEpipeGuard();
	await handleStatusLine(statusLine).catch(exitOnUnhandledError);
} else {
	await import("./main");
}
