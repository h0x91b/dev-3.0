/**
 * How many HTTP requests one Bun process may have open at once, workers included. Bun's own limit is 256, read from
 * the environment before our code runs: decisions/2026/12/24/bun-http-request-limit-at-launch.md.
 */
export const HTTP_REQUEST_LIMIT_ENV = "BUN_CONFIG_MAX_HTTP_REQUESTS";
export const HTTP_REQUEST_LIMIT = 2048;
/** Pid of the process that already restarted itself for the limit. A restart keeps the pid, so it never happens twice. */
export const HTTP_LIMIT_RESTARTED_ENV = "DEV3_HTTP_LIMIT_RESTARTED";
export const BUN_DEFAULT_HTTP_REQUEST_LIMIT = 256;

/**
 * The limit this process was started with. Removes both variables from `env`, so that agents and
 * their own Bun programs do not inherit it: call once, before anything is spawned.
 */
export function takeHttpRequestLimit(env: Record<string, string | undefined>): number {
	const raw = env[HTTP_REQUEST_LIMIT_ENV];
	delete env[HTTP_REQUEST_LIMIT_ENV];
	delete env[HTTP_LIMIT_RESTARTED_ENV];
	const value = raw && /^\d+$/.test(raw) ? Number(raw) : 0;
	return value >= 1 && value <= 65_535 ? value : BUN_DEFAULT_HTTP_REQUEST_LIMIT;
}
