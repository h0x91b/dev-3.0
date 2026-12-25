import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { ParsedArgs } from "../args";
import { exitError, exitUsage } from "../output";
import { readProjectDirect, readTaskDirect, type CliContext } from "../context";
import { rejectUnknownFlags } from "../flag-validation";
import { DEV3_HOME } from "../../bun/paths";
import { buildTaskPrDeepLinkSection, deepLinkSchemeRegistered } from "../../shared/deep-link";
import { taskProtocolMode } from "../../shared/types";
import { CLI_EXIT_CODE_COMMAND_FAILED, CLI_EXIT_CODE_GITHUB_NO_ACCESS, CLI_EXIT_CODE_GH_TLS_UNVERIFIED, CLI_EXIT_CODE_GH_UNAVAILABLE } from "../../shared/cli-exit-codes";
import { sendRequest } from "../socket-client";
import { GH_LOGIN_ARGS, GH_TOKEN_ENV_VARS, hasGitHubTokenInEnv, parseGitHubLogin } from "../gh-login";
import { senderAgentParams } from "../sender-agent";
import { readStdin } from "../stdin";

const USAGE = `Usage: dev3 pr create --title "..." [--description "..." | --description -] [--base <branch>] [--draft] [--assignee <login>] [--auto-merge[=squash|merge|rebase]]
       dev3 pr auto-merge [<number|url>] [--strategy squash|merge|rebase] [--off]
       dev3 pr watch [--until ci|merged|ci,merged] [--pr <N>] [--task <id>] [--project <id>] [--off|--list]`;

/** Merge strategies `gh pr merge` accepts; `--auto-merge` with no value means squash. */
const MERGE_METHODS = ["squash", "merge", "rebase"] as const;
type MergeMethod = (typeof MERGE_METHODS)[number];

export interface PrCommandResult {
	status: number | null;
	stdout: string;
	stderr: string;
}

export interface PrDeps {
	/** Run a binary and capture its output; `env` is merged over the inherited one. Tests inject a fake. */
	run(command: string, args: string[], cwd: string, env?: Record<string, string>): PrCommandResult;
	cwd: string;
	platform: NodeJS.Platform;
	/** `false` when the user turned the PR→task footer off in Settings → Tasks. */
	originTaskLinkEnabled(): boolean;
	/** The piped stdin; `null` when stdin is a terminal, where reading would wait for a human. */
	readPipedStdin(): Promise<string | null>;
	/** Subscribe the calling agent to its branch PR's merge, read as the login that opened it; `false` when the app cannot. */
	watchUntilMerged(context: CliContext, githubLogin?: string): Promise<boolean>;
}

export const realPrDeps: PrDeps = {
	run: (command, args, cwd, env) => {
		try {
			const res = spawnSync(command, args, {
				cwd,
				encoding: "utf-8",
				timeout: 120_000,
				...(env ? { env: { ...process.env, ...env } } : {}),
			});
			return { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "" };
		} catch (err) {
			return { status: null, stdout: "", stderr: String(err) };
		}
	},
	cwd: process.cwd(),
	platform: process.platform,
	originTaskLinkEnabled: () => {
		// Read settings.json directly rather than through src/bun/settings.ts: that
		// module pulls the backend's logger and data layer into the CLI's startup
		// graph, and this is one boolean.
		try {
			const file = `${DEV3_HOME}/settings.json`;
			if (!existsSync(file)) return true;
			const parsed = JSON.parse(readFileSync(file, "utf-8")) as { prOriginTaskLink?: unknown };
			return parsed.prOriginTaskLink !== false;
		} catch {
			return true;
		}
	},
	readPipedStdin: async () => (process.stdin.isTTY ? null : readStdin()),
	watchUntilMerged: async (context, githubLogin) => {
		if (!context.socketPath || !context.taskId) return false;
		// No PR number: a number the app cannot tie to this branch would become a "followed" PR, not the task's own.
		// Just over the app's 15 s cap on its `gh` lookup, so a stalled socket costs seconds, not a minute.
		const resp = await sendRequest(context.socketPath, "pr.watch.add", {
			taskId: context.taskId,
			projectId: context.projectId,
			until: "merged",
			sourceTaskId: context.taskId,
			...(githubLogin ? { githubLogin } : {}),
			...senderAgentParams(context),
		}, { timeoutMs: 20_000 }).catch(() => null);
		return resp?.ok === true;
	},
};

