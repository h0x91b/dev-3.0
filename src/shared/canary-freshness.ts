/** Whether Canary has stopped coming out, and what a maintainer needs to read about it. */

/** The longest successful Canary took 30 minutes; with a missed tick a healthy commit waits up to 90. */
export const FROZEN_AFTER_MS = 2 * 60 * 60 * 1000;

export const FROZEN_LABEL = "canary-frozen";

export interface FailedJob {
	name: string;
	url: string;
}

export interface CanaryState {
	/** Commits on main that some platform's users do not have. */
	waiting: number;
	/** When the oldest of them landed, ISO 8601. */
	since: string | null;
	liveSha: string;
	headSha: string;
	/** Jobs that failed in the latest run that has any. */
	failed: FailedJob[];
	/** Older runs still going after the point where a newer one may overtake them. */
	stuckRuns: string[];
	repoUrl: string;
}

export function isFrozen(state: CanaryState, now: number): boolean {
	return state.since !== null && now - Date.parse(state.since) > FROZEN_AFTER_MS;
}

/** Stable between ticks while nothing changes, so an unchanged problem never rewrites the issue. */
export function renderFrozenIssue(state: CanaryState): { title: string; body: string } {
	const short = (sha: string) => sha.slice(0, 9);
	const why = [
		...state.failed.map((job) => `- [${job.name}](${job.url}) failed`),
		...state.stuckRuns.map((url) => `- [an older run](${url}) is still going; the next one overtakes it`),
	];
	return {
		title: "Canary has stopped coming out",
		body: [
			`No Canary has carried the changes on main since ${state.since}. Nobody gets a new Canary until every platform builds, so all platforms stay on ${short(state.liveSha)}.`,
			"",
			`Waiting: [${state.waiting} commit${state.waiting === 1 ? "" : "s"}](${state.repoUrl}/compare/${state.liveSha}...${state.headSha}).`,
			"",
			"## Why",
			"",
			...(why.length > 0 ? why : [`- No failed job was found. See [the runs](${state.repoUrl}/actions/workflows/canary-publish.yml): the schedule may be off or late.`]),
			"",
			"A new attempt starts every half hour on its own. This issue is written by the Canary workflow and closes itself when a Canary comes out.",
			"",
		].join("\n"),
	};
}
