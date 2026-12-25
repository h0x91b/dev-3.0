/** What one Canary run says about itself in the Actions page: did Canary move, and if not, why. */

export interface CanaryStatus {
	/** Commits on main that some platform's users do not have after this run. */
	waiting: number;
	liveSha: string;
	headSha: string;
	/** Jobs of this run that failed, timed out or were cancelled. */
	failed: { name: string; url: string }[];
	/** An older run this one left alone, so it built nothing. */
	waitedFor: number | null;
	repoUrl: string;
}

export function renderCanaryStatus(status: CanaryStatus): { level: "notice" | "warning"; line: string; summary: string } {
	const { waiting, failed, waitedFor, repoUrl } = status;
	const live = status.liveSha.slice(0, 9);
	const commits = `${waiting} commit${waiting === 1 ? "" : "s"}`;
	const failedNames = failed.map((job) => job.name).join(", ");
	const line =
		failed.length > 0
			? `Canary run failed: ${failedNames}. ${commits} wait, users stay on ${live}.`
			: waiting === 0
				? `Canary is up to date: every platform serves ${live}.`
				: `No Canary came out of this run: ${commits} wait, users stay on ${live}.${waitedFor ? ` Run ${waitedFor} is still building.` : ""}`;
	const details = [
		...failed.map((job) => `- Failed: [${job.name}](${job.url})`),
		...(waiting > 0 ? [`- Waiting: [${commits}](${repoUrl}/compare/${status.liveSha}...${status.headSha})`] : []),
		...(waitedFor ? [`- Still building: [run ${waitedFor}](${repoUrl}/actions/runs/${waitedFor})`] : []),
	];
	return { level: failed.length > 0 ? "warning" : "notice", line, summary: [`## ${line}`, "", ...details, ""].join("\n") };
}
