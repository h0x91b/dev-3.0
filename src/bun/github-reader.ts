import type { GitHubAccount, Project } from "../shared/types";
import { getGitHubCliStatus, resolveGitHubAccount, runGitHub } from "./github";
import { deniedRepositoryName, isRepositoryDenied, RepositoryAccessError, RepositoryDeniedError } from "./github-read-errors";
import { createLogger } from "./logger";

const log = createLogger("github-reader");

type Selection = Pick<Project, "githubAuthHost" | "githubAuthLogin">;

export interface ReaderOptions {
	/** The login the calling `dev3` command acts as; asked first unless the project has its own account. */
	githubLogin?: string;
	/** Ask GitHub even while the repository is backed off. */
	force?: boolean;
}

// All of it lives for this run of the app only.
/** Folder -> the account (`host\0login`) that last read its repository. */
const readers = new Map<string, string>();
/** Folder -> `owner/repo`, known even when no account can see it. */
const repositoryNames = new Map<string, string>();

// A repository no account can see (private, deleted, renamed away) is not asked again on
// every poll: exponential backoff per repository, cleared by any successful read.
const DENIED_BACKOFF_BASE_MS = 5 * 60_000;
const DENIED_BACKOFF_MAX_MS = 6 * 60 * 60_000;
const deniedRepositories = new Map<string, { at: number; failures: number; error: RepositoryAccessError }>();

function backedOff(key: string): RepositoryAccessError | null {
	const denied = deniedRepositories.get(key);
	if (!denied) return null;
	const wait = Math.min(DENIED_BACKOFF_BASE_MS * 2 ** (denied.failures - 1), DENIED_BACKOFF_MAX_MS);
	return Date.now() - denied.at < wait ? denied.error : null;
}

const accountKey = (account: GitHubAccount): string => `${account.host.toLowerCase()}\0${account.login}`;

/**
 * Who may read this folder's repository, in the order to ask. An account set in Project
 * Settings is the only one. For reads only: creating, pushing and merging never pick an account.
 */
export async function readerAccounts(project: Selection, cwd: string, githubLogin?: string): Promise<GitHubAccount[]> {
	const selected = await resolveGitHubAccount(project);
	if (project.githubAuthLogin?.trim()) return [selected];
	const host = selected.host.toLowerCase();
	const others = (await getGitHubCliStatus()).accounts.filter((account) => account.host.toLowerCase() === host && account.login !== selected.login);
	const remembered = readers.get(cwd);
	const rank = (account: GitHubAccount) => account.login === githubLogin ? 0 : accountKey(account) === remembered ? 1 : account === selected ? 2 : 3;
	return [selected, ...others].sort((a, b) => rank(a) - rank(b));
}

/**
 * Run one read as the first account that can see the repository. `attempt` throws
 * RepositoryDeniedError when its account cannot, and calls `seen` once it knows the name.
 * `remember: false` is for a command that may name another repository than the folder's own.
 */
export async function readAsVisibleAccount<T>(
	project: Selection,
	cwd: string,
	options: ReaderOptions & { signal?: AbortSignal; remember?: boolean },
	attempt: (account: GitHubAccount, seen: (repository: string) => void) => Promise<T>,
): Promise<T> {
	const { githubLogin, force, signal, remember = true } = options;
	const accounts = await readerAccounts(project, cwd, githubLogin);
	const pinned = !!project.githubAuthLogin?.trim();
	const logins = accounts.map(accountKey).sort().join(",");
	// A new sign-in or a changed project account is a new key, so it is tried at once.
	const keyOf = (name: string | null) => `${pinned}\0${logins}\0${name?.toLowerCase() ?? `folder ${cwd}`}`;
	let repository = repositoryNames.get(cwd) ?? null;
	const stopIfBackedOff = () => {
		const known = force ? null : backedOff(keyOf(repository));
		if (known) throw new RepositoryAccessError({ ...known.failure, repeated: true });
	};
	const learn = (name: string) => {
		repository = name;
		if (!remember) return;
		repositoryNames.set(cwd, name);
		stopIfBackedOff();
	};
	stopIfBackedOff();

	const refused: string[] = [];
	const unchecked: string[] = [];
	for (const account of accounts) {
		let visible = false;
		const accept = () => {
			if (!remember) return;
			deniedRepositories.delete(keyOf(repository));
			if (readers.get(cwd) !== accountKey(account) && refused.length > 0) {
				log.info("Reading a repository as another signed-in GitHub account", { repository, login: account.login, refused });
			}
			readers.set(cwd, accountKey(account));
		};
		try {
			const value = await attempt(account, (name) => { learn(name); visible = true; });
			accept();
			return value;
		} catch (error) {
			if (error instanceof RepositoryAccessError) throw error;
			if (error instanceof RepositoryDeniedError) {
				refused.push(account.login);
				if (error.repository) learn(error.repository);
				continue;
			}
			// It sees the repository, so what failed is the read itself.
			if (visible) accept();
			if (visible || refused.length === 0 || signal?.aborted) throw error;
			unchecked.push(account.login);
		}
	}

	const callerNotSignedIn = githubLogin && !pinned && !accounts.some((account) => account.login === githubLogin) ? githubLogin : undefined;
	const error = new RepositoryAccessError({ repository, refused, unchecked, pinned, repeated: false, ...(callerNotSignedIn ? { callerNotSignedIn } : {}) });
	const key = keyOf(repository);
	if (remember && !backedOff(key)) {
		const failures = (deniedRepositories.get(key)?.failures ?? 0) + 1;
		deniedRepositories.set(key, { at: Date.now(), failures, error });
		if (failures === 1) log.warn("No GitHub account can see a repository; backing off", { repository, refused, unchecked, pinned });
	}
	throw error;
}

type GitHubReadResult = Awaited<ReturnType<typeof runGitHub>> & { denied?: RepositoryAccessError };

/** `runGitHub` for a command that only reads: it may run as another signed-in account that can see the repository. */
export async function runGitHubRead(
	project: Selection,
	cwd: string,
	args: string[],
	options: ReaderOptions & { timeoutMs?: number } = {},
): Promise<GitHubReadResult> {
	const { timeoutMs, ...reader } = options;
	try {
		return await readAsVisibleAccount(project, cwd, { ...reader, remember: false }, async (account) => {
			const result = await runGitHub({ githubAuthHost: account.host, githubAuthLogin: account.login }, cwd, args, { timeoutMs });
			if (!result.ok && isRepositoryDenied(result.stderr)) throw new RepositoryDeniedError(deniedRepositoryName(result.stderr));
			return result;
		});
	} catch (error) {
		if (!(error instanceof RepositoryAccessError)) throw error;
		return { code: 1, ok: false, stdout: "", stderr: error.message, denied: error };
	}
}
