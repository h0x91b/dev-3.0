import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A stand-in `gh` with signed-in accounts, each seeing its own repositories. No real account or network. */
const gh = vi.hoisted(() => ({
	accounts: [] as string[],
	/** login -> the repo its token can see; anything else is hidden from it. */
	sees: {} as Record<string, boolean>,
	broken: {} as Record<string, string>,
	calls: [] as { login: string; args: string[] }[],
	fetches: [] as string[],
	pullRequest: null as Record<string, unknown> | null,
	logs: [] as string[],
}));

const DENIED = "GraphQL: Could not resolve to a Repository with the name 'acme/secret'. (repository)";
const result = (stdout: string, stderr = "", code = 0) => ({
	exited: Promise.resolve(code), stdout: new Response(stdout).body, stderr: new Response(stderr).body, kill: () => {},
});

vi.mock("../which", () => ({ which: async () => "/fake/gh" }));
vi.mock("../logger", () => {
	const write = (...args: unknown[]) => { gh.logs.push(JSON.stringify(args)); };
	return { createLogger: () => ({ debug: () => {}, info: write, warn: write, error: write }) };
});
vi.mock("../spawn", () => ({
	spawn: (cmd: string[], options?: { env?: Record<string, string> }) => {
		const args = cmd.slice(1);
		if (args[0] === "auth" && args[1] === "status") {
			return result(JSON.stringify({ hosts: { "github.com": gh.accounts.map((login, i) => ({ login, host: "github.com", active: i === 0, state: "success" })) } }));
		}
		if (args[0] === "auth" && args[1] === "token") return result(`tok-${args[args.length - 1]}`);
		const login = (options?.env?.GH_TOKEN ?? "").replace("tok-", "");
		gh.calls.push({ login, args });
		if (gh.broken[login]) return result("", gh.broken[login], 1);
		if (!gh.sees[login]) return result("", DENIED, 1);
		return result(JSON.stringify({ nameWithOwner: "acme/secret", url: "https://github.com/acme/secret" }));
	},
}));

const PR = {
	number: 7, url: "https://github.com/acme/secret/pull/7", title: "T", state: "OPEN", headRefName: "feat/x", headRefOid: "h",
	commits: { nodes: [] }, reviewThreads: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
};

const reads = () => import("../github-pr-status");
const callers = () => gh.calls.map((call) => call.login);
const strict = { force: true, throwOnFailure: true } as const;
const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error);

// Loaded anew with the modules under test, so `instanceof` compares the same classes.
let RepositoryAccessError: typeof import("../github-read-errors").RepositoryAccessError;
let PullRequestMissingError: typeof import("../github-read-errors").PullRequestMissingError;
let GitHubTimeoutError: typeof import("../github-read-errors").GitHubTimeoutError;

beforeEach(async () => {
	vi.resetModules();
	({ RepositoryAccessError, PullRequestMissingError, GitHubTimeoutError } = await import("../github-read-errors"));
	Object.assign(gh, { accounts: ["work", "home"], sees: { home: true }, broken: {}, calls: [], fetches: [], pullRequest: PR, logs: [] });
	vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { headers: Record<string, string>; body: string }) => {
		const login = init.headers.Authorization.replace("Bearer tok-", "");
		gh.fetches.push(login);
		if (!gh.sees[login]) return Response.json({ data: { repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"], message: DENIED }] });
		const known = JSON.parse(init.body).variables.known;
		if (!gh.pullRequest && known) return Response.json({ data: { repository: { open: { nodes: [] }, known: null } }, errors: [{ type: "NOT_FOUND", path: ["repository", "known"], message: "no PR" }] });
		return Response.json({ data: { repository: { open: { nodes: gh.pullRequest ? [gh.pullRequest] : [] }, known: gh.pullRequest } } });
	}));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("reading a repository only the other signed-in account can see", () => {
	it("lets the account in Project Settings win, over the caller's login too, and never asks another", async () => {
		const { readTaskPullRequest } = await reads();
		const error = await failure(readTaskPullRequest({ githubAuthLogin: "work" }, "/wt", "feat/x", 7, { ...strict, githubLogin: "home" }));
		expect(error).toBeInstanceOf(RepositoryAccessError);
		expect(String(error)).toContain("Project Settings, work, cannot see acme/secret");
		expect(callers()).toEqual(["work"]);
	});

	it("never changes who creates, pushes or merges", async () => {
		const { readTaskPullRequest } = await reads();
		await readTaskPullRequest({}, "/wt", "feat/x", 7);
		const github = await import("../github");
		expect((await github.resolveGitHubAccount({})).login).toBe("work");
		gh.calls = [];
		await github.runGitHub({}, "/wt", ["pr", "merge", "7"]);
		expect(callers()).toEqual(["work"]);
	});
});

describe("why a read failed", () => {
	it("tells no access, a missing PR and a timeout apart, by login and without a token", async () => {
		const { readTaskPullRequest } = await reads();
		gh.sees = {};
		const denied = String(await failure(readTaskPullRequest({}, "/wt", "feat/x", 7, { ...strict, githubLogin: "elsewhere" })));
		expect(denied).toContain("These GitHub accounts cannot see acme/secret: work, home.");
		expect(denied).toContain("ran as elsewhere, which is not signed in");
		expect(denied + gh.logs.join()).not.toContain("tok-");

		gh.sees = { home: true };
		gh.pullRequest = null;
		const missing = await failure(readTaskPullRequest({}, "/wt", "", 7, strict));
		expect(missing).toBeInstanceOf(PullRequestMissingError);
		expect(String(missing)).toContain("no pull request 7 in acme/secret (read as home)");

		vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
		expect(await failure(readTaskPullRequest({}, "/wt", "", 7, { ...strict, timeoutMs: 20 }))).toBeInstanceOf(GitHubTimeoutError);
	});
});

describe("a repository nobody can see", () => {
	const denials = () => gh.logs.filter((line) => line.includes("backing off")).length;

	it("is backed off and logged once, across polls, worktrees and kinds of read", async () => {
		vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(0);
		gh.sees = {};
		const { readTaskPullRequest, readPullRequestStates, listOpenPullRequests } = await reads();
		for (let poll = 0; poll < 4; poll++) {
			vi.setSystemTime(poll * 60_000);
			expect(await readTaskPullRequest({}, "/wt", "feat/x", 7)).toBeNull();
			expect(await readPullRequestStates({}, "/wt", [7])).toBeNull();
			await expect(listOpenPullRequests({}, "/wt")).rejects.toBeInstanceOf(RepositoryAccessError);
		}
		expect(callers()).toEqual(["work", "home"]);
		// Another worktree learns the repository's name from one refusal and stops there.
		await readTaskPullRequest({}, "/wt2", "other", null);
		await readTaskPullRequest({}, "/wt2", "other", null);
		expect(callers()).toEqual(["work", "home", "work"]);

		vi.setSystemTime(5 * 60_000);
		await readTaskPullRequest({}, "/wt", "feat/x", 7);
		expect(gh.calls).toHaveLength(5);
		vi.setSystemTime(14 * 60_000);
		await readTaskPullRequest({}, "/wt", "feat/x", 7);
		expect(gh.calls).toHaveLength(5);
		expect(gh.logs).toHaveLength(1);
		expect(denials()).toBe(1);
	});
});

