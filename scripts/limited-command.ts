/**
 * Runs one publishing command under a time limit and repeats it when it hung or the network failed.
 *
 * A stuck upload prints nothing and never exits, so only a clock can tell. See
 * decisions/2026/12/26/canary-feed-before-its-release-page.md.
 */

import { spawn } from "node:child_process";
import { ciWarning, retryOnNetworkFailure } from "./network-retry";

/** For calls that move no big file, and the least any upload gets. */
export const LIMIT_FLOOR_MS = 60_000;
/** GitHub and S3 normally take 10-20 MB/s from a runner; below this a transfer counts as hung. */
const SLOWEST_BYTES_PER_SECOND = 1_000_000;
/** How much longer each attempt may take, so a slow but living transfer gets through in the end. */
const PATIENCE = [1, 2, 4, 4];

export function transferLimitMs(bytes: number): number {
	return Math.max(LIMIT_FLOOR_MS, Math.ceil((bytes / SLOWEST_BYTES_PER_SECOND) * 1000));
}

export interface Outcome {
	code: number;
	stdout: string;
	stderr: string;
	hung: boolean;
}

/** Without `limitMs` it waits forever, which only local commands may do. */
export function run(command: string, args: string[], options: { cwd?: string; limitMs?: number } = {}): Promise<Outcome> {
	return new Promise((done, fail) => {
		const child = spawn(command, args, { cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => (stdout += chunk));
		child.stderr.on("data", (chunk) => (stderr += chunk));
		let hung = false;
		const timer = options.limitMs
			? setTimeout(() => {
					hung = true;
					child.kill("SIGKILL");
					// A grandchild may still hold the pipes, and `close` would wait for it.
					child.stdout.destroy();
					child.stderr.destroy();
				}, options.limitMs)
			: undefined;
		child.on("error", (error) => {
			clearTimeout(timer);
			fail(error);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			const late = hung ? `no end after ${seconds(options.limitMs ?? 0)}, stopped` : "";
			done({ code: hung ? 1 : (code ?? 1), stdout: stdout.trim(), stderr: [stderr.trim(), late].filter(Boolean).join("\n"), hung });
		});
	});
}

export interface RepeatOptions {
	cwd?: string;
	/** For the first attempt; later ones get more. */
	limitMs?: number;
	/** Size of the file being moved: sets the limit and puts every attempt in the log. */
	bytes?: number;
	/** False for a call that must not run twice when its first answer was lost. */
	repeatHung?: boolean;
	sleep?: (ms: number) => Promise<void>;
	log?: (message: string) => void;
}

/** The outcome of the last attempt; never throws on a non-zero exit. */
export async function runRepeatedly(what: string, command: string, args: string[], options: RepeatOptions = {}): Promise<Outcome> {
	const { bytes, repeatHung = true, sleep = (ms) => Bun.sleep(ms), log = (message) => console.log(message) } = options;
	const limitMs = bytes === undefined ? options.limitMs : transferLimitMs(bytes);
	let last: Outcome = { code: 1, stdout: "", stderr: "", hung: false };
	let everHung = false;
	await retryOnNetworkFailure(
		what,
		async (n) => {
			const started = performance.now();
			last = await run(command, args, { cwd: options.cwd, limitMs: limitMs && limitMs * PATIENCE[n - 1] });
			everHung ||= last.hung;
			if (bytes !== undefined) {
				const ended = last.code === 0 ? "done" : last.hung ? "hung, stopped" : "failed";
				log(`${what}: attempt ${n}, ${(bytes / 1e6).toFixed(1)} MB, ${ended} after ${seconds(performance.now() - started)}`);
			}
			// A stopped `--clobber` upload leaves the asset deleted, half-made or finished a moment late, and
			// GitHub answers the next one 404 or 422. The one after that sees the settled state.
			const retryCause = everHung && repeatHung ? last.stderr.split("\n").at(-1) || `exit ${last.code}` : undefined;
			return { exitCode: last.code, output: last.hung ? "" : last.stderr, retryCause };
		},
		{ sleep, warn: (message) => log(ciWarning(message)), attempts: PATIENCE.length },
	);
	return last;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
