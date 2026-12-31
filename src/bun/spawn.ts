/**
 * Wrappers around Bun.spawn / Bun.spawnSync that always inject process.env.
 *
 * macOS .app bundles inherit a minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin).
 * We resolve the user's full PATH at startup (shell-env.ts → index.ts) and
 * patch process.env.PATH, but Bun.spawn without an explicit `env` option
 * may not pick up the change.
 *
 * These wrappers ensure every child process sees the full user PATH
 * (homebrew, nvm, etc.) by always merging process.env into the env option.
 *
 * They also default the child `cwd` to DEV3_HOME when the caller passes none.
 * The main process keeps its OWN cwd inside the .app bundle: electrobun resolves
 * native resources and the `views://` protocol relative to process.cwd(), so
 * chdir-ing the process away from the bundle blanks the desktop window with
 * "Resource not found". But a brew upgrade / in-app update can delete the bundle
 * dir from under a running instance, after which any child that inherits our
 * bundle cwd dies with ENOENT (posix_spawn resolves the child cwd from ours).
 * Pinning cwd-less children to DEV3_HOME — which lives as long as our data does —
 * sidesteps that without ever moving the process.
 * See decisions/2026/07/06/no-chdir-pin-child-cwd.md.
 *
 * An `env` value of ENV_UNSET takes the variable away from the child, the inherited one included. Bun has no such value
 * and refuses to start a process with it.
 *
 * In a QA scope an agent program is swapped for its synthetic or refusing stand-in (shared/qa-scope.ts).
 *
 * RULE: Never use Bun.spawn / Bun.spawnSync directly — always use these.
 */

import { ENV_UNSET } from "../shared/agent-accounts";
import { isQaScope, qaAgentsFirst, qaScopedCommand } from "../shared/qa-scope";
import { registerCurrentPreparationSpawn } from "./preparation-runtime";
import { GitMissingError, gitCommand, gitInstalled, isApplePlaceholder } from "./git-binary";
import { DEV3_HOME } from "./paths";
import { programCrumb, traceBlocking } from "./stall-breadcrumbs";
import { forgetStartedProcess, noteStartedProcess } from "./started-processes";

function childEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
	const env = { ...process.env, ...overrides };
	for (const [key, value] of Object.entries(overrides)) if (value === ENV_UNSET) delete env[key];
	if (isQaScope()) env.PATH = qaAgentsFirst(env.PATH);
	return env;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function withDefaults(opts?: any) {
	return {
		...opts,
		cwd: opts?.cwd ?? DEV3_HOME,
		env: childEnv(opts?.env ?? undefined),
	};
}

/** Starting an Apple placeholder would open an install window, so nothing is started at all. */
function refuseMissingTool(cmd: string[]): void {
	if (cmd[0] === "git" && !gitInstalled()) throw new GitMissingError();
	if (isApplePlaceholder(cmd[0])) throw new Error(`${cmd[0]} needs Apple's developer tools`);
}

/** What a start needs, worked out here and carried out by `spawn-thread.ts`. */
export function spawnOrder(cmd: string[], opts?: { cwd?: string; env?: Record<string, string | undefined> }): { cmd: string[]; cwd: string; env: Record<string, string | undefined> } {
	refuseMissingTool(cmd);
	const { cwd, env } = withDefaults(opts);
	return { cmd: qaScopedCommand(gitCommand(cmd)), cwd, env };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function spawn(cmd: string[], opts?: any) {
	refuseMissingTool(cmd);
	const proc = traceBlocking(`start ${programCrumb(cmd)}`, () => Bun.spawn(qaScopedCommand(gitCommand(cmd)), withDefaults(opts)));
	const taskId = opts?.env?.DEV3_TASK_ID;
	noteStartedProcess(proc.pid, taskId === process.env.DEV3_TASK_ID ? null : taskId);
	void proc.exited?.finally(() => forgetStartedProcess(proc.pid)).catch(() => {});
	const registration = registerCurrentPreparationSpawn(proc.pid, cmd, proc.exited);
	if (registration?.cancelled) {
		try {
			proc.kill(9);
		} catch {
			// The cancellation barrier still waits for proc.exited before cleanup.
		}
	}
	return proc;
}

// A synchronous spawn blocks the event loop for its full duration — under
// system load a normally-instant fork can take hundreds of ms. Anything above
// this threshold is logged so loop stalls can be attributed from the field
// instead of guessed at. (Lazy logger import: logger has no dependency on this
// module today, but a static import would make any future logger→spawn use a
// cycle, and spawnSync must never fail because logging did.)
const SLOW_SPAWN_SYNC_MS = 250;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function spawnSync(cmd: string[], opts?: any) {
	refuseMissingTool(cmd);
	const startedAt = Date.now();
	const result = traceBlocking(`sync ${programCrumb(cmd)}`, () => Bun.spawnSync(qaScopedCommand(gitCommand(cmd)), withDefaults(opts)));
	const elapsedMs = Date.now() - startedAt;
	if (elapsedMs >= SLOW_SPAWN_SYNC_MS) {
		import("./logger")
			.then(({ createLogger }) => {
				createLogger("spawn").warn("Slow spawnSync blocked the event loop", { cmd: cmd.slice(0, 4).join(" "), elapsedMs });
			})
			.catch(() => {});
	}
	return result;
}
