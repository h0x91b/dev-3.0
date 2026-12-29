/**
 * dev3 Agent in the build without the desktop app, as a user of that build gets it: unpack the CLI tarball, start its
 * own `dev3 remote` with a throwaway home, connect like a browser, open the sign-in the first screen opens, launch a
 * task and finish a turn against a stand-in model. Then the bundled model proxy answers a request, and a stop leaves
 * no process behind. Called for every CLI tarball by verify-packaged-harness.ts.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeModelsJson, startFakeOpenAI } from "../src/bun/harness/__tests__/fixtures/fake-openai";
import { removeTempTree } from "../src/bun/__tests__/helpers/remove-temp-tree";
import { DEV3_AGENT_ID, DEV3_MODE_NEVER_ASK, dev3ConfigId } from "../src/shared/dev3-agent";

const CODE = crypto.randomUUID();
const ACCOUNT = "stand-in";

async function until<T>(what: string, read: () => T | Promise<T>, ms: number): Promise<NonNullable<T>> {
	const end = performance.now() + ms;
	for (;;) {
		const value = await read();
		if (value) return value;
		if (performance.now() > end) throw new Error(`never: ${what}`);
		await Bun.sleep(200);
	}
}

/** Every process below `root`, with its command line. */
async function descendants(root: number): Promise<{ pid: number; command: string }[]> {
	const { spawn } = await import("../src/bun/spawn");
	const table = await new Response(spawn(["ps", "-axo", "pid=,ppid=,command="], { cwd: "/", stdout: "pipe" }).stdout).text();
	const rows = table.split("\n").flatMap((line) => {
		const row = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
		return row ? [{ pid: Number(row[1]), parent: Number(row[2]), command: row[3] }] : [];
	});
	const found = new Map<number, string>();
	for (let size = -1; size !== found.size; ) {
		size = found.size;
		for (const row of rows) if (row.parent === root || found.has(row.parent)) found.set(row.pid, row.command);
	}
	return [...found].map(([pid, command]) => ({ pid, command }));
}

const isAlive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

type Rpc = <T>(method: string, params?: unknown) => Promise<T>;

/** The browser's own way in: trade the access code for a session cookie, then talk over the socket. */
async function connect(port: number): Promise<{ rpc: Rpc; close(): void }> {
	const base = `http://127.0.0.1:${port}`;
	const signIn = await fetch(`${base}/auth/exchange`, { method: "POST", body: JSON.stringify({ token: CODE }) });
	assert.equal(signIn.status, 200, "the server refused its access code");
	const socket = new WebSocket(`${base.replace("http", "ws")}/rpc`, { headers: { cookie: signIn.headers.get("set-cookie")!.split(";")[0] } } as never);
	const waiting = new Map<string, PromiseWithResolvers<unknown>>();
	socket.onmessage = ({ data }) => {
		const packet = JSON.parse(String(data));
		if (packet.type !== "response") return;
		if (packet.success) waiting.get(packet.id)?.resolve(packet.payload);
		else waiting.get(packet.id)?.reject(new Error(packet.error));
	};
	await new Promise<void>((resolve, reject) => {
		socket.onopen = () => resolve();
		socket.onerror = () => reject(new Error("the server refused the socket"));
	});
	return {
		rpc: async <T>(method: string, params?: unknown) => {
			const id = crypto.randomUUID();
			const answer = Promise.withResolvers<unknown>();
			waiting.set(id, answer);
			const timer = setTimeout(() => answer.reject(new Error("no answer in 200 s")), 200_000);
			socket.send(JSON.stringify({ type: "request", id, method, params }));
			try {
				return (await answer.promise) as T;
			} catch (error) {
				throw new Error(`${method}: ${error instanceof Error ? error.message : error}`);
			} finally {
				clearTimeout(timer);
			}
		},
		close: () => socket.close(),
	};
}

