import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const account = { host: "github.com", login: "reader", active: true };
const query = vi.fn();
const run = vi.fn();
vi.mock("../github", () => ({
	queryGitHub: (...args: unknown[]) => query(...args),
	GitHubGraphQLError: class extends Error {
		constructor(message: string, readonly errors: { type?: string; path?: (string | number)[] }[] = [], readonly data?: unknown) { super(message); }
	},
	runGitHub: (...args: unknown[]) => run(...args),
	resolveGitHubAccount: vi.fn(async (project) => ({ ...account, host: project.githubAuthHost ?? account.host, login: project.githubAuthLogin ?? account.login })),
	getGitHubCliStatus: async () => ({ authStatus: "authenticated", binaryPath: "gh", accounts: [account] }),
	GH_TIMEOUT_EXIT_CODE: 124,
	isNotAGitHubRepoError: (result: { stderr: string }) => result.stderr.includes("no git remotes"),
}));

const page = <T>(nodes: T[], endCursor: string | null = null) => ({ nodes, pageInfo: { hasNextPage: !!endCursor, endCursor } });
function pr(overrides: Record<string, unknown> = {}) {
	return {
		number: 42, url: "https://github.com/owner/repo/pull/42", title: "Change", state: "OPEN",
		headRefName: "feat/work", headRefOid: "head", isDraft: false, autoMergeRequest: null,
		mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", author: { login: "author" },
		commits: { nodes: [{ commit: { oid: "head", committedDate: "2026-11-20T10:00:00Z", statusCheckRollup: { contexts: page([{ name: "build", status: "COMPLETED", conclusion: "SUCCESS" }]) } } }] },
		reviewThreads: page([{ isResolved: false }, { isResolved: true }]), ...overrides,
	};
}
const payload = (value = pr()) => ({ repository: { open: { nodes: [value] }, known: value } });

beforeEach(() => {
	vi.resetModules();
	query.mockReset().mockResolvedValue(payload());
	run.mockReset().mockResolvedValue({ ok: true, stdout: JSON.stringify({ nameWithOwner: "owner/repo", url: "https://github.com/owner/repo" }) });
});
afterEach(() => vi.useRealTimers());

describe("shared GraphQL PR reads", () => {
	it("reads a PR with mergedAt as MERGED even while GitHub's state still says CLOSED", async () => {
		const { readTaskPullRequest } = await import("../github-pr-status");
		query.mockResolvedValue({ repository: { known: pr({ state: "CLOSED", mergedAt: "2026-11-03T10:00:00Z" }) } });
		const read = (await readTaskPullRequest({}, "/repo", "", 42))?.pr;
		expect(read?.state).toBe("MERGED");
		expect(read).not.toHaveProperty("mergedAt");
		expect(query.mock.calls[0][1]).toContain("mergedAt");

		vi.resetModules();
		const fresh = await import("../github-pr-status");
		query.mockResolvedValue({ repository: { known: pr({ state: "CLOSED", mergedAt: null }) } });
		expect((await fresh.readTaskPullRequest({}, "/repo", "", 42))?.pr?.state).toBe("CLOSED");
	});

	it("prefers a new open PR, never returns it as the saved number's snapshot, and keeps saved history after a branch change", async () => {
		const { readTaskPullRequest } = await import("../github-pr-status");
		query.mockResolvedValueOnce({ repository: { open: { nodes: [pr({ number: 43 })] }, known: pr({ state: "MERGED" }) } });
		expect((await readTaskPullRequest({}, "/repo", "feat/work", 42))?.pr?.number).toBe(43);
		query.mockResolvedValueOnce({ repository: { known: pr({ state: "MERGED" }) } });
		expect((await readTaskPullRequest({}, "/repo", "", 42))?.pr).toMatchObject({ number: 42, state: "MERGED" });

		// Saved PR history survives a branch change or deletion.
		query.mockResolvedValue({ repository: { open: { nodes: [] }, known: pr({ state: "MERGED", headRefName: "old/branch" }) } });
		expect((await readTaskPullRequest({}, "/repo", "follow-up", 42, { force: true }))?.pr).toMatchObject({ state: "MERGED", headRefName: "old/branch" });
	});

	it("never reuses data across GitHub accounts or hosts", async () => {
		const { readTaskPullRequest } = await import("../github-pr-status");
		await readTaskPullRequest({}, "/repo", "feat/work", 42);
		await readTaskPullRequest({ githubAuthLogin: "other" }, "/repo", "feat/work", 42);
		run.mockResolvedValue({ ok: true, stdout: JSON.stringify({ nameWithOwner: "owner/repo", url: "https://enterprise.example/owner/repo" }) });
		await readTaskPullRequest({ githubAuthHost: "enterprise.example" }, "/repo", "feat/work", 42);
		expect(query).toHaveBeenCalledTimes(3);
		expect(query.mock.calls[2][0].host).toBe("enterprise.example");
	});

	it("does not send credentials to a repository on another host", async () => {
		const { readTaskPullRequest } = await import("../github-pr-status");
		expect(await readTaskPullRequest({ githubAuthHost: "enterprise.example" }, "/repo", "feat/work", 42)).toBeNull();
		expect(query).not.toHaveBeenCalled();
	});

	it("keeps PR and CI data when later thread pages fail, but never a falsely green partial check list", async () => {
		const { readTaskPullRequest } = await import("../github-pr-status");
		query.mockResolvedValueOnce(payload(pr({ reviewThreads: page([{ isResolved: false }], "more") }))).mockRejectedValueOnce(new Error("thread unavailable"));
		expect((await readTaskPullRequest({}, "/repo", "feat/work", 42))?.pr).toMatchObject({ state: "OPEN", unresolvedCount: null });

		// A falsely green partial check list is never published when CI pagination fails.
		vi.resetModules();
		const fresh = await import("../github-pr-status");
		query.mockResolvedValueOnce(payload(pr({ commits: { nodes: [{ commit: { oid: "head", statusCheckRollup: { contexts: page([{ status: "COMPLETED", conclusion: "SUCCESS" }], "more") } } }] } }))).mockRejectedValueOnce(new Error("checks unavailable"));
		expect((await fresh.readTaskPullRequest({}, "/repo", "feat/work", 42))?.pr).toMatchObject({ number: 42, statusCheckRollup: null });
	});

	it("evicts an in-flight status read that never settles once its deadline passes", async () => {
		vi.useFakeTimers(); vi.setSystemTime(0);
		const { readTaskPullRequest } = await import("../github-pr-status");
		query.mockImplementationOnce(() => new Promise(() => {}));
		const hung = readTaskPullRequest({}, "/repo", "feat/work", 42);
		await vi.advanceTimersByTimeAsync(15_000);
		expect(await hung).toBeNull();
		await expect(readTaskPullRequest({}, "/repo", "feat/work", 42)).resolves.toMatchObject({ pr: { number: 42 } });
		expect(query).toHaveBeenCalledTimes(2);
	});
});

