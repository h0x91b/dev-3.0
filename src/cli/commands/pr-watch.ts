import type { ParsedArgs } from "../args";
import { formatPrRef } from "../../shared/task-refs";
import { parseGitHubRef } from "../../shared/github-refs";
import { exitError, exitUsage } from "../output";
import { expandShortId, resolveProjectId, type CliContext } from "../context";
import { rejectUnknownFlags, rejectWordsWith } from "../flag-validation";
import { sendRequest } from "../socket-client";
import { CLI_EXIT_CODE_GITHUB_NO_ACCESS, CLI_EXIT_CODE_PR_WATCH_NO_PR, CLI_EXIT_CODE_PR_WATCH_PR_FINISHED } from "../../shared/cli-exit-codes";
import { PR_WATCH_NO_ACCESS_PREFIX, PR_WATCH_NO_PR_PREFIX, PR_WATCH_PR_FINISHED_PREFIX, parsePrWatchUntil, type PrWatchRequest } from "../../shared/pr-watch";
import { callerGitHubLoginParams } from "../gh-login";
import { senderAgentParams } from "../sender-agent";
import { requireValuelessFlag } from "./pr";

const WATCH_USAGE = "Usage: dev3 pr watch [--until ci|merged|ci,merged] [--pr <N>] [--task <id>] [--project <id>] | dev3 pr watch --off [--pr <N>] | dev3 pr watch --list";

/** Longer than the app's 15 s cap on each `gh` call it makes while subscribing. */
const SUBSCRIBE_TIMEOUT_MS = 45_000;

const WATCH_SUMMARY: Record<PrWatchRequest, string> = {
	ci: "CI finishes",
	merged: "it is merged or closed",
	"ci,merged": "CI finishes or it is merged or closed",
};

/** A URL or `owner/repo#N` is how an agent names another repo's PR, which no watch can follow. */
function prFlagError(raw: string): string {
	if (!/^https?:\/\//i.test(raw.trim()) && !parseGitHubRef(raw)) return `--pr takes a pull request number, got "${raw}".`;
	return `--pr takes a PR number in this project's own repository, got "${raw}". A PR in another repository cannot be watched; for one in this repository, pass its number.`;
}

/**
 * `dev3 pr watch` — subscribe this task's agent to its PR, or with `--pr` to any open PR
 * of the repository. The app stores the
 * subscription and the command returns at once; the app's own PR poll types ONE
 * message into the agent when the event happens, so nobody has to poll `gh`.
 */
export async function handlePrWatch(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["until", "pr", "task", "task-id", "project", "off", "list"]);
	rejectWordsWith(args, "off");
	rejectWordsWith(args, "list");
	const off = requireValuelessFlag(args, "off");
	const list = requireValuelessFlag(args, "list");
	if (off && list) exitUsage(`--off and --list cannot be combined.\n${WATCH_USAGE}`);
	if ((off || list) && args.flags.until !== undefined) exitUsage(`--off and --list take no --until.\n${WATCH_USAGE}`);
	if (list && args.flags.pr !== undefined) exitUsage(`--list takes no --pr; it prints every watch.\n${WATCH_USAGE}`);

	if ((args.repeated?.until?.length ?? 0) > 1) exitUsage(`--until takes one value; list both as --until ci,merged.\n${WATCH_USAGE}`);
	const until = parsePrWatchUntil(args.flags.until ?? "ci");
	if (!until) exitUsage(`--until takes ci, merged or ci,merged (either order), got "${args.flags.until}".\n${WATCH_USAGE}`);
	let prNumber: number | undefined;
	if (args.flags.pr !== undefined) {
		prNumber = Number(args.flags.pr);
		if (!/^\d+$/.test(args.flags.pr) || prNumber < 1) exitUsage(prFlagError(args.flags.pr));
	}

	const rawTaskId = args.flags.task || args.flags["task-id"] || context?.taskId;
	if (!rawTaskId) exitUsage("No task in context. Run inside a worktree or pass --task <id>.");
	const params: Record<string, unknown> = { taskId: expandShortId(rawTaskId, context) };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;

	if (off || list) {
		if (prNumber !== undefined) params.prNumber = prNumber;
		const resp = await sendRequest(socketPath, off ? "pr.watch.off" : "pr.watch.list", params);
		if (!resp.ok) exitError(resp.error || "Failed to reach the app");
		if (off) {
			const { removed } = resp.data as { removed: number };
			const scope = prNumber === undefined ? "" : ` on ${formatPrRef(prNumber)}`;
			process.stdout.write(removed > 0 ? `Removed ${removed} PR watch${removed === 1 ? "" : "es"}${scope}.\n` : `No PR watches${scope} on this task.\n`);
			return;
		}
		const { watches } = resp.data as { watches: Array<{ until: string; prNumber: number; headSha: string; createdAt: string; pinned?: boolean }> };
		if (watches.length === 0) process.stdout.write("No PR watches on this task.\n");
		for (const watch of watches) {
			const followed = watch.pinned ? "  (followed, not this task's PR)" : "";
			process.stdout.write(`${formatPrRef(watch.prNumber)}  until ${watch.until}  head ${watch.headSha}  since ${watch.createdAt}${followed}\n`);
		}
		return;
	}

	params.until = until;
	if (prNumber !== undefined) params.prNumber = prNumber;
	// Our pane and pid, so the message comes back to this agent and not to a sibling; the app decides whether it applies.
	if (context?.taskId) params.sourceTaskId = context.taskId;
	Object.assign(params, senderAgentParams(context), callerGitHubLoginParams());
	// The app caps its own `gh` calls at 15 s; the wait here must outlast them.
	const resp = await sendRequest(socketPath, "pr.watch.add", params, { timeoutMs: SUBSCRIBE_TIMEOUT_MS });
	if (!resp.ok) {
		const error = resp.error || "Failed to subscribe";
		if (error.startsWith(PR_WATCH_NO_PR_PREFIX)) {
			exitError(error.slice(PR_WATCH_NO_PR_PREFIX.length), undefined, CLI_EXIT_CODE_PR_WATCH_NO_PR);
		}
		if (error.startsWith(PR_WATCH_NO_ACCESS_PREFIX)) {
			exitError(error.slice(PR_WATCH_NO_ACCESS_PREFIX.length), undefined, CLI_EXIT_CODE_GITHUB_NO_ACCESS);
		}
		if (error.startsWith(PR_WATCH_PR_FINISHED_PREFIX)) {
			exitError(error.slice(PR_WATCH_PR_FINISHED_PREFIX.length), undefined, CLI_EXIT_CODE_PR_WATCH_PR_FINISHED);
		}
		exitError(error);
	}
	const data = resp.data as { prNumber: number; pinned?: boolean; unidentifiedSubscriber?: string };
	const whose = data.pinned ? " (not this task's own PR)" : "";
	process.stdout.write(`Watching ${formatPrRef(data.prNumber)}${whose} until ${WATCH_SUMMARY[until]} — dev3 will message this agent, also when it leaves draft, gets new commits or a merge conflict. No need to poll gh.\n`);
	if (data.unidentifiedSubscriber) {
		process.stdout.write(`Subscriber not identified (${data.unidentifiedSubscriber}); the notice goes to the task's only live agent and waits while several agents run.\n`);
	}
}
