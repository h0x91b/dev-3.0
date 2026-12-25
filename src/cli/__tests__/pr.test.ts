import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handlePr, realPrDeps, type PrCommandResult, type PrDeps } from "../commands/pr";
import { parseArgs, type ParsedArgs } from "../args";
import type { CliContext } from "../context";

vi.mock("../context", () => ({
	readTaskDirect: vi.fn(() => null),
	readProjectDirect: vi.fn(() => null),
}));

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { readProjectDirect, readTaskDirect } from "../context";
const mockReadTask = vi.mocked(readTaskDirect);
const mockReadProject = vi.mocked(readProjectDirect);

let stdoutOutput: string;
let stderrOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

const CWD = "/repo";
const PR_URL = "https://github.com/acme/app/pull/42";

function args(flags: Record<string, string> = {}): ParsedArgs {
	return { positional: [], flags };
}

function ctx(overrides: Partial<CliContext> = {}): CliContext {
	return {
		projectId: "proj-1",
		taskId: "task-1",
		socketPath: "/tmp/x.sock",
		worktreePath: CWD,
		...overrides,
	};
}

const ok = (stdout = ""): PrCommandResult => ({ status: 0, stdout, stderr: "" });
const fail = (stderr: string): PrCommandResult => ({ status: 1, stdout: "", stderr });

const SANDBOX_TLS = 'Get "https://api.github.com/user": tls: failed to verify certificate: x509: OSStatus -26276';

interface Call {
	command: string;
	args: string[];
	cwd: string;
	env?: Record<string, string>;
}

/**
 * A fake process runner: `responses` maps a command prefix (the binary plus its
 * first two arguments, e.g. `gh pr create`) to what it returns. Anything not
 * listed succeeds silently, so a test only spells out what it cares about.
 */
function deps(
	responses: Record<string, PrCommandResult> = {},
	overrides: Partial<PrDeps> = {},
): { deps: PrDeps; calls: Call[] } {
	const calls: Call[] = [];
	const base: PrDeps = {
		run: (command, runArgs, cwd, env) => {
			calls.push({ command, args: runArgs, cwd, env });
			const key = [command, ...runArgs.slice(0, 2)].join(" ");
			for (const [prefix, result] of Object.entries(responses)) {
				if (key.startsWith(prefix)) return result;
			}
			if (command === "git" && runArgs[0] === "rev-parse") return ok("feat/thing\n");
			if (command === "gh" && runArgs[1] === "create") return ok(`${PR_URL}\n`);
			return ok();
		},
		cwd: CWD,
		platform: "darwin",
		originTaskLinkEnabled: () => true,
		readPipedStdin: async () => {
			throw new Error("stdin must only be read for --description -");
		},
		watchUntilMerged: async () => false,
		...overrides,
	};
	return { deps: base, calls };
}

function ran(calls: Call[], command: string, firstArgs: string[]): Call | undefined {
	return calls.find((c) => c.command === command && firstArgs.every((a, i) => c.args[i] === a));
}

/** The body handed to `gh pr create`. */
function bodyOf(calls: Call[]): string {
	const create = ran(calls, "gh", ["pr", "create"])!;
	return create.args[create.args.indexOf("--body") + 1];
}

