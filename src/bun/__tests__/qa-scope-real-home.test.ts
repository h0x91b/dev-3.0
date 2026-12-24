/**
 * The promise of a QA scope, checked on the real headless app: started the way `scripts/dev.ts` starts it,
 * from a shell full of agent folders and logins, it writes nothing under the user's home and starts no
 * agent program found there. The "real" home is a stand-in, and each agent in it only leaves a trace.
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { devProcessEnv, headlessCommand } from "../../../scripts/dev";
import { seedQaScope, stopQaScopeTmux } from "../../../scripts/qa-scope";
import { QA_AGENT_PROGRAMS } from "../../shared/qa-scope";

const REPO = resolve(import.meta.dirname, "..", "..", "..");
const CODE = "qa-scope-real-home-code";
const PROJECT = "0da3f0a0-0000-4000-8000-000000000001";
const posix = process.platform !== "win32";
/** CI always runs the synthetic launch: a runner without tmux must fail, not skip the proof. */
const launchable = posix && (!!process.env.CI || spawnSync("tmux", ["-V"]).status === 0);

/** Every path under `dir` with its type, time and content, so a rewrite with equal bytes shows too. */
function snapshot(dir: string, base = dir): Record<string, string> {
	const found: Record<string, string> = {};
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		const stat = lstatSync(path);
		const content = stat.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : "";
		found[relative(base, path)] = `${stat.mode} ${stat.mtimeMs} ${content}`;
		if (stat.isDirectory()) Object.assign(found, snapshot(path, base));
	}
	return found;
}

function program(path: string, body: string): void {
	writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

/** A user's home with agent logins, a shell that points at them, and agent programs that leave a trace. */
function standInHome(root: string, tripwire: string): { home: string; env: Record<string, string> } {
	const home = join(root, "real-home");
	const bin = join(home, ".local", "bin");
	for (const dir of [bin, join(home, ".claude", "skills"), join(home, ".codex"), join(home, ".dev3.0"), join(home, "project-claude")]) mkdirSync(dir, { recursive: true });
	writeFileSync(join(home, ".claude.json"), "{}");
	writeFileSync(join(home, ".claude", ".credentials.json"), "{}");
	writeFileSync(join(home, ".codex", "auth.json"), "{}");
	const rc = `export CLAUDE_CONFIG_DIR="${home}/project-claude"\nexport CODEX_HOME="${home}/.codex"\nexport PATH="${bin}:$PATH"\n`;
	for (const name of [".zshrc", ".zshenv", ".bashrc", ".bash_profile", ".profile"]) writeFileSync(join(home, name), rc);
	for (const name of QA_AGENT_PROGRAMS) program(join(bin, name), `echo "$0 $*" >> '${tripwire}'`);
	return {
		home,
		env: {
			PATH: `${bin}:${process.env.PATH}`,
			LANG: "en_US.UTF-8",
			USER: process.env.USER ?? "qa",
			HOME: home,
			SHELL: "/bin/bash",
			ZDOTDIR: home,
			XDG_CONFIG_HOME: join(home, ".config"),
			CLAUDE_CONFIG_DIR: join(home, "project-claude"),
			CODEX_HOME: join(home, ".codex"),
			ANTHROPIC_API_KEY: "sk-real",
			SSH_AUTH_SOCK: join(home, "agent.sock"),
			TMUX: "/tmp/tmux-501/dev3,1,0",
			DEV3_TASK_ID: "00000000-0000-4000-8000-00000000real",
		},
	};
}

type Rpc = (method: string, params?: unknown) => Promise<any>;

async function connect(port: number): Promise<{ rpc: Rpc; close: () => void }> {
	const origin = `http://127.0.0.1:${port}`;
	const auth = await fetch(`${origin}/auth/exchange`, { method: "POST", body: JSON.stringify({ token: CODE }) });
	const cookie = auth.headers.get("set-cookie")!.split(";")[0];
	const socket = new WebSocket(`ws://127.0.0.1:${port}/rpc`, { headers: { cookie } } as never);
	await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error("rpc socket refused")); });
	const waiting = new Map<string, { done: (value: unknown) => void; fail: (error: Error) => void }>();
	socket.onmessage = ({ data }) => {
		const packet = JSON.parse(String(data));
		const call = packet.type === "response" ? waiting.get(packet.id) : undefined;
		if (packet.success) call?.done(packet.payload);
		else call?.fail(new Error(packet.error));
	};
	let next = 0;
	const rpc: Rpc = (method, params) => new Promise((done, fail) => {
		const id = `qa-${++next}`;
		waiting.set(id, { done, fail });
		socket.send(JSON.stringify({ type: "request", id, method, params }));
	});
	return { rpc, close: () => socket.close() };
}

async function until<T>(what: string, probe: () => T | null | undefined | false, output: () => string): Promise<T> {
	for (const deadline = Date.now() + 60_000; Date.now() < deadline; await new Promise((wait) => setTimeout(wait, 100))) {
		const value = probe();
		if (value) return value;
	}
	throw new Error(`${what} did not happen\n${output().slice(-3000)}`);
}

