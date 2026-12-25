import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.fn();
const whichMock = vi.fn();

function fakeProc(stdout: string, stderr = "", exitCode = 0) {
	const encoder = new TextEncoder();
	return {
		exited: Promise.resolve(exitCode),
		stdout: new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(stdout));
				controller.close();
			},
		}),
		stderr: new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(stderr));
				controller.close();
			},
		}),
	};
}

vi.mock("../spawn", () => ({
	spawn: (...args: unknown[]) => spawnMock(...args),
}));

vi.mock("../which", () => ({
	which: (...args: unknown[]) => whichMock(...args),
}));

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

describe("github", () => {
	afterEach(() => vi.unstubAllGlobals());
	beforeEach(() => {
		vi.resetModules();
		spawnMock.mockReset();
		whichMock.mockReset();
	});

	it("parses authenticated accounts from gh auth status json", async () => {
		whichMock.mockResolvedValue("/opt/homebrew/bin/gh");
		spawnMock.mockReturnValue(fakeProc(JSON.stringify({
			hosts: {
				"github.com": [
					{ login: "h0x91b", host: "github.com", active: true, state: "success" },
					{ login: "h0x91b-work", host: "github.com", active: false, state: "success" },
					{ login: "broken", host: "github.com", active: false, state: "failure" },
				],
			},
		})));

		const { getGitHubCliStatus } = await import("../github");
		await expect(getGitHubCliStatus()).resolves.toEqual({
			authStatus: "authenticated",
			binaryPath: "/opt/homebrew/bin/gh",
			accounts: [
				{ login: "h0x91b", host: "github.com", active: true },
				{ login: "h0x91b-work", host: "github.com", active: false },
			],
		});
	});

	it("returns token env for the configured project account", async () => {
		whichMock.mockResolvedValue("/opt/homebrew/bin/gh");
		spawnMock.mockImplementation((cmd: string[]) => {
			if (cmd.join(" ") === "gh auth status --json hosts") {
				return fakeProc(JSON.stringify({
					hosts: {
						"github.com": [
							{ login: "h0x91b", host: "github.com", active: true, state: "success" },
							{ login: "h0x91b-work", host: "github.com", active: false, state: "success" },
						],
					},
				}));
			}
			if (cmd.join(" ") === "gh auth token --hostname github.com --user h0x91b-work") {
				return fakeProc("secret-token\n");
			}
			throw new Error(`Unexpected command: ${cmd.join(" ")}`);
		});

		const { getGitHubAuthEnv } = await import("../github");
		await expect(getGitHubAuthEnv({
			githubAuthHost: "github.com",
			githubAuthLogin: "h0x91b-work",
		})).resolves.toEqual({
			GH_TOKEN: "secret-token",
			GITHUB_TOKEN: "secret-token",
		});
	});

	it("reads the token from the environment for a GH_TOKEN-backed account (no gh auth token spawn)", async () => {
		whichMock.mockResolvedValue("/opt/homebrew/bin/gh");
		const spawnedTokenCmds: string[] = [];
		spawnMock.mockImplementation((cmd: string[]) => {
			if (cmd.join(" ") === "gh auth status --json hosts") {
				return fakeProc(JSON.stringify({
					hosts: {
						"github.com": [
							{ login: "h0x91b-work", host: "github.com", active: true, state: "success", tokenSource: "GH_TOKEN" },
						],
					},
				}));
			}
			if (cmd[1] === "auth" && cmd[2] === "token") {
				spawnedTokenCmds.push(cmd.join(" "));
				return fakeProc("stored-token\n");
			}
			throw new Error(`Unexpected command: ${cmd.join(" ")}`);
		});

		const original = process.env.GH_TOKEN;
		process.env.GH_TOKEN = "env-injected-token";
		try {
			const { getGitHubAuthEnv } = await import("../github");
			await expect(getGitHubAuthEnv({ githubAuthHost: "github.com", githubAuthLogin: "h0x91b-work" }))
				.resolves.toEqual({ GH_TOKEN: "env-injected-token", GITHUB_TOKEN: "env-injected-token" });
			// Env-backed accounts must never invoke `gh auth token --user`.
			expect(spawnedTokenCmds).toEqual([]);
		} finally {
			if (original === undefined) delete process.env.GH_TOKEN;
			else process.env.GH_TOKEN = original;
		}
	});

	it("throws a clear error when a GH_TOKEN-backed account's variable is empty", async () => {
		whichMock.mockResolvedValue("/opt/homebrew/bin/gh");
		spawnMock.mockImplementation((cmd: string[]) => {
			if (cmd.join(" ") === "gh auth status --json hosts") {
				return fakeProc(JSON.stringify({
					hosts: {
						"github.com": [
							{ login: "h0x91b-work", host: "github.com", active: true, state: "success", tokenSource: "GH_TOKEN" },
						],
					},
				}));
			}
			throw new Error(`Unexpected command: ${cmd.join(" ")}`);
		});

		const original = process.env.GH_TOKEN;
		delete process.env.GH_TOKEN;
		try {
			const { getGitHubAuthEnv } = await import("../github");
			await expect(getGitHubAuthEnv({ githubAuthHost: "github.com", githubAuthLogin: "h0x91b-work" }))
				.rejects.toThrow(/authenticated via GH_TOKEN/);
		} finally {
			if (original !== undefined) process.env.GH_TOKEN = original;
		}
	});

	it("neutralizes ambient token env vars when resolving a stored account's token", async () => {
		whichMock.mockResolvedValue("/opt/homebrew/bin/gh");
		let tokenEnv: Record<string, string> | undefined;
		spawnMock.mockImplementation((cmd: string[], opts?: { env?: Record<string, string> }) => {
			if (cmd.join(" ") === "gh auth status --json hosts") {
				return fakeProc(JSON.stringify({
					hosts: {
						"github.com": [
							{ login: "h0x91b", host: "github.com", active: true, state: "success", tokenSource: "keyring" },
						],
					},
				}));
			}
			if (cmd[1] === "auth" && cmd[2] === "token") {
				tokenEnv = opts?.env;
				return fakeProc("stored-token\n");
			}
			throw new Error(`Unexpected command: ${cmd.join(" ")}`);
		});

		const { getGitHubAuthEnv } = await import("../github");
		await getGitHubAuthEnv({ githubAuthHost: "github.com", githubAuthLogin: "h0x91b" });
		expect(tokenEnv).toMatchObject({ GH_TOKEN: "", GITHUB_TOKEN: "", GH_ENTERPRISE_TOKEN: "", GITHUB_ENTERPRISE_TOKEN: "" });
	});

	it("drains stdout before awaiting exit (no pipe-buffer deadlock)", async () => {
		whichMock.mockResolvedValue("/opt/homebrew/bin/gh");
		const encoder = new TextEncoder();
		// A proc that only exits once its stdout has actually been read — mirrors a
		// child blocked on a full pipe buffer until the reader drains it. If runGh
		// awaited exit before reading, this would hang forever.
		function coupledProc(stdout: string) {
			let resolveExited!: (code: number) => void;
			const exited = new Promise<number>((r) => { resolveExited = r; });
			const stdoutStream = new ReadableStream({
				pull(controller) {
					controller.enqueue(encoder.encode(stdout));
					controller.close();
					resolveExited(0);
				},
			});
			return { exited, stdout: stdoutStream, stderr: new ReadableStream({ start(c) { c.close(); } }) };
		}
		spawnMock.mockImplementation((cmd: string[]) => {
			if (cmd.join(" ") === "gh auth status --json hosts") {
				return fakeProc(JSON.stringify({
					hosts: { "github.com": [{ login: "h0x91b", host: "github.com", active: true, state: "success" }] },
				}));
			}
			if (cmd[1] === "auth" && cmd[2] === "token") {
				return fakeProc("secret-token\n");
			}
			return coupledProc('[{"number":7,"url":"https://x/7"}]');
		});

		const { runGitHub } = await import("../github");
		const result = await runGitHub(
			{ githubAuthHost: "github.com", githubAuthLogin: "h0x91b" },
			"/tmp/wt",
			["pr", "list"],
		);
		expect(result.ok).toBe(true);
		expect(result.stdout).toContain('"number":7');
	});

	it("kills a gh command that exceeds its timeout and reports failure", async () => {
		vi.useFakeTimers();
		try {
			whichMock.mockResolvedValue("/opt/homebrew/bin/gh");
			const kill = vi.fn();
			const closedStream = () => new ReadableStream({ start(c) { c.close(); } });
			spawnMock.mockImplementation((cmd: string[]) => {
				if (cmd.join(" ") === "gh auth status --json hosts") {
					return fakeProc(JSON.stringify({
						hosts: { "github.com": [{ login: "h0x91b", host: "github.com", active: true, state: "success" }] },
					}));
				}
				if (cmd[1] === "auth" && cmd[2] === "token") {
					return fakeProc("secret-token\n");
				}
				// The actual command hangs forever — exited never resolves.
				return { exited: new Promise(() => {}), stdout: closedStream(), stderr: closedStream(), kill };
			});

			const { runGitHub } = await import("../github");
			const resultPromise = runGitHub(
				{ githubAuthHost: "github.com", githubAuthLogin: "h0x91b" },
				"/tmp/wt",
				["pr", "list"],
				{ timeoutMs: 5_000 },
			);
			await vi.advanceTimersByTimeAsync(5_000);
			const result = await resultPromise;

			expect(result.ok).toBe(false);
			expect(result.stderr).toMatch(/timed out/i);
			expect(kill).toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	describe("GraphQL transport", () => {
		const account = { host: "github.com", login: "reader", active: true };
		beforeEach(() => spawnMock.mockImplementation(() => fakeProc("reader-token")));

		it("uses the API endpoint for github.com, GHE.com and GHE Server hosts", async () => {
			for (const [host, endpoint] of [["github.com", "https://api.github.com/graphql"], ["team.ghe.com", "https://api.team.ghe.com/graphql"], ["git.example.com", "https://git.example.com/api/graphql"]]) {
				vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: { ok: true } })));
				const { queryGitHub } = await import("../github");
				expect(await queryGitHub({ ...account, host }, "query { viewer { login } }", {}, AbortSignal.timeout(1000)), host).toEqual({ ok: true });
				expect(fetch, host).toHaveBeenCalledWith(endpoint, expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer reader-token" }), redirect: "error" }));
			}
		});
	});

	describe("isPullRequestMerged", () => {
		const PROJECT = { githubAuthHost: "github.com", githubAuthLogin: "h0x91b" };

		function mockGhPrView(state: string | null, ok = true, headRefName = "feat/mine") {
			whichMock.mockResolvedValue("/opt/homebrew/bin/gh");
			spawnMock.mockImplementation((cmd: string[]) => {
				if (cmd[1] === "auth" && cmd[2] === "status") return fakeProc(JSON.stringify({
					hosts: { "github.com": [{ login: "h0x91b", host: "github.com", active: true, state: "success" }] },
				}));
				if (cmd[1] === "auth" && cmd[2] === "token") return fakeProc("secret-token");
				return fakeProc(JSON.stringify({ nameWithOwner: "h0x91b/dev-3.0", url: "https://github.com/h0x91b/dev-3.0" }));
			});
			vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(ok ? { data: { repository: { known: {
				number: 1077, url: "https://github.com/h0x91b/dev-3.0/pull/1077", state, headRefName, commits: { nodes: [] },
				reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
			} } } } : { errors: [{ message: "no such PR" }] })));
		}

		it("answers merged only for a merged PR owned by this branch (or any merged PR when no branch is known)", async () => {
			const cases: Array<[name: string, state: string | null, ok: boolean, head: string, pr: number, branch: string | null, expected: boolean]> = [
				["merged PR on this branch", "MERGED", true, "feat/mine", 1077, "feat/mine", true],
				["open PR", "OPEN", true, "feat/mine", 1077, "feat/mine", false],
				["gh fails (offline / unauthenticated)", null, false, "feat/mine", 1077, "feat/mine", false],
				["merged PR of another branch", "MERGED", true, "contributor/their-feature", 1255, "fix/mine", false],
				["no branch known: no ownership check", "MERGED", true, "contributor/their-feature", 1255, null, true],
			];
			for (const [name, state, ok, head, pr, branch, expected] of cases) {
				vi.resetModules();
				mockGhPrView(state, ok, head);
				const { isPullRequestMerged } = await import("../github");
				expect(await isPullRequestMerged(PROJECT, "/tmp/wt", pr, branch), name).toBe(expected);
			}
		});
	});

	/**
	 * These two strings are gh's own, copied from a live run. The check exists
	 * because the OBVIOUS implementation — match github.com in the remote URL —
	 * is wrong in the field: an SSH config alias hides the host, so
	 * `git@github.com-personal:owner/repo` (the two-accounts setup this repo
	 * itself uses) reads as "not GitHub" while gh resolves it fine.
	 */
	describe("isNotAGitHubRepoError", () => {
		const PROJECT = { githubAuthHost: "github.com", githubAuthLogin: "h0x91b" };

		/** `gh repo view` answering whatever the case under test needs, past the auth handshake. */
		function mockGhRepoView(stdout: string, stderr = "", exitCode = 0) {
			whichMock.mockResolvedValue("/opt/homebrew/bin/gh");
			spawnMock.mockImplementation((cmd: string[]) => {
				if (cmd.join(" ") === "gh auth status --json hosts") {
					return fakeProc(JSON.stringify({
						hosts: { "github.com": [{ login: "h0x91b", host: "github.com", active: true, state: "success" }] },
					}));
				}
				if (cmd[1] === "auth" && cmd[2] === "token") return fakeProc("secret-token\n");
				return fakeProc(stdout, stderr, exitCode);
			});
		}

		describe("findPullRequestForHead", () => {
			const fork = (number: number, owner: string, state = "OPEN", headRefOid = "tip") => ({
				number, url: `https://github.com/h0x91b/dev-3.0/pull/${number}`, state,
				isCrossRepository: true, headRepositoryOwner: { login: owner }, headRefOid,
			});
			const own = (number: number, state = "OPEN") => ({
				number, url: `https://github.com/h0x91b/dev-3.0/pull/${number}`, state,
				isCrossRepository: false, headRepositoryOwner: { login: "h0x91b" },
			});

			// `--head` matches the branch NAME, so a namesake on another fork must
			// never stand in for the PR the review ref actually came from.
			it("picks the PR from the fork the ref came from", async () => {
				mockGhRepoView(JSON.stringify([fork(2070, "someone-else"), fork(2067, "MCaldas"), own(1990)]));
				const { findPullRequestForHead } = await import("../github");
				await expect(findPullRequestForHead(PROJECT, "/tmp/wt", "fix/x", { forkOwner: "mcaldas", headSha: "tip" }))
					.resolves.toMatchObject({ number: 2067, url: "https://github.com/h0x91b/dev-3.0/pull/2067" });
				const args = spawnMock.mock.calls.map(([cmd]) => (cmd as string[]).join(" ")).find((c) => c.includes("pr list"));
				expect(args).toContain("--state all");
			});

			// A reused branch name must not tie a fresh review to an old merged PR,
			// which would make the new review task look merged at once.
			it("never links a merged namesake whose head is another commit", async () => {
				const { findPullRequestForHead } = await import("../github");
				for (const headSha of ["new-tip", null]) {
					mockGhRepoView(JSON.stringify([fork(1800, "mcaldas", "MERGED", "old-tip")]));
					await expect(findPullRequestForHead(PROJECT, "/tmp/wt", "fix/x", { forkOwner: "mcaldas", headSha }), String(headSha)).resolves.toBeNull();
				}
			});
		});
	});
});