beforeEach(() => {
	stdoutOutput = "";
	stderrOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
		stdoutOutput += String(chunk);
		return true;
	});
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
		stderrOutput += String(chunk);
		return true;
	});
	exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
		throw new Error(`EXIT_${code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockReadTask.mockReset();
	mockReadTask.mockReturnValue(null);
	mockReadProject.mockReset();
	mockReadProject.mockReturnValue(null);
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

/** Routes by the full argument list, which the prefix table in `deps()` cannot tell apart. */
function forkRepo(
	base: PrDeps,
	{
		originDenied = true,
		remotes = "fork\norigin\n",
		urls = { origin: "https://github.com/acme/app", fork: "git@github.com:me/app.git" } as Record<string, string>,
		parent = "acme/app",
		config = {} as Record<string, string>,
	} = {},
): PrDeps {
	return {
		...base,
		run: (command, runArgs, cwd, env) => {
			const result = base.run(command, runArgs, cwd, env);
			if (command === "gh" && runArgs[0] === "repo") return ok(`${parent}\n`);
			if (command !== "git") return result;
			if (runArgs[0] === "push" && runArgs[2] === "origin" && originDenied) {
				return fail("remote: Permission to acme/app.git denied to me.\nfatal: The requested URL returned error: 403");
			}
			if (runArgs[0] === "config") return config[runArgs[2]] ? ok(`${config[runArgs[2]]}\n`) : fail("");
			if (runArgs[0] === "remote" && runArgs.length === 1) return ok(remotes);
			if (runArgs[1] === "get-url") return ok(`${urls[runArgs[runArgs.length - 1]] ?? ""}\n`);
			return result;
		},
	};
}

describe("dev3 pr create — fork contributors", () => {
	it("pushes to the only other remote when origin is not writable, and opens the PR on origin's repo (GHE host kept)", async () => {
		const cases = [
			{ urls: undefined, repo: "--repo acme/app" },
			{ urls: { origin: "https://ghe.example.com/acme/app.git", fork: "ssh://git@ghe.example.com:2222/me/app.git" }, repo: "--repo ghe.example.com/acme/app" },
		];
		for (const { urls, repo } of cases) {
			stdoutOutput = "";
			const { deps: d, calls } = deps();

			await handlePr("create", args({ title: "T" }), null, forkRepo(d, urls ? { urls } : {}));

			expect(ran(calls, "git", ["push", "--set-upstream", "fork"]), repo).toBeDefined();
			const create = ran(calls, "gh", ["pr", "create"])!;
			expect(create.args.join(" "), repo).toContain(repo);
			expect(create.args.join(" "), repo).toContain("--head me:feat/thing");
			expect(stdoutOutput, repo).toContain("feat/thing → fork");
		}
	});

	it("never guesses a push remote: not a non-fork remote, not one of several", async () => {
		const cases = [
			{ name: "not a fork", opts: { parent: "/" } },
			{ name: "several other remotes", opts: { remotes: "fork\nmirror\norigin\n" } },
		];
		for (const { name, opts } of cases) {
			stderrOutput = "";
			const { deps: d, calls } = deps();

			await expect(handlePr("create", args({ title: "T" }), null, forkRepo(d, opts)), name).rejects.toThrow(/EXIT_/);

			expect(ran(calls, "git", ["push", "--set-upstream", "fork"]), name).toBeUndefined();
			expect(ran(calls, "gh", ["pr", "create"]), name).toBeUndefined();
			expect(stderrOutput, name).toContain("remote.pushDefault");
		}
	});
});

describe("dev3 pr create — merge watch", () => {
	it("subscribes the task's agent to the merge, and never outside a task", async () => {
		const watchUntilMerged = vi.fn(async () => true);
		const context = ctx();

		await handlePr("create", args({ title: "T" }), context, deps({ "gh api user": ok("home\n") }, { watchUntilMerged }).deps);

		expect(watchUntilMerged).toHaveBeenCalledWith(context, "home");
		expect(stdoutOutput).toContain("until merged");
		expect(stdoutOutput).toContain("a red CI run");
		expect(stdoutOutput).not.toContain("No watch armed");

		watchUntilMerged.mockClear();
		await handlePr("create", args({ title: "T" }), null, deps({}, { watchUntilMerged }).deps);
		expect(watchUntilMerged).not.toHaveBeenCalled();
	});
});

describe("dev3 pr create — an account without access", () => {
	it("names the account and how to choose another, exits 65, and switches nothing", async () => {
		for (const stderr of ["GraphQL: Could not resolve to a Repository with the name 'acme/app'. (repository)", "pull request create failed: GraphQL: must be a collaborator (createPullRequest)"]) {
			stderrOutput = "";
			const { deps: d, calls } = deps({ "gh pr create": fail(stderr), "gh api user": ok("work\n") });
			await expect(handlePr("create", args({ title: "T" }), ctx(), d)).rejects.toThrow("EXIT_65");
			expect(stderrOutput).toContain("GitHub account used: work.");
			expect(stderrOutput).toContain("GH_TOKEN=");
			expect(calls.filter((c) => c.args[1] === "create")).toHaveLength(1);
			expect(calls.some((c) => c.args[1] === "switch")).toBe(false);
		}
		const { deps: other } = deps({ "gh pr create": fail("a pull request already exists") });
		stderrOutput = "";
		await expect(handlePr("create", args({ title: "T" }), ctx(), other)).rejects.toThrow("EXIT_1");
		expect(stderrOutput).not.toContain("GitHub account used");
	});
});

describe("dev3 pr create — happy path", () => {
	it("pushes the branch, opens the pull request, and prints its URL even amid gh chatter", async () => {
		const { deps: d, calls } = deps({
			"gh pr create": ok(`Creating pull request for feat/thing into main\n\n${PR_URL}\n`),
		});

		await handlePr("create", args({ title: "Add a thing", description: "Why it exists", draft: "true" }), null, d);

		expect(ran(calls, "git", ["push", "--set-upstream", "origin", "feat/thing:refs/heads/feat/thing"])).toBeDefined();
		const create = ran(calls, "gh", ["pr", "create"])!;
		expect(create.args).toContain("Add a thing");
		expect(create.args).toContain("Why it exists");
		expect(create.args).toContain("--draft");
		expect(create.cwd).toBe(CWD);
		expect(stdoutOutput).toContain("feat/thing → origin");
		expect(stdoutOutput).toContain(PR_URL);
	});
});

describe("dev3 pr create — gh must be installed and logged in", () => {
	it("exits 23 and pushes nothing when gh is absent", async () => {
		const { deps: d, calls } = deps({ "gh --version": { status: null, stdout: "", stderr: "ENOENT" } });

		await expect(handlePr("create", args({ title: "T" }), null, d)).rejects.toThrow("EXIT_23");

		expect(ran(calls, "git", ["push"])).toBeUndefined();
		expect(stderrOutput).toContain("gh auth login");
	});
});

// h0x91b/dev-3.0#1925: under an agent sandbox Go's TLS check fails, and `gh auth
// status` words that as an invalid token. Re-login advice there is a dead end.
describe("dev3 pr create — a blocked TLS check is not a logout", () => {
	it("exits 28, pushes nothing and never sends the agent to re-login when auth status shows the TLS error", async () => {
		const { deps: d, calls } = deps({ "gh auth status": fail(SANDBOX_TLS) });

		await expect(handlePr("create", args({ title: "T" }), null, d)).rejects.toThrow("EXIT_28");

		expect(ran(calls, "git", ["push"])).toBeUndefined();
		expect(ran(calls, "gh", ["api", "user"])).toBeUndefined();
		expect(stderrOutput).toContain("NOT a credential problem");
		expect(stderrOutput).not.toContain("Run `gh auth login`");
	});
});

describe("dev3 pr create — --description - reads stdin", () => {
	const create = (piped: string | null, context: CliContext | null, overrides: Partial<PrDeps> = {}) => {
		const { deps: d, calls } = deps({}, { readPipedStdin: async () => piped, ...overrides });
		return { calls, done: handlePr("create", parseArgs(["--title", "T", "--description", "-"]), context, d) };
	};

	it("sends every line, with the footer exactly once inside a task and never when turned off", async () => {
		const markdown = "First line\n\n- Second line\n";

		const linked = create(markdown, ctx());
		await linked.done;
		const body = bodyOf(linked.calls);
		expect(body.startsWith("First line\n\n- Second line\n\n---\n")).toBe(true);
		expect(body.split("Origin task in dev3")).toHaveLength(2);

		const optedOut = create(markdown, ctx(), { originTaskLinkEnabled: () => false });
		await optedOut.done;
		expect(bodyOf(optedOut.calls)).toBe("First line\n\n- Second line");
	});
});

describe("dev3 pr create — the base branch", () => {
	it("defaults to the task's base branch, lets --base win, and omits --base with neither", async () => {
		mockReadTask.mockReturnValue({ baseBranch: "develop" });
		const baseOf = (call: Call) => call.args[call.args.indexOf("--base") + 1];

		const first = deps();
		await handlePr("create", args({ title: "T" }), ctx(), first.deps);
		expect(baseOf(ran(first.calls, "gh", ["pr", "create"])!)).toBe("develop");
		expect(stdoutOutput).toContain("develop");

		const second = deps();
		await handlePr("create", args({ title: "T", base: "release/9" }), ctx(), second.deps);
		expect(baseOf(ran(second.calls, "gh", ["pr", "create"])!)).toBe("release/9");

		const third = deps();
		await handlePr("create", args({ title: "T" }), null, third.deps);
		expect(ran(third.calls, "gh", ["pr", "create"])!.args).not.toContain("--base");
	});

	it("refuses when the checked-out branch IS the base branch; in a shared folder without telling it to branch", async () => {
		mockReadTask.mockReturnValue({ baseBranch: "main" });
		const cases = [
			{ name: "worktree", project: null, contains: "Create a branch", absent: "do not create or switch a branch here" },
			{ name: "shared folder", project: { id: "p", name: "P", path: "/p", gitWorkflow: false }, contains: "do not create or switch a branch here", absent: "Create a branch" },
		];
		for (const { name, project, contains, absent } of cases) {
			stderrOutput = "";
			mockReadProject.mockReturnValue(project as never);
			const { deps: d, calls } = deps({ "git rev-parse": ok("main\n") });

			await expect(handlePr("create", args({ title: "T" }), ctx(), d), name).rejects.toThrow("EXIT_1");

			expect(ran(calls, "git", ["push"]), name).toBeUndefined();
			expect(stderrOutput, name).toContain("base branch");
			expect(stderrOutput, name).toContain(contains);
			expect(stderrOutput, name).not.toContain(absent);
		}
	});
});

describe("dev3 pr create — auto-merge", () => {
	it("never enables auto-merge unless asked, squashes by default, and accepts a named strategy", async () => {
		const unasked = deps();
		await handlePr("create", args({ title: "T" }), null, unasked.deps);
		expect(ran(unasked.calls, "gh", ["pr", "merge"])).toBeUndefined();

		const squash = deps();
		await handlePr("create", args({ title: "T", "auto-merge": "true" }), null, squash.deps);
		expect(ran(squash.calls, "gh", ["pr", "merge"])!.args).toEqual(["pr", "merge", "--auto", "--squash", PR_URL]);
		expect(stdoutOutput).toContain("Auto-merge   enabled (squash)");

		const rebase = deps();
		await handlePr("create", args({ title: "T", "auto-merge": "rebase" }), null, rebase.deps);
		expect(ran(rebase.calls, "gh", ["pr", "merge"])!.args).toContain("--rebase");
	});
});

describe("dev3 pr auto-merge", () => {
	it("squashes the current branch's PR by default in the task's worktree, without touching git", async () => {
		const { deps: d, calls } = deps({}, { cwd: "/somewhere/else" });

		await handlePr("auto-merge", args(), ctx({ worktreePath: "/wt" }), d);

		const merge = ran(calls, "gh", ["pr", "merge"])!;
		expect(merge.args).toEqual(["pr", "merge", "--auto", "--squash"]);
		expect(merge.cwd).toBe("/wt");
		expect(calls.every((c) => c.command === "gh")).toBe(true);
		expect(stdoutOutput).toContain("Auto-merge   enabled (squash)");
	});

	it("accepts a strategy and an explicit pull request, and clears with --off", async () => {
		const explicit = deps();
		await handlePr("auto-merge", { positional: ["1722"], flags: { strategy: "rebase" } }, null, explicit.deps);
		expect(ran(explicit.calls, "gh", ["pr", "merge"])!.args).toEqual(["pr", "merge", "--auto", "--rebase", "1722"]);
		expect(stdoutOutput).toContain("on 1722");

		const off = deps();
		await handlePr("auto-merge", args({ off: "true" }), null, off.deps);
		expect(ran(off.calls, "gh", ["pr", "merge"])!.args).toEqual(["pr", "merge", "--disable-auto"]);
		expect(stdoutOutput).toContain("cleared");
	});

	/**
	 * `dev3 pr auto-merge --off 1722` parses as `off="1722"` with NO positional, because
	 * a bare `--flag` swallows the next token. Read as a boolean that is "not true", it
	 * did the exact opposite of the request — it ENABLED auto-merge on the branch's own
	 * pull request, and one of ours merged that way. It must refuse instead.
	 */
	it("refuses --off with a value instead of silently enabling auto-merge", async () => {
		const { deps: d, calls } = deps();

		await expect(handlePr("auto-merge", args({ off: "1722" }), null, d)).rejects.toThrow("EXIT_3");

		expect(calls).toEqual([]);
		expect(stderrOutput).toContain("takes no value");
		expect(stderrOutput).toContain("dev3 pr auto-merge 1722 --off");
	});
});

describe("dev3 pr — the project's GitHub account", () => {
	const TOKEN = "gho_project_token_value";
	const savedEnv: Record<string, string | undefined> = {};
	const TOKEN_VARS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];

	beforeEach(() => {
		for (const name of TOKEN_VARS) {
			savedEnv[name] = process.env[name];
			delete process.env[name];
		}
	});
	afterEach(() => {
		for (const name of TOKEN_VARS) {
			if (savedEnv[name] === undefined) delete process.env[name];
			else process.env[name] = savedEnv[name];
		}
	});

	function withAccount(login: string | null, host?: string) {
		mockReadProject.mockReturnValue({ id: "proj-1", name: "p", path: "/repo", githubAuthLogin: login, githubAuthHost: host ?? null });
	}

	it("runs push, create and merge as the configured account, token only in the child env", async () => {
		withAccount("work-bot");
		const { deps: d, calls } = deps({ "gh auth token": ok(`${TOKEN}\n`) });

		await handlePr("create", args({ title: "T", "auto-merge": "true" }), ctx(), d);

		const tokenCall = ran(calls, "gh", ["auth", "token"])!;
		expect(tokenCall.args).toEqual(["auth", "token", "--hostname", "github.com", "--user", "work-bot"]);
		expect(tokenCall.env).toMatchObject({ GH_TOKEN: "", GITHUB_TOKEN: "" });
		for (const call of [ran(calls, "gh", ["auth", "status"]), ran(calls, "git", ["push"]), ran(calls, "gh", ["pr", "create"]), ran(calls, "gh", ["pr", "merge"])]) {
			expect(call?.env).toMatchObject({ GH_TOKEN: TOKEN, GITHUB_TOKEN: TOKEN });
		}
		expect(calls.some((c) => c.command === "gh" && c.args[0] === "auth" && c.args[1] === "switch")).toBe(false);
		expect(stdoutOutput).toContain("acting as work-bot@github.com");
		expect(stdoutOutput + stderrOutput).not.toContain(TOKEN);
	});
});