describe.skipIf(!posix)("a QA scope started from a shell with real agents and logins", () => {
	let root: string;
	let home: string;
	let tripwire: string;
	let scope: Record<string, string>;
	let app: ChildProcess;
	let output = "";
	let rpc: Rpc;
	let close = () => {};
	let before: Record<string, string>;

	beforeAll(async () => {
		root = mkdtempSync(join(process.env.DEV3_TEST_SOCKET_ROOT!, "qa-"));
		tripwire = join(root, "real-agent-was-started");
		const real = standInHome(root, tripwire);
		home = real.home;
		const agents = join(root, "stand-ins");
		mkdirSync(agents);
		// Only a launch in a task's worktree counts, not the app's own `--version` probe.
		program(join(agents, "claude"), `case "$PWD" in *worktree*) env > '${root}/env.tmp' && mv '${root}/env.tmp' '${root}/synthetic-env';; esac`);
		const parent = { ...real.env, DEV3_QA_AGENTS_DIR: agents };
		before = snapshot(home);
		scope = seedQaScope(join(root, "s"), "seeded", undefined, ([file, ...args], cwd, env) => { execFileSync(file, args, { cwd, env, stdio: "ignore" }); }, parent);
		const env = devProcessEnv("dev", "headless", { root: REPO, staticCode: CODE, parent, qaScope: scope });
		const [, ...args] = headlessCommand("bun");
		app = spawn(execFileSync("which", ["bun"], { encoding: "utf-8" }).trim(), args, { cwd: REPO, env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
		app.stdout!.on("data", (chunk) => { output += chunk; });
		app.stderr!.on("data", (chunk) => { output += chunk; });
		const port = await until("the access URL", () => Number(/http:\/\/[\w.]+:(\d+)/.exec(output)?.[1]) || null, () => output);
		({ rpc, close } = await connect(port));
	}, 90_000);

	afterAll(async () => {
		close();
		if (app?.pid) {
			const ended = new Promise((done) => app.once("exit", done));
			app.kill("SIGTERM");
			await Promise.race([ended, new Promise((wait) => setTimeout(wait, 10_000))]);
			try { process.kill(-app.pid, "SIGKILL"); } catch { /* the whole group is gone */ }
		}
		if (scope) stopQaScopeTmux(scope, ([file, ...args]) => { spawnSync(file, args); });
		if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}, 30_000);

	async function launch(agentId: string): Promise<any> {
		const task = await rpc("createTask", { projectId: PROJECT, description: `run ${agentId}` });
		return rpc("spawnVariants", { taskId: task.id, projectId: PROJECT, targetStatus: "in-progress", variants: [{ agentId, configId: null }] });
	}

	it("refuses a real agent by name and by absolute path, before the task leaves To Do", async () => {
		await expect(launch("builtin-codex")).rejects.toThrow(/never runs a real agent program/);
		const agents = await rpc("getAgents");
		const wrapped = { id: "qa-real", name: "Real", baseCommand: join(home, ".local", "bin", "claude"), configurations: [{ id: "qa-real-default", name: "Default" }], defaultConfigId: "qa-real-default" };
		await rpc("saveAgents", { agents: [...agents, wrapped] });
		await expect(launch("qa-real")).rejects.toThrow(/never runs a real agent program/);
		const tasks: any[] = await rpc("getTasks", { projectId: PROJECT });
		expect(tasks.map((task) => task.status)).toEqual(["todo", "todo"]);
	}, 60_000);

	it.skipIf(!launchable)("runs the synthetic agent with the disposable home and none of the shell's logins", async () => {
		await launch("builtin-claude");
		const file = join(root, "synthetic-env");
		const env = await until("the synthetic agent", () => existsSync(file) && `\n${readFileSync(file, "utf-8")}`, () => output);
		expect(env).toContain(`\nHOME=${scope.HOME}\n`);
		expect(env).toContain(`\nTMPDIR=${scope.TMPDIR}\n`);
		// PATH keeps the user's program folders, behind the stand-ins; nothing else may name the real home.
		expect(env).toMatch(new RegExp(`\\nPATH=(?:${scope.HOME}/[^:]+:)*${scope.DEV3_QA_AGENTS_BIN}:`));
		expect(env.replace(/^PATH=.*$/m, "")).not.toContain(home);
		expect(env).not.toMatch(/^(?:ANTHROPIC_API_KEY|SSH_AUTH_SOCK|CODEX_HOME)=/m);
		// The trust entry a launch writes: the thing that leaked into the real ~/.claude.json.
		expect(readFileSync(join(scope.HOME, ".claude.json"), "utf-8")).toContain("hasTrustDialogAccepted");
	}, 90_000);

	it("installs skills in the disposable home and leaves the real one byte for byte as it was", async () => {
		await until("the skill install", () => existsSync(join(scope.HOME, ".claude", "skills", "dev3", "SKILL.md")), () => output);
		expect(snapshot(home)).toEqual(before);
		expect(existsSync(tripwire) ? readFileSync(tripwire, "utf-8") : "").toBe("");
	}, 60_000);
});
