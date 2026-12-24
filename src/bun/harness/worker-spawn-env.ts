/**
 * Under Bun 1.3.14, `new Worker(path, { env })` sets only the worker's JS `process.env`. The
 * synchronous `node:child_process` calls and `Bun.spawn`/`Bun.spawnSync`, given no `env`, hand
 * the child the app process's OS environment instead: no account variables, no
 * `PI_CODING_AGENT_DIR`, no privacy flags. pi spawns that way for `!command` config values (an
 * API key from a keychain helper). The async `child_process` calls already pass the worker's env.
 *
 * This is the in-worker twin of `src/bun/spawn.ts`: every such call without an `env` gets the
 * worker's `process.env`. Patched in place, so pi's named ESM imports see it too.
 */

type Options = { env?: NodeJS.ProcessEnv | Record<string, string | undefined> } | undefined;
type AnyFn = (...args: unknown[]) => unknown;

function withEnv(options: unknown, env: NodeJS.ProcessEnv): unknown {
	if (options === undefined || options === null) return { env };
	if (typeof options !== "object" || Array.isArray(options)) return options;
	return (options as Options)?.env ? options : { ...(options as object), env };
}

export interface SpawnTargets {
	childProcess: Record<string, unknown>;
	bun: { spawn: unknown; spawnSync: unknown } | undefined;
}

/**
 * A synchronous command holds the thread of every chat on the account, and cannot be ended from outside: it gets
 * `limitMs` at most, short of the host's silence limit, and then fails with `ETIMEDOUT` like any timed-out command.
 */
function withLimit(options: unknown, limitMs: number | undefined): unknown {
	if (!limitMs || typeof options !== "object" || options === null) return options;
	const { timeout } = options as { timeout?: number };
	return timeout && timeout > 0 && timeout <= limitMs ? options : { ...options, timeout: limitMs, killSignal: "SIGKILL" };
}

export function inheritWorkerEnvInSpawns(targets: SpawnTargets, env: NodeJS.ProcessEnv = process.env, syncLimitMs: () => number | undefined = () => undefined): void {
	const cp = targets.childProcess;
	const execSync = cp.execSync as AnyFn;
	const sync = (options: unknown) => withLimit(withEnv(options, env), syncLimitMs());
	// execSync(command, options?)
	cp.execSync = function (command: unknown, options?: unknown) {
		return execSync.call(this, command, sync(options));
	};
	// execFileSync / spawnSync (file, args?, options?)
	for (const name of ["execFileSync", "spawnSync"] as const) {
		const original = cp[name] as AnyFn;
		cp[name] = function (file: unknown, args?: unknown, options?: unknown) {
			// Node takes `args` as null/undefined with options after it; only an object in that slot is the options.
			if (Array.isArray(args) || args == null) return original.call(this, file, args, sync(options));
			return original.call(this, file, sync(args));
		};
	}
	const bun = targets.bun;
	if (!bun) return;
	// Bun.spawn / Bun.spawnSync (cmd[], options?) or ({ cmd, ...options })
	for (const name of ["spawn", "spawnSync"] as const) {
		const original = bun[name] as AnyFn;
		bun[name] = function (this: unknown, cmd: unknown, options?: unknown) {
			const filled = name === "spawnSync" ? sync : (own: unknown) => withEnv(own, env);
			if (Array.isArray(cmd)) return original.call(this, cmd, filled(options));
			return original.call(this, filled(cmd));
		};
	}
}