describe("dev3 pr create — real git push destination (#2289)", () => {
	let root: string;
	const git = (cwd: string, ...gitArgs: string[]) =>
		execFileSync("git", gitArgs, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } }).trim();

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-pr-push-"));
		git(root, "init", "-q", "--bare", "-b", "main", "remote.git");
		git(root, "clone", "-q", "remote.git", "wt");
		const wt = join(root, "wt");
		git(wt, "config", "user.email", "t@example.com");
		git(wt, "config", "user.name", "T");
		git(wt, "commit", "-q", "--allow-empty", "-m", "init");
		git(wt, "push", "-q", "origin", "main");
		// A task branch that still tracks the base after a `git branch -m` rename.
		git(wt, "checkout", "-q", "-b", "dev3/task-x", "--track", "origin/main");
		git(wt, "branch", "-m", "dev3/task-x", "fix/example");
		git(wt, "commit", "-q", "--allow-empty", "-m", "work");
		git(wt, "config", "push.default", "upstream");
	});

	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it("pushes to a same-named remote branch and leaves the base untouched", async () => {
		const wt = join(root, "wt");
		const remote = join(root, "remote.git");
		const baseBefore = git(remote, "rev-parse", "refs/heads/main");
		const { deps: fake } = deps();
		const d: PrDeps = {
			...fake,
			cwd: wt,
			run: (command, runArgs, cwd, env) =>
				command === "git" ? realPrDeps.run(command, runArgs, cwd, env) : fake.run(command, runArgs, cwd, env),
		};

		await handlePr("create", args({ title: "T", base: "main" }), null, d);

		expect(git(remote, "rev-parse", "refs/heads/main")).toBe(baseBefore);
		expect(git(remote, "rev-parse", "refs/heads/fix/example")).toBe(git(wt, "rev-parse", "HEAD"));
		expect(git(wt, "config", "--get", "branch.fix/example.merge")).toBe("refs/heads/fix/example");
	});
});
