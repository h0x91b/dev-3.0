/**
 * How the packaged desktop app starts Bun with a higher HTTP request limit. Electrobun's launcher
 * runs `bun main.js` with the runtime's folder as cwd and has no setting for the environment.
 * decisions/2026/12/24/bun-http-request-limit-at-launch.md
 */
import { HTTP_LIMIT_RESTARTED_ENV, HTTP_REQUEST_LIMIT, HTTP_REQUEST_LIMIT_ENV } from "../shared/http-request-limit";

/** Linux and Windows: Bun loads `.env` from its cwd before it reads the limit. */
export function launchDotEnv(limit: number = HTTP_REQUEST_LIMIT): string {
	return `${HTTP_REQUEST_LIMIT_ENV}=${limit}\n`;
}

/**
 * macOS: codesign refuses a plain file in Contents/MacOS, so main.js replaces its process with itself
 * once, the limit in its environment. argv0 is kept: Electrobun finds its libraries through it.
 * A failed restart throws, and the app starts with Bun's own limit.
 */
export function restartPrelude(limit: number = HTTP_REQUEST_LIMIT): string {
	const key = JSON.stringify(HTTP_REQUEST_LIMIT_ENV);
	const restarted = JSON.stringify(HTTP_LIMIT_RESTARTED_ENV);
	const value = JSON.stringify(String(limit));
	return [
		`try {`,
		`  const pid = String(process.pid);`,
		`  if (process.env[${key}] !== ${value} && process.env[${restarted}] !== pid) {`,
		`    process.execve(process.execPath, [process.argv0, ...process.argv.slice(1)], { ...process.env, [${key}]: ${value}, [${restarted}]: pid });`,
		`  }`,
		`} catch (error) {`,
		`  console.error("[LAUNCHER] Could not raise the HTTP request limit:", error);`,
		`}`,
		``,
	].join("\n");
}

const BUN_PRAGMA = "// @bun\n";

/** The pragma marks the file as already transpiled and counts only on the first line. */
export function withRestartPrelude(mainJs: string): string {
	const prelude = restartPrelude();
	if (mainJs.includes(prelude)) return mainJs;
	if (!mainJs.startsWith(BUN_PRAGMA)) throw new Error(`Electrobun's main.js no longer starts with ${JSON.stringify(BUN_PRAGMA)}`);
	return BUN_PRAGMA + prelude + mainJs.slice(BUN_PRAGMA.length);
}
