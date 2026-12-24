import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { installAgentKillGuard, KILL_GUARD_REFUSED_EXIT } from "../agent-kill-guard";

const TASK = "11111111-aaaa-4aaa-8aaa-111111111111";
const OTHER = "22222222-bbbb-4bbb-8bbb-222222222222";

// The guard finds stubs as the "real" pkill and killall, so no test here can signal anything by pattern.
describe.skipIf(process.platform === "win32")("agent kill guard", { timeout: 30_000 }, () => {
	let root: string;
	let guard: string;
	let worktree: string;
	let calls: string;
	const children: ChildProcess[] = [];
	const token = () => `dev3guard${Math.random().toString(36).slice(2, 12)}`;

	beforeAll(() => {
		root = realpathSync(mkdtempSync(join(tmpdir(), "kill-guard-")));
		guard = join(root, "guard");
		worktree = join(root, "worktree");
		calls = join(root, "calls");
		installAgentKillGuard(guard);
		mkdirSync(join(root, "real"));
		mkdirSync(worktree);
		for (const tool of ["pkill", "killall"]) {
			const path = join(root, "real", tool);
			// killall -s is macOS's own dry run, so the stub hands it to the real one: it only prints.
			writeFileSync(path, `#!/bin/sh\n${tool === "killall" ? `[ "$1" = -s ] && [ "$(uname -s)" = Darwin ] && exec /usr/bin/killall "$@"\n` : ""}echo "$*" >> "${calls}"\n`);
			chmodSync(path, 0o755);
		}
	});
	afterEach(() => {
		for (const child of children.splice(0)) child.kill("SIGKILL");
		rmSync(calls, { force: true });
	});
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	async function victim(name: string, taskId: string | undefined, cwd = root): Promise<number> {
		const env: NodeJS.ProcessEnv = { ...process.env, DEV3_TASK_ID: taskId };
		if (!taskId) delete env.DEV3_TASK_ID;
		const child = spawn(process.execPath, ["-e", "console.log('up');setInterval(()=>{},1000)", name], { env, cwd, stdio: ["ignore", "pipe", "ignore"] });
		children.push(child);
		await new Promise((resolve) => child.stdout!.once("data", resolve));
		return child.pid!;
	}
	function run(tool: string, args: string[], env: Record<string, string> = { DEV3_TASK_ID: TASK }) {
		const result = spawnSync(join(guard, tool), args, {
			encoding: "utf8",
			env: { HOME: root, PATH: `${guard}:${join(root, "real")}:/usr/bin:/bin:/usr/sbin`, DEV3_WORKTREE_PATH: worktree, ...env },
		});
		return { code: result.status, err: result.stderr, passed: existsSync(calls) ? readFileSync(calls, "utf8").trim() : null };
	}

	it("lets an agent stop its own processes, with the arguments untouched", async () => {
		const name = token();
		await victim(name, TASK);
		expect(run("pkill", ["-9", "-f", name])).toMatchObject({ code: 0, passed: `-9 -f ${name}` });
	});

	it("refuses when another task's process matches too, names it, and signals nothing", async () => {
		const name = token();
		const own = await victim(name, TASK);
		const foreign = await victim(name, OTHER);
		const result = run("pkill", ["-f", name]);
		expect(result).toMatchObject({ code: KILL_GUARD_REFUSED_EXIT, passed: null });
		expect(result.err).toContain("1 process(es) outside this task");
		expect(result.err).toContain(String(foreign));
		expect(result.err).toContain(String(own));
		expect(result.err).toContain("kill <pid>");
	});

	it("refuses a process nobody started for a task", async () => {
		const name = token();
		await victim(name, undefined);
		expect(run("pkill", ["-f", name])).toMatchObject({ code: KILL_GUARD_REFUSED_EXIT, passed: null });
	});

	it("takes an unmarked process working in the worktree for the task's own", async () => {
		const name = token();
		await victim(name, undefined, worktree);
		expect(run("pkill", ["-f", name])).toMatchObject({ code: 0, passed: `-f ${name}` });
	});

	it("still protects another task's process that works in this worktree", async () => {
		const name = token();
		await victim(name, OTHER, worktree);
		expect(run("pkill", ["-f", name])).toMatchObject({ code: KILL_GUARD_REFUSED_EXIT, passed: null });
	});

	// The incident: `pkill -f "sleep 900" -P 1` made "1" a pattern on macOS.
	it.skipIf(process.platform !== "darwin")("reads options after the pattern the way macOS pkill does: as more patterns", async () => {
		const mine = token();
		const theirs = token();
		await victim(mine, TASK);
		await victim(theirs, OTHER);
		const result = run("pkill", ["-f", mine, "-P", theirs]);
		expect(result).toMatchObject({ code: KILL_GUARD_REFUSED_EXIT, passed: null });
		expect(result.err).toContain("later words are patterns too");
	});

	it("hands over a pattern that matches nothing, so pkill gives its own answer", () => {
		const name = token();
		expect(run("pkill", ["-f", name])).toMatchObject({ code: 0, passed: `-f ${name}` });
	});

	it("refuses arguments it cannot preview instead of guessing", () => {
		expect(run("pkill", ["--no-such-option", token()])).toMatchObject({ code: KILL_GUARD_REFUSED_EXIT, passed: null });
	});

	it("refuses a killall that reaches outside the task", async () => {
		await victim(token(), OTHER);
		const name = spawnSync("ps", ["-o", "comm=", "-p", String(children[0].pid)], { encoding: "utf8" }).stdout.trim().split("/").pop()!;
		expect(run("killall", ["-9", name])).toMatchObject({ code: KILL_GUARD_REFUSED_EXIT, passed: null });
	});

	describe("when the guard itself breaks", () => {
		/** Puts a broken helper before the system one, for the guard only. */
		function broken(tool: string, body = "exit 134"): Record<string, string> {
			const dir = mkdtempSync(join(root, "broken-"));
			writeFileSync(join(dir, tool), `#!/bin/sh\n${body}\n`);
			chmodSync(join(dir, tool), 0o755);
			return { DEV3_TASK_ID: TASK, PATH: `${guard}:${dir}:${join(root, "real")}:/usr/bin:/bin:/usr/sbin` };
		}

		it.each([
			["pgrep", "exit 3", "targets could not be checked"],
			["awk", "exit 134", "could not be checked (awk"],
			["awk", `case "$*" in *task=*) exit 134 ;; esac; exec /usr/bin/awk "$@"`, "could not be worked out"],
			["ps", "exit 1", "process table could not be read"],
		])("never signals after a failed check, and says which one: %s (%s)", async (tool, body, reason) => {
			const name = token();
			const own = await victim(name, TASK);
			await victim(name, OTHER);
			const result = run("pkill", ["-f", name], broken(tool, body));
			expect(result).toMatchObject({ code: KILL_GUARD_REFUSED_EXIT, passed: null });
			expect(result.err).toContain(reason);
			expect(result.err).toContain("by pid: kill <pid>");
			// The way out it names is the shell's own kill, which nothing here wraps.
			expect(spawnSync("/bin/sh", ["-c", `kill ${own}`], { env: broken(tool, body) }).status).toBe(0);
		});

		it.skipIf(process.platform !== "darwin")("refuses a killall whose dry run it cannot read", () => {
			const result = run("killall", [token()], { ...broken("killall", 'echo "a new format"'), DEV3_TASK_ID: TASK });
			expect(result.code).toBe(KILL_GUARD_REFUSED_EXIT);
			expect(result.err).toContain("printed something unknown");
		});

		it.skipIf(process.platform !== "darwin")("says owners could not be read instead of blaming other agents", async () => {
			const name = token();
			await victim(name, TASK);
			const result = run("pkill", ["-f", name], broken("ps", 'case "$1" in -axEww) exit 1 ;; esac; exec /bin/ps "$@"'));
			expect(result).toMatchObject({ code: KILL_GUARD_REFUSED_EXIT, passed: null });
			expect(result.err).toContain("some of these may be yours");
		});

		it("works with a PATH that lacks the system directories", async () => {
			const name = token();
			await victim(name, TASK);
			const env = { DEV3_TASK_ID: TASK, PATH: `${guard}:${join(root, "real")}` };
			const result = spawnSync("/bin/sh", ["-c", `pkill -f ${name}`], { encoding: "utf8", env: { HOME: root, DEV3_WORKTREE_PATH: worktree, ...env } });
			expect(result.stderr).toBe("");
			expect(readFileSync(calls, "utf8").trim()).toBe(`-f ${name}`);
		});

		it.each(["deleted", "not executable"])("leaves the next pkill on PATH when its own file is %s", (state) => {
			const dir = mkdtempSync(join(root, "gone-"));
			installAgentKillGuard(dir);
			if (state === "deleted") rmSync(join(dir, "pkill"));
			else chmodSync(join(dir, "pkill"), 0o644);
			const env = { HOME: root, DEV3_TASK_ID: TASK, PATH: `${dir}:${join(root, "real")}:/usr/bin:/bin` };
			for (const shell of ["/bin/sh", "/bin/bash", ...(process.platform === "darwin" ? ["/bin/zsh"] : [])]) {
				rmSync(calls, { force: true });
				spawnSync(shell, ["-c", "pkill -f nothing"], { env });
				expect(readFileSync(calls, "utf8").trim(), shell).toBe("-f nothing");
			}
		});
	});

	it("is the plain tool outside a dev3 task", async () => {
		const name = token();
		await victim(name, OTHER);
		expect(run("pkill", ["-f", name], {})).toMatchObject({ code: 0, passed: `-f ${name}` });
	});

	it("replaces an outdated copy and keeps it executable", () => {
		writeFileSync(join(guard, "pkill"), "old");
		installAgentKillGuard(guard);
		expect(run("pkill", ["-f", token()]).code).toBe(0);
	});
});