/**
 * `dev3 pr` — the pull-request verbs that used to be a hand-written `gh` recipe:
 * `create` (push + open, footer included) and `auto-merge` (set or clear it).
 * `watch` is the odd one out: it needs the app, so `main.ts` routes it to `pr-watch.ts`.
 *
 * It is `gh` end to end and deliberately so: `gh` is the only forge client dev3
 * speaks, and an unauthenticated `gh` is refused up front (exit 23) rather than
 * discovered halfway through, after the branch was already pushed. A `gh` whose
 * TLS check is blocked (an agent sandbox) is refused up front too, as exit 28.
 */
export async function handlePr(
	subcommand: string | undefined,
	args: ParsedArgs,
	context: CliContext | null,
	deps: PrDeps = realPrDeps,
): Promise<void> {
	if (subcommand === "create") return await createPr(args, context, deps);
	if (subcommand === "auto-merge") return await setAutoMerge(args, context, deps);
	exitUsage(`Unknown subcommand: dev3 pr ${subcommand ?? ""}`.trim() + `\n${USAGE}`);
}

/**
 * `dev3 pr auto-merge` — enable (or with `--off` clear) auto-merge on a pull
 * request that already exists. With no argument `gh` resolves the pull request
 * of the branch checked out here, which is the case that matters: a task that
 * got its approval to merge after the pull request was opened.
 */
async function setAutoMerge(args: ParsedArgs, context: CliContext | null, deps: PrDeps): Promise<void> {
	rejectUnknownFlags(args, ["strategy", "off"]);

	const off = requireValuelessFlag(args, "off");
	if (off && args.flags.strategy !== undefined) {
		exitUsage("--off clears auto-merge, so it takes no --strategy.");
	}
	const strategy = off ? null : (resolveMergeMethod(args.flags.strategy ?? "true", "--strategy") as MergeMethod);
	const target = args.positional[0]?.trim();

	const cwd = context?.worktreePath ?? deps.cwd;
	deps = withProjectGitHubAccount(deps, context, cwd);
	requireAuthenticatedGh(deps);

	const ghArgs = off ? ["pr", "merge", "--disable-auto"] : ["pr", "merge", "--auto", `--${strategy}`];
	if (target) ghArgs.push(target);

	const res = deps.run("gh", ghArgs, cwd);
	if (res.status !== 0) {
		exitError(
			off ? "gh could not clear auto-merge" : `gh could not enable auto-merge (${strategy})`,
			[ghFailureDetail(res), accountHint(res, cwd, deps)].filter(Boolean).join("\n"),
			accessExitCode(res),
		);
	}

	const which = target ? ` on ${target}` : "";
	process.stdout.write(off ? `Auto-merge   cleared${which}\n` : `Auto-merge   enabled (${strategy})${which}\n`);
}