/** `install` holds `dev3` as a user would run it; `root` is a folder of ours for everything it writes. */
export async function proveHeadlessInstall(executable: string, root: string): Promise<void> {
	const { spawn } = await import("../src/bun/spawn");
	const home = join(root, "home");
	const dev3Home = join(home, ".dev3.0");
	const project = join(root, "project");
	const agentDir = join(dev3Home, "harness-accounts", ACCOUNT);
	for (const dir of [agentDir, project, join(root, "tmp")]) mkdirSync(dir, { recursive: true });
	const fake = startFakeOpenAI({
		bashReply: async (_number, messages) => (messages.some((message) => message.role === "tool") ? null : "echo ran >> counter"),
	});
	writeFileSync(join(agentDir, "models.json"), fakeModelsJson(fake.baseUrl));
	writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ fake: { type: "api_key", key: "fake" } }));
	writeFileSync(join(dev3Home, "harness-accounts/accounts.json"), JSON.stringify({ version: 1, defaultId: ACCOUNT, accounts: [{ id: ACCOUNT, label: "Stand-in", createdAt: 1 }] }));
	// Nothing of the developer's or the runner's own setup, a parent dev3 included, may reach the build under test.
	const own = Object.fromEntries(Object.keys(process.env).filter((name) => !["LANG", "SHELL", "USER", "LOGNAME"].includes(name)).map((name) => [name, undefined]));
	const env = {
		...own, HOME: home, DEV3_HOME: dev3Home, TMPDIR: join(root, "tmp"), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TERM: "xterm-256color",
		GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Check", GIT_AUTHOR_EMAIL: "check@example.invalid", GIT_COMMITTER_NAME: "Check", GIT_COMMITTER_EMAIL: "check@example.invalid",
		DEV3_TELEMETRY: "off", DEV3_REMOTE_STATIC_CODE: CODE, DEV3_REMOTE_HOST: "127.0.0.1",
	};
	for (const args of [["init", "-q", "-b", "main"], ["commit", "-q", "--allow-empty", "-m", "Start"]]) {
		assert.equal(await spawn(["git", ...args], { cwd: project, env }).exited, 0, `git ${args[0]} failed`);
	}
	const log = join(root, "server.log");
	const server = spawn([executable, "remote", "start", "--no-detach", "--no-tunnel"], { cwd: home, env, stdin: "ignore", stdout: Bun.file(log), stderr: Bun.file(log) });
	let children: { pid: number; command: string }[] = [];
	try {
		const { port } = await until("dev3 remote starts", () => {
			assert.equal(server.exitCode, null, `dev3 remote ended with ${server.exitCode}`);
			const state = join(dev3Home, "remote/state.json");
			return existsSync(state) ? (JSON.parse(readFileSync(state, "utf8")) as { port: number }) : null;
		}, 90_000);
		const { rpc, close } = await connect(port);

		const signIn = await rpc<{ sessionId: string; phase?: string; error?: unknown }>("openHarnessSignIn", { accountId: null });
		await rpc("closeHarnessSignIn", { sessionId: signIn.sessionId });
		console.log("  sign-in: the first screen's sign-in opens");

		const added = await rpc<{ ok: boolean; project: { id: string } }>("addProject", { path: project });
		assert.ok(added.ok, JSON.stringify(added));
		const projectId = added.project.id;
		const { id } = await rpc<{ id: string }>("createTask", { projectId, description: "Run the packaged check" });
		const configId = dev3ConfigId(DEV3_MODE_NEVER_ASK, { provider: "fake", id: "fake-bash" });
		const [task] = await rpc<{ id: string; worktreePath: string | null }[]>("spawnVariants", { taskId: id, projectId, targetStatus: "in-progress", variants: [{ agentId: DEV3_AGENT_ID, configId, accountId: ACCOUNT }] });
		const chat = { taskId: task.id, projectId };
		// The fake's last answer, stored, with no turn left running: the turn has settled.
		await until("the turn ends", async () => {
			const conversation = await rpc<{ runningRunId: string | null }>("getHarnessConversation", chat).catch(() => null);
			return conversation && !conversation.runningRunId && JSON.stringify(conversation).includes("finished without replay");
		}, 120_000);
		const tasks = await rpc<{ id: string; worktreePath: string }[]>("getTasks", { projectId });
		const worktree = tasks.find((each) => each.id === task.id)!.worktreePath;
		assert.equal(readFileSync(join(worktree, "counter"), "utf8").trim(), "ran");
		children = await descendants(server.pid);
		assert.ok(children.some(({ command }) => command.includes("harness-process.js")), "the turn did not run in the harness process");
		console.log("  turn: settled in the harness process of the build's own server");

		await rpc("modelCatalogSave", {
			catalog: { providers: [{ id: "p", kind: "custom", label: "standin", baseUrl: fake.baseUrl, hasKey: false }], models: [{ id: "m", providerId: "p", name: "standin", modelId: "fake-text" }] },
		});
		const proxy = await rpc<{ baseUrl: string }>("modelSidecarStart");
		const { sessionKey } = JSON.parse(readFileSync(join(dev3Home, "model-catalog-runtime/endpoint.json"), "utf8")) as { sessionKey: string };
		const reply = await fetch(`${proxy.baseUrl}/v1/chat/completions`, {
			method: "POST", headers: { authorization: `Bearer ${sessionKey}`, "content-type": "application/json" },
			body: JSON.stringify({ model: "custom-standin/standin", stream: true, messages: [{ role: "user", content: "Through the proxy" }] }),
		});
		assert.equal(reply.status, 200, `the model proxy answered ${reply.status}: ${await reply.clone().text()}`);
		await reply.text();
		assert.ok(fake.requests.some((request) => request.lastText.includes("Through the proxy")), "the request never reached the stand-in model");
		console.log("  model proxy: carried a request to the stand-in model");

		children = await descendants(server.pid);
		assert.ok(children.some(({ command }) => command.includes("bifrost-http")));
		close();
		server.kill("SIGTERM");
		await until("dev3 remote stops", () => server.exitCode !== null || server.signalCode !== null, 15_000);
		await until("every process it started ends", () => children.every(({ pid }) => !isAlive(pid)), 15_000);
	} catch (error) {
		console.error(`--- the server's output ---\n${readFileSync(log, "utf8").slice(-3_000)}`);
		const left = children.filter(({ pid }) => isAlive(pid)).map(({ pid, command }) => `${pid} ${command}`);
		if (left.length) console.error(`--- still running ---\n${left.join("\n")}`);
		throw error;
	} finally {
		children = [...children, ...(await descendants(server.pid))];
		server.kill("SIGKILL");
		for (const { pid } of children) if (isAlive(pid)) process.kill(pid, "SIGKILL");
		fake.stop();
	}
}

export async function proveCliTarball(archive: string): Promise<void> {
	const { spawn } = await import("../src/bun/spawn");
	const root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-cli-")));
	try {
		const install = join(root, "install");
		mkdirSync(install);
		assert.equal(await spawn(["tar", "-xzf", archive, "-C", install]).exited, 0, `tar could not unpack ${archive}`);
		await proveHeadlessInstall(join(install, "dev3"), root);
	} finally {
		removeTempTree(root);
	}
}

if (import.meta.main) {
	// An archive, or the `dev3` of an install made another way (Homebrew, an update).
	const target = realpathSync(process.argv[2]);
	if (target.endsWith(".tar.gz")) await proveCliTarball(target);
	else {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-cli-")));
		try {
			await proveHeadlessInstall(process.argv[2], root);
		} finally {
			removeTempTree(root);
		}
	}
	console.log(`PASS ${process.argv[2]}`);
	process.exit(0);
}
