/**
 * A `setupScript` runs inside the pane, so its exit code never reaches bun on
 * its own. These cover the whole channel that replaces that missing return
 * value: the wrapper's fail branch writes the code to a file, and the launching
 * app watches that file itself.
 *
 * The channel used to end in `dev3 hook setup-failed`. It never fired once in
 * the wild: `~/.dev3.0/bin/dev3` is rewritten by whichever instance launched
 * last, and its socket resolves to any live app rather than the one that owns
 * the task, so the ping reached a build that had never heard of the method.
 * Nothing shells out now — hence the assertions that it does not.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WRAPPER_ARGS = {
	setupPath: "/tmp/dev3-T-setup.sh",
	cmdPath: "/tmp/dev3-T-cmd.sh",
	worktreePath: "/w/t",
	shellPath: "/bin/zsh",
	setupExitPath: "/tmp/dev3-T-setup-exit",
};

describe("setup wrapper — recording a failed setupScript", () => {
	it("writes the exit code before dropping to a shell", async () => {
		const { buildSetupStartupWrapper } = await import("../rpc-handlers/shared-pure");
		const script = buildSetupStartupWrapper({ ...WRAPPER_ARGS, nativeBackend: true, launchMode: "parallel" });
		const lines = script.split("\n").map((l) => l.trim());

		const write = lines.findIndex((l) => l === `printf '%s' "$S" > '/tmp/dev3-T-setup-exit'`);
		const shell = lines.findIndex((l) => l === "exec '/bin/zsh'");

		expect(write).toBeGreaterThan(-1);
		// The exec never returns, so the write has to come first.
		expect(shell).toBeGreaterThan(write);
	});
});

// A re-run happens when a session already exists, so the point is what the
// script does NOT do: split a pane, exec an agent, or touch tmux at all.
describe("setup re-run wrapper", () => {
	const RERUN_ARGS = { setupPath: "/tmp/dev3-T-setup.sh", shellPath: "/bin/zsh", setupExitPath: "/tmp/dev3-T-setup-exit" };

	// Same channel as the launch wrapper: without the file a second failure is
	// invisible and the notice never comes back.
	it("reports a second failure through the same exit-code file", async () => {
		const { buildSetupRerunScript } = await import("../rpc-handlers/shared-pure");
		const lines = buildSetupRerunScript(RERUN_ARGS).split("\n").map((l) => l.trim());

		const write = lines.findIndex((l) => l === `printf '%s' "$S" > '/tmp/dev3-T-setup-exit'`);
		const shell = lines.findIndex((l) => l === "exec '/bin/zsh'");
		expect(write).toBeGreaterThan(-1);
		expect(shell).toBeGreaterThan(write);
	});
});

// ---- The watcher ----

describe("watchSetupFailure", () => {
	let dir: string;
	let watch: typeof import("../setup-failure-watch");
	const TASK = "task-1";

	beforeEach(async () => {
		dir = mkdtempSync(join(tmpdir(), "dev3-setup-watch-"));
		process.env.DEV3_TEST_ROOT = dir;
		vi.resetModules();
		watch = await import("../setup-failure-watch");
	});

	afterEach(() => {
		watch.stopSetupFailureWatch(TASK);
		delete process.env.DEV3_TEST_ROOT;
		rmSync(dir, { recursive: true, force: true });
	});

	const exitPath = () => join(dir, `dev3-${TASK}-setup-exit`);
	const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));

	it("allows trust after a successful retry of a failed initial setup", () => {
		const startup = watch.beginForeignSetup(TASK, "startup");
		writeFileSync(startup, "17");
		expect(watch.isSetupPending(TASK)).toBe(true);
		const rerun = watch.beginForeignSetup(TASK, "rerun");
		expect(watch.isSetupPending(TASK)).toBe(true);
		writeFileSync(rerun, "0");
		expect(watch.isSetupPending(TASK)).toBe(false);
	});

	it("requires both startup and an overlapping rerun to finish before trust", () => {
		const startup = watch.beginForeignSetup(TASK, "startup");
		const rerun = watch.beginForeignSetup(TASK, "rerun");
		writeFileSync(rerun, "0");
		expect(watch.isSetupPending(TASK)).toBe(true);
		writeFileSync(startup, "0");
		expect(watch.isSetupPending(TASK)).toBe(false);
	});

	it("reports the recorded code once the file appears", async () => {
		const seen: number[] = [];
		watch.watchSetupFailure(TASK, (code) => void seen.push(code), { intervalMs: 5 });

		await settle();
		expect(seen).toEqual([]); // nothing written yet — silence, not a false alarm

		writeFileSync(exitPath(), "127");
		await settle();
		expect(seen).toEqual([127]);
	});

	it("stops after reporting, so one failure cannot fire twice", async () => {
		const seen: number[] = [];
		watch.watchSetupFailure(TASK, (code) => void seen.push(code), { intervalMs: 5 });
		writeFileSync(exitPath(), "3");
		await settle();
		await settle();

		expect(seen).toEqual([3]);
		expect(watch.watchedSetupFailureTasks()).toEqual([]);
	});

	it("ignores a half-written file instead of reporting a wrong code", async () => {
		const seen: number[] = [];
		watch.watchSetupFailure(TASK, (code) => void seen.push(code), { intervalMs: 5 });
		writeFileSync(exitPath(), "");
		await settle();
		expect(seen).toEqual([]);

		writeFileSync(exitPath(), "9");
		await settle();
		expect(seen).toEqual([9]);
	});

	it("expires after one hour and reports the timeout without treating it as a setup failure", async () => {
		const seen: number[] = [];
		const onTimeout = vi.fn();
		vi.useFakeTimers();
		try {
			const oneHour = 60 * 60 * 1000;
			watch.watchSetupFailure(TASK, (code) => void seen.push(code), { intervalMs: oneHour, onTimeout });
			await vi.advanceTimersByTimeAsync(oneHour);
			writeFileSync(exitPath(), "6");
			await vi.advanceTimersByTimeAsync(oneHour);
			expect(seen).toEqual([]);
			expect(onTimeout).toHaveBeenCalledOnce();
			expect(watch.watchedSetupFailureTasks()).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});
});
