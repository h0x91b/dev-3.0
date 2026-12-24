import { allPullRequests } from "../shared/task-pull-requests";
import { CLI_FAILURE_COMPLETION_TOO_EARLY, type Project, type Task } from "../shared/types";
import { readPullRequestStates, readTaskPullRequest } from "./github-pr-status";
import { lastWordOn } from "./task-last-word";

/** The agent asked to complete a task whose result the user has not reacted to yet. */
export class CompletionTooEarlyError extends Error {
	/** Forwarded by the CLI socket, which maps it onto its own exit code. */
	readonly cliReason = CLI_FAILURE_COMPLETION_TOO_EARLY;

	constructor() {
		super(
			"Too early: the user has not reacted to your result yet, so nobody was asked and nothing changed.\n"
			+ "Do this now: put the result in your final message and end your turn. The task stays open for their questions; they close it, or tell you to.\n"
			+ "Do not repeat this command in this turn: it is refused again.\n"
			+ "Only if their last message already closes the task, run it with those words: dev3 task move --status completed --user-asked \"<their words>\"",
		);
		this.name = "CompletionTooEarlyError";
	}
}

/** Did a pull request of this task merge after the user's last word? True as well when GitHub cannot tell. */
async function mergedSince(project: Project, task: Task, since: number | null): Promise<boolean> {
	const cwd = task.worktreePath ?? project.path;
	let known = allPullRequests(task);
	if (known.length === 0) {
		// Opened and merged within one turn: the poller has not linked it yet.
		const found = task.worktreePath && task.branchName ? (await readTaskPullRequest(project, cwd, task.branchName, null, { force: true }))?.pr : null;
		if (!found) return false;
		known = [{ number: found.number, url: found.url, state: found.state, firstSeenAt: "" }];
	}
	const states = await readPullRequestStates(project, cwd, known.map((pr) => pr.number));
	if (!states) return true;
	return known.some((pr) => {
		const live = states.get(pr.number);
		// Another repository's PR with the same number says nothing about this one.
		const state = live && live.url.toLowerCase() === pr.url.toLowerCase() ? live : null;
		if (!state) return pr.state === "MERGED";
		if (state.state !== "MERGED") return false;
		return since === null || !state.mergedAt || Date.parse(state.mergedAt) >= since;
	});
}

/**
 * Refuses the task's own agent when it asks to complete work the user has not reacted to:
 * their words opened this work, no pull request merged since, and they did not close it.
 */
export async function assertCompletionNotTooEarly(project: Project, task: Task, userAsked: boolean): Promise<void> {
	if (userAsked) return;
	const word = lastWordOn(task);
	if (word?.by !== "user") return;
	if (await mergedSince(project, task, word.at)) return;
	throw new CompletionTooEarlyError();
}
