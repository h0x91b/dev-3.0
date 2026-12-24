import { HTTP_LIMIT_RESTARTED_ENV, HTTP_REQUEST_LIMIT, HTTP_REQUEST_LIMIT_ENV } from "../shared/http-request-limit";

export interface RestartTarget {
	platform: NodeJS.Platform;
	pid: number;
	env: Record<string, string | undefined>;
	execPath: string;
	/** Absent outside Bun 1.4+ and on Windows. */
	execve: ((file: string, args: string[], env: Record<string, string | undefined>) => void) | undefined;
}

function thisProcess(): RestartTarget {
	return {
		platform: process.platform,
		pid: process.pid,
		env: process.env,
		execPath: process.execPath,
		execve: process.versions.bun ? process.execve?.bind(process) : undefined,
	};
}

/**
 * Replace this process with itself, the limit in its environment. The pid stays, so systemd, Docker
 * and the update supervisor keep tracking the same server. Returns only when there is nothing to do
 * or it cannot be done: the server then runs with the limit it has, and logs it.
 */
export function restartWithHttpRequestLimit(args: string[], target: RestartTarget = thisProcess()): void {
	const wanted = String(HTTP_REQUEST_LIMIT);
	if (target.env[HTTP_REQUEST_LIMIT_ENV] === wanted || target.platform === "win32" || !target.execve) return;
	const pid = String(target.pid);
	if (target.env[HTTP_LIMIT_RESTARTED_ENV] === pid) return;
	try {
		target.execve(target.execPath, [target.execPath, ...args], { ...target.env, [HTTP_REQUEST_LIMIT_ENV]: wanted, [HTTP_LIMIT_RESTARTED_ENV]: pid });
	} catch (error) {
		process.stderr.write(`Could not raise the HTTP request limit: ${String(error)}\n`);
	}
}
