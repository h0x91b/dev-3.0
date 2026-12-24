import { describe, expect, it } from "vitest";
import { inheritWorkerEnvInSpawns } from "../worker-spawn-env";

const ENV = { ACCOUNT: "yes" } as NodeJS.ProcessEnv;

function fakes() {
	const calls: Record<string, unknown[][]> = {};
	const record =
		(name: string) =>
		(...args: unknown[]) => {
			(calls[name] ??= []).push(args);
			return name;
		};
	const childProcess: Record<string, unknown> = {
		execSync: record("execSync"),
		execFileSync: record("execFileSync"),
		spawnSync: record("spawnSync"),
		spawn: record("spawn"),
	};
	const bun = { spawn: record("Bun.spawn") as unknown, spawnSync: record("Bun.spawnSync") as unknown };
	inheritWorkerEnvInSpawns({ childProcess, bun }, ENV);
	const call = (target: Record<string, unknown>, name: string, ...args: unknown[]) =>
		(target[name] as (...a: unknown[]) => unknown)(...args);
	return { calls, childProcess, bun, call };
}

describe("inheritWorkerEnvInSpawns", () => {
	it("adds the worker env to every sync child_process form that has none", () => {
		const { calls, childProcess: cp, call } = fakes();
		call(cp, "execSync", "ls");
		call(cp, "execSync", "ls", { cwd: "/x" });
		call(cp, "execFileSync", "ls", ["-l"]);
		call(cp, "execFileSync", "ls", { cwd: "/x" });
		call(cp, "spawnSync", "ls");
		call(cp, "spawnSync", "ls", ["-l"], { encoding: "utf8" });
		expect(calls.execSync).toEqual([
			["ls", { env: ENV }],
			["ls", { cwd: "/x", env: ENV }],
		]);
		expect(calls.execFileSync).toEqual([
			["ls", ["-l"], { env: ENV }],
			["ls", { cwd: "/x", env: ENV }],
		]);
		expect(calls.spawnSync).toEqual([
			["ls", undefined, { env: ENV }],
			["ls", ["-l"], { encoding: "utf8", env: ENV }],
		]);
	});

	it("keeps the options after an undefined or null args, as Node does", () => {
		const { calls, childProcess: cp, call } = fakes();
		call(cp, "spawnSync", "sh", undefined, { input: "data" });
		call(cp, "execFileSync", "pwd", null, { cwd: "/usr", timeout: 5 });
		expect(calls.spawnSync).toEqual([["sh", undefined, { input: "data", env: ENV }]]);
		expect(calls.execFileSync).toEqual([["pwd", null, { cwd: "/usr", timeout: 5, env: ENV }]]);
	});

	it("keeps an explicit env, and fills an explicit undefined one", () => {
		const { calls, childProcess: cp, call } = fakes();
		const own = { ONLY: "mine" };
		call(cp, "execSync", "ls", { env: own });
		call(cp, "execSync", "ls", { env: undefined });
		expect(calls.execSync).toEqual([
			["ls", { env: own }],
			["ls", { env: ENV }],
		]);
	});

	it("covers both Bun.spawn shapes, and leaves async child_process.spawn alone (it already inherits)", () => {
		const { calls, childProcess: cp, bun, call } = fakes();
		call(bun, "spawn", ["ls"]);
		call(bun, "spawnSync", ["ls"], { cwd: "/x" });
		call(bun, "spawn", { cmd: ["ls"] });
		call(cp, "spawn", "ls", ["-l"]);
		expect(calls["Bun.spawn"]).toEqual([[["ls"], { env: ENV }], [{ cmd: ["ls"], env: ENV }]]);
		expect(calls["Bun.spawnSync"]).toEqual([[["ls"], { cwd: "/x", env: ENV }]]);
		expect(calls.spawn).toEqual([["ls", ["-l"]]]);
	});

	it("ends a synchronous command at the limit, keeps a shorter one of its own, and leaves the others alone", () => {
		const seen: unknown[] = [];
		const record = (...args: unknown[]) => { seen.push(args[args.length - 1]); };
		const childProcess: Record<string, unknown> = { execSync: record, execFileSync: record, spawnSync: record };
		const bun = { spawn: record as unknown, spawnSync: record as unknown };
		inheritWorkerEnvInSpawns({ childProcess, bun }, ENV, () => 50_000);
		const capped = { env: ENV, timeout: 50_000, killSignal: "SIGKILL" };
		(childProcess.execSync as typeof record)("ls");
		(childProcess.spawnSync as typeof record)("ls", [], { timeout: 90_000 });
		(childProcess.execFileSync as typeof record)("ls", { timeout: 1_000 });
		(bun.spawnSync as typeof record)(["ls"]);
		(bun.spawn as typeof record)(["ls"]);
		expect(seen).toEqual([capped, capped, { env: ENV, timeout: 1_000 }, capped, { env: ENV }]);
	});
});
