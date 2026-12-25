import { spawnSync } from "node:child_process";

export const GH_TOKEN_ENV_VARS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;

export function hasGitHubTokenInEnv(): boolean {
	return GH_TOKEN_ENV_VARS.some((name) => process.env[name]?.trim());
}

/** Asks GitHub whose token `gh` uses here. */
export const GH_LOGIN_ARGS = ["api", "user", "--jq", ".login"];

/** A plain login, or undefined for anything else `gh` may print. */
export function parseGitHubLogin(stdout: string): string | undefined {
	const login = stdout.trim();
	return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(login) ? login : undefined;
}

/**
 * The app runs outside this command's environment, so it never sees a `GH_TOKEN` set here.
 * Tell it the login behind the token, never the token. Without one the app's own order applies.
 */
export function callerGitHubLoginParams(): { githubLogin?: string } {
	if (!hasGitHubTokenInEnv()) return {};
	const res = spawnSync("gh", GH_LOGIN_ARGS, { encoding: "utf-8", timeout: 10_000 });
	const login = res.status === 0 ? parseGitHubLogin(res.stdout ?? "") : undefined;
	return login ? { githubLogin: login } : {};
}