async function createPr(args: ParsedArgs, context: CliContext | null, deps: PrDeps): Promise<void> {
	// Deliberately no `--task`: the pull request is opened for the branch checked
	// out HERE, so naming another task would push one branch and describe another.
	rejectUnknownFlags(args, ["title", "description", "base", "draft", "assignee", "auto-merge"]);

	const title = (args.flags.title ?? "").trim();
	if (!title) exitUsage(`--title is required.\n${USAGE}`);
	const draft = requireValuelessFlag(args, "draft");
	const mergeMethod = resolveMergeMethod(args.flags["auto-merge"]);
	// `--description` with nothing after it parses as the string "true", which would
	// publish a PR body of "true" or silently an empty one. Neither is what was meant.
	if (args.flags.description === "true") {
		exitUsage('--description needs a value: --description "..." , --description @file, --description - (stdin), or drop the flag.');
	}
	const assignees = resolveAssignees(args);
	const description = args.flags.description === "-" ? await descriptionFromStdin(deps) : args.flags.description;

	const cwd = context?.worktreePath ?? deps.cwd;
	deps = withProjectGitHubAccount(deps, context, cwd);
	requireAuthenticatedGh(deps);

	const branch = currentBranch(cwd, deps);
	const base = args.flags.base?.trim() || taskBaseBranch(context);
	if (base && base === branch) {
		exitError(
			`The current branch IS the base branch (${branch}) — there is nothing to open a pull request from.`,
			inSharedFolder(context)
				? "This folder is shared with other tasks, so do not create or switch a branch here: open the PR from a worktree of this repository, or ask the user."
				: "Create a branch, commit the work, and run this again.",
		);
	}

	const remote = pushBranch(branch, cwd, deps);

	const ghArgs = ["pr", "create", "--title", title, "--body", prBody(description, context, deps)];
	if (remote !== "origin") {
		// A fork head: gh must open the PR on origin's repository, naming the fork's owner.
		const upstream = remoteRepo("origin", cwd, deps);
		const head = remoteRepo(remote, cwd, deps, { push: true });
		if (upstream && head && repoName(head) !== repoName(upstream)) {
			ghArgs.push("--repo", repoName(upstream), "--head", `${head.owner}:${branch}`);
		}
	}
	if (base) ghArgs.push("--base", base);
	if (draft) ghArgs.push("--draft");
	for (const login of assignees) ghArgs.push("--assignee", login);

	const created = deps.run("gh", ghArgs, cwd);
	if (created.status !== 0) {
		exitError(
			"gh pr create failed",
			[ghFailureDetail(created, `The branch ${branch} is already pushed; check whether the pull request exists before retrying.`), accountHint(created, cwd, deps)].filter(Boolean).join("\n"),
			accessExitCode(created),
		);
	}

	const url = prUrl(created.stdout);
	process.stdout.write(`Pushed       ${branch} → ${remote}\n`);
	process.stdout.write(`Pull request ${url || "created (gh printed no URL)"}\n`);
	if (base) process.stdout.write(`Base         ${base}\n`);

	if (context?.taskId) await announceMergeWatch(context, cwd, deps);

	if (mergeMethod) {
		// Auto-merge is a second call, so the PR exists either way: a repo with the
		// strategy disabled must not read as "no pull request was opened".
		const mergeTarget = url ? [url] : [];
		const merged = deps.run("gh", ["pr", "merge", "--auto", `--${mergeMethod}`, ...mergeTarget], cwd);
		if (merged.status !== 0) {
			exitError(
				`The pull request was created but auto-merge (${mergeMethod}) could not be enabled`,
				ghFailureDetail(merged),
			);
		}
		process.stdout.write(`Auto-merge   enabled (${mergeMethod})\n`);
	}
}

/** `--description -`: refused rather than published when nothing was piped, before anything is pushed. */
async function descriptionFromStdin(deps: PrDeps): Promise<string> {
	const piped = await deps.readPipedStdin();
	if (piped === null) {
		exitUsage("--description - reads the text from stdin, but stdin is a terminal. Pipe or heredoc the text, or use --description @file.");
	}
	if (!piped.trim()) {
		exitUsage("--description - reads the text from stdin, but stdin was empty. Drop the flag to open the pull request without a description.");
	}
	return piped;
}

/**
 * The merge lands long after this turn ends; the watch is what wakes the agent to
 * request completion. Armed before auto-merge, whose failure exits.
 */
async function announceMergeWatch(context: CliContext, cwd: string, deps: PrDeps): Promise<void> {
	if (readProjectDirect(context.projectId)?.kind === "virtual") {
		process.stdout.write("PR watch is not available for Operations tasks yet — check the pull request with gh.\n");
	} else if (await deps.watchUntilMerged(context, actingLogin(cwd, deps))) {
		process.stdout.write("Watching     until merged — dev3 messages you on the merge or a red CI run; do not poll gh.\n");
	} else {
		process.stdout.write("No watch armed. Run `dev3 pr watch --until merged` — dev3 messages you on the merge or a red CI run; do not poll gh.\n");
	}
}

/**
 * Push to git's own triangular-workflow remote (`branch.<b>.pushRemote`, then
 * `remote.pushDefault`), else origin. When origin refuses and exactly one other
 * remote exists that GitHub calls a fork of origin, push there instead.
 */
function pushBranch(branch: string, cwd: string, deps: PrDeps): string {
	const configured = [`branch.${branch}.pushRemote`, "remote.pushDefault"]
		.map((key) => deps.run("git", ["config", "--get", key], cwd))
		.find((res) => res.status === 0 && res.stdout.trim())?.stdout.trim();
	// An explicit `<branch>:refs/heads/<branch>` refspec: with a bare `<branch>` and
	// `push.default=upstream`, git maps the push onto the inherited upstream — the
	// base, for a task branch renamed with `git branch -m` (#2289).
	const push = (remote: string) => deps.run("git", ["push", "--set-upstream", remote, `${branch}:refs/heads/${branch}`], cwd);
	const remote = configured ?? "origin";
	const first = push(remote);
	if (first.status === 0) return remote;

	const detail = first.stderr.trim() || first.stdout.trim();
	if (!configured && /permission to .* denied|returned error: 403/i.test(detail)) {
		const others = deps.run("git", ["remote"], cwd).stdout.split("\n").map((r) => r.trim()).filter((r) => r && r !== "origin");
		if (others.length === 1 && isForkOfOrigin(others[0], cwd, deps) && push(others[0]).status === 0) return others[0];
		exitError(
			`git push failed for branch ${branch}: origin is not writable for this account`,
			`${detail}\nPush to your fork instead: \`git config remote.pushDefault <fork-remote>\`, then run this again.`,
		);
	}
	exitError(`git push failed for branch ${branch}`, detail);
}

