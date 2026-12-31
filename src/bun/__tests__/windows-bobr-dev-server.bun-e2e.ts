// Runs the renderer RPC and CLI socket handlers, with no terminal, provider, Git or Node.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import type { Project, Task } from "../../shared/types";
import { removeTempTree } from "./helpers/remove-temp-tree";

if (process.platform !== "win32") throw new Error("Requires Windows");
const home = mkdtempSync(join(tmpdir(), "bobr-server-"));
Object.assign(process.env, {
	HOME: home, USERPROFILE: home, DEV3_HOME: join(home, "data"), DEV3_TEST_ROOT: home,
	DEV3_HEADLESS: "1", DEV3_TELEMETRY: "off", DO_NOT_TRACK: "1",
});

async function until(check: () => boolean | Promise<boolean>) {
	const deadline = Date.now() + 15_000;
	while (!(await check())) {
		if (Date.now() > deadline) throw new Error(`Timed out: ${check}`);
		await Bun.sleep(50);
	}
}

function request(port: number): Promise<string> {
	return new Promise((resolve, reject) => {
		const socket = connect(port, "127.0.0.1");
		let answer = "";
		socket.setTimeout(3000, () => socket.destroy(new Error("TCP timeout")));
		socket.on("data", chunk => answer += chunk);
		socket.on("end", () => resolve(answer));
		socket.on("error", reject);
	});
}

async function proof() {
	assert.equal(Bun.which("git"), null);
	assert.equal(Bun.which("node"), null);
	console.log("PASS Git and Node absent from PATH");
	const data = await import("../data");
	(await import("../harness-visibility")).setOwnHarnessEnabled(true);
	const { taskDir } = await import("../git");
	const { systemHandlers } = await import("../cli-socket/system-commands");
	const { runDevServer, getDevServerStatus } = await import("../rpc-handlers/tmux-pty/dev-servers");
	const { readDev3RunLog, listDev3Runs, stopAllDev3Runs } = await import("../dev3-task-runs");
	const { isPidAlive } = await import("../process-reaper");
	const worktreePath = join(home, "workspace");
	const cwd = join(worktreePath, "service тест");
	const project = { id: crypto.randomUUID(), name: "Proof", path: join(home, "project"), portCount: 1, useRepoConfig: true } as Project;
	const task = { id: crypto.randomUUID(), seq: 1, projectId: project.id, title: "Proof", status: "in-progress", agentId: "builtin-dev3", terminalBackend: "native", worktreePath, foreignCode: true } as Task;
	const params = { projectId: project.id, taskId: task.id, server: "api" };
	const root = taskDir(project, task);
	mkdirSync(project.path);
	mkdirSync(cwd, { recursive: true });
	mkdirSync(join(worktreePath, ".git"));
	mkdirSync(join(worktreePath, ".dev3"));
	writeFileSync(join(worktreePath, ".dev3", "config.json"), JSON.stringify({ devServers: {
		api: { script: "& \"$PSHOME\\powershell.exe\" -NoProfile -ExecutionPolicy Bypass -File .\\listener.ps1", cwd: "service тест", ports: ["api"], env: { PROBE: "default" } },
		fail: { script: "[Console]::Error.WriteLine('probe-' + 'failed'); exit 37" },
	} }));
	writeFileSync(join(cwd, "listener.ps1"), `
$ErrorActionPreference = 'Stop'
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, [int]$env:DEV3_PORT_API)
$listener.Start()
Write-Host "ready:$PID"
while ($true) {
  $client = $listener.AcceptTcpClient()
  $bytes = [Text.Encoding]::UTF8.GetBytes("$PID/$env:DEV3_PORT0/$env:PROBE/$env:DEV3_DEV_SERVER/$PWD")
  $client.GetStream().Write($bytes, 0, $bytes.Length)
  $client.Close()
}`);
	await data.saveProjects([project]);
	await data.saveTasks(project, [task]);
	try {
		await assert.rejects(runDevServer(params), /No dev script configured/);
		assert.deepEqual(await listDev3Runs(root), []);
		console.log("PASS foreign worktree cannot supply a server");
		await data.saveTasks(project, [{ ...task, foreignCode: false }]);
		const status = await runDevServer({ ...params, focus: true, env: { PROBE: "caller" } });
		assert.equal(status.backend, "headless");
		const api = status.servers.find(s => s.name === "api")!;
		assert(api.running && api.logPath);
		const output = () => readDev3RunLog(root, "dev-server", "api", null).text;
		await until(() => /ready:\d+/.test(output()));
		const pid = Number(output().match(/ready:(\d+)/)![1]);
		assert(readFileSync(api.logPath, "utf8").includes(`ready:${pid}`));
		const port = status.namedPorts.api;
		const answer = await request(port);
		const prefix = `${pid}/${status.assignedPorts[0]}/caller/api/`;
		assert(answer.startsWith(prefix));
		// The runner's short TEMP path (RUNNER~1) and PowerShell's long $PWD name the same directory.
		assert.equal(realpathSync.native(answer.slice(prefix.length)), realpathSync.native(cwd));
		const shell = api.panePids[0];
		assert(shell && shell !== pid && isPidAlive(shell) && isPidAlive(pid));
		console.log(`PASS RPC start shell=${shell}, log=ready:${pid}, TCP ${port} -> ${answer}`);
		await systemHandlers["devServer.stop"](params);
		await assert.rejects(request(port), { code: "ECONNREFUSED" });
		assert(!isPidAlive(shell) && !isPidAlive(pid));
		assert(!(await getDevServerStatus(params)).running);
		console.log("PASS CLI stop, connection refused, shell and listener gone");
		await systemHandlers["devServer.start"]({ ...params, server: "fail" });
		await until(async () => !(await getDevServerStatus(params)).running);
		const failed = (await getDevServerStatus(params)).servers.find(s => s.name === "fail")!;
		assert.equal(failed.exitCode, 37);
		assert.equal((await listDev3Runs(root)).find(r => r.name === "fail")?.exitCode, 37);
		assert(readDev3RunLog(root, "dev-server", "fail", null).text.includes("probe-failed"));
		console.log("PASS CLI start, stderr and exit 37 in status and Output");
	} finally {
		await stopAllDev3Runs(root);
	}
}

try {
	await proof();
} catch (error) {
	console.error(error);
	process.exitCode = 1;
} finally {
	removeTempTree(home);
	process.exit(process.exitCode ?? 0);
}
