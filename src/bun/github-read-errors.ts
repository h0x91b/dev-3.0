/** Why a read of a GitHub repository gave no answer. Messages name accounts by login, never a token. */

/** One account was told the repository does not exist, or its organization refuses that account. */
export class RepositoryDeniedError extends Error {
	constructor(readonly repository: string | null) { super(`GitHub hides ${repository ?? "the repository"} from this account`); }
}

export interface RepositoryAccessFailure {
	repository: string | null;
	/** Logins GitHub refused, in the order they were asked. */
	refused: string[];
	/** Logins that could not be asked (no token, no answer). */
	unchecked: string[];
	/** The account comes from Project Settings, so no other one was asked. */
	pinned: boolean;
	/** The login the command ran with, when `gh` has no such account and the app therefore cannot use it. */
	callerNotSignedIn?: string;
	/** Known from an earlier attempt: GitHub was not asked again. */
	repeated: boolean;
}

/** No account dev3 may read with can see the repository. */
export class RepositoryAccessError extends Error {
	constructor(readonly failure: RepositoryAccessFailure) { super(describeAccessFailure(failure)); }
}

export class PullRequestMissingError extends Error {
	constructor(readonly prNumber: number, repository: string, login: string) {
		super(`GitHub has no pull request ${prNumber} in ${repository} (read as ${login})`);
	}
}

export class GitHubTimeoutError extends Error {}

function describeAccessFailure({ repository, refused, unchecked, pinned, callerNotSignedIn }: RepositoryAccessFailure): string {
	const repo = repository ?? "this repository";
	if (pinned) {
		return `The GitHub account set in Project Settings, ${refused[0]}, cannot see ${repo}. Choose an account with access there, or clear it so that dev3 tries every account signed in to gh.`;
	}
	return [
		refused.length === 1 ? `This GitHub account cannot see ${repo}: ${refused[0]}.` : `These GitHub accounts cannot see ${repo}: ${refused.join(", ")}.`,
		unchecked.length > 0 ? `Could not check with ${unchecked.join(", ")}.` : "",
		callerNotSignedIn ? `The command ran as ${callerNotSignedIn}, which is not signed in to gh on this machine, so the app cannot use it.` : "",
		"Sign in with an account that has access (`gh auth login`), or check the repository's name: GitHub answers the same for a private and a missing one.",
	].filter(Boolean).join(" ");
}

const HIDDEN_REPOSITORY = /could not resolve to a repository\b/i;
const SSO_REFUSED = /organization SAML enforcement/i;

/** Did `gh` fail because its account has no access to the repository? A timeout or an outage never counts. */
export function isRepositoryDenied(stderr: string | undefined): boolean {
	return !!stderr && (HIDDEN_REPOSITORY.test(stderr) || SSO_REFUSED.test(stderr));
}

/** `gh` names the repository it could not see; an SSO refusal does not. */
export function deniedRepositoryName(stderr: string): string | null {
	return /repository with the name '([^'\s]+\/[^'\s]+)'/i.exec(stderr)?.[1] ?? null;
}