interface RemoteRepo {
	host: string;
	owner: string;
	repo: string;
}

/** The repository a remote fetches from (or pushes to), parsed from its https / scp / ssh:// URL. */
function remoteRepo(remote: string, cwd: string, deps: PrDeps, { push = false } = {}): RemoteRepo | null {
	const url = deps.run("git", ["remote", "get-url", ...(push ? ["--push"] : []), remote], cwd).stdout.trim();
	const match = url.match(/^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
	return match ? { host: match[1].toLowerCase(), owner: match[2], repo: match[3] } : null;
}

/** gh's `[HOST/]OWNER/REPO`: a GitHub Enterprise host must be named or gh asks github.com. */
function repoName({ host, owner, repo }: RemoteRepo): string {
	return `${host === "github.com" ? "" : `${host}/`}${owner}/${repo}`.toLowerCase();
}

/** Only a remote GitHub itself calls a fork of origin may take the branch unasked. */
function isForkOfOrigin(remote: string, cwd: string, deps: PrDeps): boolean {
	const upstream = remoteRepo("origin", cwd, deps);
	const candidate = remoteRepo(remote, cwd, deps, { push: true });
	if (!upstream || !candidate || candidate.host !== upstream.host) return false;
	const parent = deps.run("gh", ["repo", "view", repoName(candidate), "--json", "parent", "--jq", '.parent.owner.login + "/" + .parent.name'], cwd);
	return parent.status === 0 && parent.stdout.trim().toLowerCase() === `${upstream.owner}/${upstream.repo}`.toLowerCase();
}

/**
 * `--assignee` logins, repeatable or comma-separated like `gh pr create --assignee`.
 * Only what was passed: nothing is ever assigned by default or inferred.
 */
function resolveAssignees(args: ParsedArgs): string[] {
	const raw = args.repeated?.assignee ?? (args.flags.assignee !== undefined ? [args.flags.assignee] : []);
	const logins = raw.flatMap((value) => {
		if (value === "true") exitUsage("--assignee needs a login: --assignee <login>[,<login>...], or drop the flag.");
		return value.split(",").map((login) => login.trim()).filter(Boolean);
	});
	if (raw.length > 0 && logins.length === 0) {
		exitUsage("--assignee needs a login: --assignee <login>[,<login>...], or drop the flag.");
	}
	return logins;
}

/**
 * A switch that takes no value, refused rather than reinterpreted when it got one.
 * `dev3 pr auto-merge --off 1722` parses as `off="1722"` with no positional, which
 * read as "off is not set" and silently did the OPPOSITE — it ENABLED auto-merge on
 * the branch's own pull request. A refusal cannot do that; it names the fix instead.
 */
export function requireValuelessFlag(args: ParsedArgs, flag: string): boolean {
	const raw = args.flags[flag];
	if (raw === undefined) return false;
	if (raw === "true") return true;
	exitUsage(
		`--${flag} takes no value (got "${raw}"). A positional argument goes BEFORE the switch, e.g. \`dev3 pr auto-merge ${raw} --${flag}\`.`,
	);
}

/** Flag absent → null; passed with no value → squash; otherwise the named strategy. */
function resolveMergeMethod(raw: string | undefined, flag = "--auto-merge"): MergeMethod | null {
	if (raw === undefined) return null;
	if (raw === "true") return "squash";
	const value = raw.trim().toLowerCase();
	if (!(MERGE_METHODS as readonly string[]).includes(value)) {
		exitUsage(`${flag} takes one of ${MERGE_METHODS.join(", ")} (default squash), got "${raw}".`);
	}
	return value as MergeMethod;
}

/**
 * Run every `gh`/`git` call as the GitHub account chosen for this project in
 * Project Settings (`githubAuthLogin`/`githubAuthHost`), the same account the
 * app's own PR buttons use. Without it `gh` acts as whichever account is active
 * globally — and another agent may have just switched that.
 *
 * The token travels only in the child env of these calls: nothing is switched,
 * written to disk, or printed. A token the caller already exported wins (an
 * explicit per-command override), and no project account means today's behaviour.
 */
export function withProjectGitHubAccount(deps: PrDeps, context: CliContext | null, cwd: string): PrDeps {
	if (!context?.projectId) return deps;
	if (hasGitHubTokenInEnv()) return deps;
	const project = readProjectDirect(context.projectId);
	const login = project?.githubAuthLogin?.trim();
	if (!login) return deps;
	const host = project?.githubAuthHost?.trim() || "github.com";

	// Ambient token vars blanked so they cannot answer for a different --user.
	const neutral = Object.fromEntries(GH_TOKEN_ENV_VARS.map((name) => [name, ""]));
	const res = deps.run("gh", ["auth", "token", "--hostname", host, "--user", login], cwd, neutral);
	// gh could not even start: leave the "gh is not installed" verdict to requireAuthenticatedGh.
	if (res.status === null) return deps;
	const token = res.stdout.trim();
	if (res.status !== 0 || !token) {
		exitError(
			`this project's GitHub account ${login}@${host} (Project Settings) has no token in gh`,
			`Run \`gh auth login --hostname ${host}\` as ${login}, or clear the account in Project Settings.\n${res.stderr.trim()}`,
			CLI_EXIT_CODE_GH_UNAVAILABLE,
		);
	}
	const publicHost = host === "github.com" || host.endsWith(".ghe.com");
	const tokenEnv: Record<string, string> = publicHost
		? { GH_TOKEN: token, GITHUB_TOKEN: token }
		: { GH_ENTERPRISE_TOKEN: token, GITHUB_ENTERPRISE_TOKEN: token };
	process.stdout.write(`GitHub       acting as ${login}@${host} (project setting)\n`);
	return { ...deps, run: (command, args, runCwd, env) => deps.run(command, args, runCwd, { ...tokenEnv, ...env }) };
}

/**
 * Refuse before anything is pushed when `gh` is missing or logged out — the one
 * precondition the command has. Exit 23 so a caller can tell "authenticate
 * first" from a pull request that genuinely failed to open, and exit 28 when the
 * real cause is a blocked TLS check, so nobody is sent to re-login for it.
 */
function requireAuthenticatedGh(deps: PrDeps): void {
	const version = deps.run("gh", ["--version"], deps.cwd);
	if (version.status !== 0) {
		exitError(
			"the GitHub CLI (`gh`) is not available",
			"`dev3 pr create` is gh end to end. Install it (https://cli.github.com) and run `gh auth login`.",
			CLI_EXIT_CODE_GH_UNAVAILABLE,
		);
	}
	const auth = deps.run("gh", ["auth", "status"], deps.cwd);
	if (auth.status === 0) return;

	// `gh auth status` reports a token it could not VERIFY as "invalid", and under
	// an agent sandbox that verification dies in TLS. One read-only call tells a
	// blocked certificate check apart from credentials that are really bad.
	const probe = isTlsVerificationFailure(ghOutput(auth)) ? null : deps.run("gh", ["api", "user", "--jq", ".login"], deps.cwd);
	if (!probe || isTlsVerificationFailure(ghOutput(probe))) {
		exitError(
			"`gh` could not verify GitHub's TLS certificate — nothing was pushed",
			`${GH_TLS_HINT}\n${ghOutput(probe ?? auth)}`,
			CLI_EXIT_CODE_GH_TLS_UNVERIFIED,
		);
	}
	if (probe.status === 0) return;
	exitError(
		"`gh` is not authenticated",
		`Run \`gh auth login\` first, then try again.\n${ghOutput(auth)}`,
		CLI_EXIT_CODE_GH_UNAVAILABLE,
	);
}

/**
 * Go's TLS stack on macOS asks `trustd` to verify certificates; an agent sandbox
 * that blocks that Mach service makes every Go binary (gh, terraform) fail with
 * OSStatus -26276 while curl and git still work. See h0x91b/dev-3.0#1925.
 */
const TLS_VERIFICATION_FAILURE = /tls: failed to verify certificate|x509: OSStatus -26276/;

export const GH_TLS_HINT = [
	"This is NOT a credential problem: do not run `gh auth login` or switch accounts.",
	"`x509: OSStatus -26276` means an agent sandbox is blocking macOS certificate checks (trustd) for Go programs such as gh.",
	"Ask the user to approve running this one command outside the sandbox, through the agent's own permission prompt — never bypass a denial.",
	"The user may instead choose to set Claude Code's sandbox.enableWeakerNetworkIsolation, which allows trustd at a documented security cost.",
	"Any other certificate error points at a proxy or a custom CA.",
].join("\n");

function isTlsVerificationFailure(output: string): boolean {
	return TLS_VERIFICATION_FAILURE.test(output);
}

function ghOutput(res: PrCommandResult): string {
	return res.stderr.trim() || res.stdout.trim();
}

/** A failed gh call's detail, with the TLS explanation when that is what failed. */
function ghFailureDetail(res: PrCommandResult, afterTls = ""): string {
	const output = ghOutput(res);
	if (!isTlsVerificationFailure(output)) return output;
	return [GH_TLS_HINT, afterTls, output].filter(Boolean).join("\n");
}

/** `gh` as an account that cannot see the repository, or may not open or merge a pull request in it. */
const NO_ACCESS = /could not resolve to a repository\b|organization SAML enforcement|must be a collaborator|does not have the correct permissions to execute/i;

function accessExitCode(res: PrCommandResult): number {
	return NO_ACCESS.test(ghOutput(res)) ? CLI_EXIT_CODE_GITHUB_NO_ACCESS : CLI_EXIT_CODE_COMMAND_FAILED;
}

/** The login these `gh` calls act as; undefined when GitHub does not say (an app token, no network). */
function actingLogin(cwd: string, deps: PrDeps): string | undefined {
	const res = deps.run("gh", GH_LOGIN_ARGS, cwd);
	return res.status === 0 ? parseGitHubLogin(res.stdout) : undefined;
}

/** Name the account that lacked access. dev3 never switches it for a write, so say how to. */
function accountHint(res: PrCommandResult, cwd: string, deps: PrDeps): string {
	if (!NO_ACCESS.test(ghOutput(res))) return "";
	return [
		`GitHub account used: ${actingLogin(cwd, deps) ?? "unknown"}. It has no access to this repository, or not enough for this.`,
		'`gh auth status` lists the signed-in accounts. Run this again as another one with GH_TOKEN="$(gh auth token --user <login>)" in front, or choose it in Project Settings → GitHub account.',
	].join("\n");
}

function currentBranch(cwd: string, deps: PrDeps): string {
	const res = deps.run("git", ["rev-parse", "--abbrev-ref", "HEAD"], cwd);
	if (res.status !== 0) {
		exitError("not a git repository (or git failed)", res.stderr.trim() || `cwd: ${cwd}`);
	}
	const branch = res.stdout.trim();
	if (!branch || branch === "HEAD") {
		exitError("HEAD is detached — check out a branch before opening a pull request");
	}
	return branch;
}

/** Whether this task runs in a project folder other tasks share, where moving HEAD moves it for all of them. */
function inSharedFolder(context: CliContext | null): boolean {
	if (!context?.taskId) return false;
	const project = readProjectDirect(context.projectId);
	const task = readTaskDirect(context.projectId, context.taskId);
	return !!project && !!task && taskProtocolMode(project, task) === "shared-folder";
}

/**
 * The base branch the task was created from. dev3 projects whose base is not the
 * repo's default branch would otherwise get a pull request against the wrong
 * base, because that is what `gh` assumes when `--base` is absent.
 */
function taskBaseBranch(context: CliContext | null): string | undefined {
	if (!context) return undefined;
	const task = readTaskDirect(context.projectId, context.taskId);
	const base = task?.baseBranch;
	return typeof base === "string" && base.trim() ? base.trim() : undefined;
}

/**
 * The PR body: the description plus the origin-task footer. The footer is
 * dropped on a host with no `dev3://` handler (the link would be dead in a
 * public pull request), when the user opted out, and outside a task worktree.
 */
function prBody(description: string | undefined, context: CliContext | null, deps: PrDeps): string {
	const body = description?.trim() ?? "";
	if (!context?.taskId) return body;
	if (!deepLinkSchemeRegistered(deps.platform) || !deps.originTaskLinkEnabled()) return body;
	return `${body}${buildTaskPrDeepLinkSection(context.taskId)}`;
}

/** `gh pr create` prints the URL on its own line, sometimes after other chatter. */
function prUrl(stdout: string): string | null {
	const match = stdout.match(/https:\/\/\S*\/pull\/\d+/);
	return match ? match[0] : null;
}