describe("missing repository backoff", () => {
	async function missingRepository() {
		const { GitHubGraphQLError } = await import("../github");
		return new GitHubGraphQLError("GitHub GraphQL: Could not resolve to a Repository with the name 'owner/repo'.", [{ type: "NOT_FOUND", path: ["repository"] }]);
	}

	it("stops asking GitHub about a repository that does not exist, with a doubling backoff", async () => {
		vi.useFakeTimers(); vi.setSystemTime(0);
		const { readTaskPullRequest } = await import("../github-pr-status");
		query.mockRejectedValue(await missingRepository());
		expect(await readTaskPullRequest({}, "/repo", "feat/work", 42)).toBeNull();
		// No metadata-only retry: the repository itself is missing.
		expect(query).toHaveBeenCalledTimes(1);

		vi.setSystemTime(5 * 60_000 - 1);
		expect(await readTaskPullRequest({}, "/repo", "feat/work", 42)).toBeNull();
		expect(await readTaskPullRequest({}, "/other-worktree", "other/branch", null)).toBeNull();
		expect(query).toHaveBeenCalledTimes(1);

		vi.setSystemTime(5 * 60_000);
		expect(await readTaskPullRequest({}, "/repo", "feat/work", 42)).toBeNull();
		expect(query).toHaveBeenCalledTimes(2);

		vi.setSystemTime(5 * 60_000 + 10 * 60_000 - 1);
		expect(await readTaskPullRequest({}, "/repo", "feat/work", 42)).toBeNull();
		expect(query).toHaveBeenCalledTimes(2);
	});
});

describe("readPullRequestStates", () => {
	const meta = (number: number, state: string, mergedAt: string | null = null) => ({ number, url: `https://github.com/owner/repo/pull/${number}`, title: `PR ${number}`, state, mergedAt });

	it("reads every PR in one metadata-only query and reports a merge as MERGED", async () => {
		const { readPullRequestStates } = await import("../github-pr-status");
		query.mockResolvedValue({ repository: { pr7: meta(7, "MERGED", "2026-12-01T00:00:00Z"), pr8: meta(8, "CLOSED"), pr9: meta(9, "CLOSED", "2026-12-02T00:00:00Z") } });
		const states = await readPullRequestStates({}, "/repo", [7, 8, 9, 7]);
		expect(query).toHaveBeenCalledTimes(1);
		const text = query.mock.calls[0][1] as string;
		expect(text).toContain("pr7: pullRequest(number: 7)");
		expect(text).not.toContain("statusCheckRollup");
		expect(text).not.toContain("reviewThreads");
		expect([...states!.values()].map(({ number, state }) => [number, state])).toEqual([[7, "MERGED"], [8, "CLOSED"], [9, "MERGED"]]);
		expect([...states!.values()].map(({ mergedAt }) => mergedAt)).toEqual(["2026-12-01T00:00:00Z", undefined, "2026-12-02T00:00:00Z"]);
	});
});
