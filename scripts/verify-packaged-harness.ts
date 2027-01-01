/**
 * dev3 Agent in every file a platform publishes:
 *   bun scripts/verify-packaged-harness.ts <the folder that is uploaded>
 * A file of a kind it cannot prove fails it. A disk image or installer that carries the very bytes of an archive proven
 * here needs no second run; anything else gets its own. The CLI tarball has another shape: verify-cli-tarball.ts.
 *
 * A desktop archive is unpacked, never read from build/: a finished build leaves only the self-extracting wrapper there.
 * Runs the host's code on the bundle's own Bun, and the bundle's workers and pi chunk, against a fake model with a
 * throwaway home. No switch is set, so the channel stamped by generate-build-info decides, as in the release.
 * Proves a turn, a killed harness process, and a dev3 that dies mid-turn and comes back updated.
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { dev3ConfigId, DEV3_MODE_NEVER_ASK } from "../src/shared/dev3-agent";
import type { ConversationDeps } from "../src/bun/harness/conversation";
import { fakeModelsJson, startFakeOpenAI } from "../src/bun/harness/__tests__/fixtures/fake-openai";
import { windowsInstallerName } from "../src/shared/windows-names";
import { proveCliTarball } from "./verify-cli-tarball";

const model = { provider: "fake", id: "fake-bash" };
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const until = async (what: string, test: () => boolean, ms = 60_000) => {
	const from = performance.now();
	while (!test()) {
		if (performance.now() - from > ms) throw new Error(`never: ${what}`);
		await Bun.sleep(20);
	}
	return Math.round(performance.now() - from);
};

/** One dev3: `turn` runs one, `crash` loses its harness process in one, `dies` waits in one to be killed, `updated` goes on with it. */
async function host(root: string, app: string, phase: string): Promise<void> {
	const { markDev3HostThread } = await import("../src/bun/harness/lock");
	const { setOwnHarnessEnabled } = await import("../src/bun/harness-visibility");
	const { HarnessAccountWorker, chunkPiVersion } = await import("../src/bun/harness/account-worker");
	const { HarnessConversations } = await import("../src/bun/harness/conversation");
	const { configureHarnessProcess, harnessProcessOn } = await import("../src/bun/harness/harness-thread");
	const { engineProcesses } = await import("../src/bun/started-processes");
	assert.ok(harnessProcessOn(), "Off by default here: stamp a channel first, bun scripts/generate-build-info.ts --channel=stable");
	if (process.platform === "win32") {
		const { configureWindowsGit, windowsGit } = await import("../src/bun/windows-git");
		await configureWindowsGit({ windowsGit: "builtin" });
		assert.equal(windowsGit()?.source, "builtin", "the shipped Git and Bash must work without the runner's Git");
	}
	markDev3HostThread();
	setOwnHarnessEnabled(true);
	configureHarnessProcess(join(app, "workers"));
	const project = { id: "project", path: join(root, "project"), projectTrusted: true };
	const task = { id: "task", worktreePath: join(root, "worktree"), foreignCode: false, projectTrusted: true, accountId: "packaged", accountLabel: "Packaged", configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, model) };
	const chunkPath = join(app, "harness", "pi-sdk.js");
	const agentDir = join(root, "agent");
	const start = () => new HarnessAccountWorker({ accountId: task.accountId, agentDir, chunkPath, quickjsWasmPath: join(app, "harness", "quickjs.wasm"), workerPath: join(app, "workers", "harness-worker.js") });
	let worker = start();
	let end = Promise.withResolvers<string>();
	const deps: ConversationDeps = {
		dev3Home: process.env.DEV3_HOME as string,
		harnessAccounts: async () => ({ accounts: [{ id: task.accountId, label: "Packaged", signedIn: true }], activeId: null }),
		defaultModel: () => model,
		account: async (id) => ({ id, agentDir }),
		worker: () => (worker.isAlive ? worker : (worker = start())),
		push: (event) => {
			if (event.kind === "turn-ended") end.resolve(event.error ?? event.outcome);
		},
		bundledPiVersion: () => chunkPiVersion(chunkPath),
		turnStatus: async () => {}, reconcile: async () => {},
		liveTask: async () => task,
	};
	const conversations = new HarnessConversations(deps);
	const pids = () => [...engineProcesses()];
	const note = () => writeFileSync(join(root, "pid"), String(pids()[0]));
	if (phase === "updated") assert.equal(await conversations.recoverAtBoot(project, task), true);
	else await conversations.send(project, task, `packaged-${phase}`);
	await until("the harness process runs", () => pids().length === 1);
	const [first] = pids();
	assert.ok(first !== process.pid && alive(first));
	note();
	if (phase === "crash") {
		// The model holds its answer: the turn has run its command and waits.
		await until("the model is asked again", () => existsSync(join(root, "held")));
		process.kill(first, "SIGKILL");
	}
	assert.equal(await end.promise, "settled", phase);
	if (phase === "crash") assert.ok(!alive(first) && pids().some((pid) => pid !== first));
	console.log(`  ${phase}: settled in harness process ${pids().join(",")}, dev3 is ${process.pid}`);
	process.exit(0);
}

/** The bundle's app folder and its Bun, wherever the platform puts them. */
function layout(bundle: string): { app: string; bun: string } {
	const names = readdirSync(bundle, { recursive: true, encoding: "utf8" });
	const worker = names.find((name) => basename(name) === "harness-process.js" && basename(dirname(name)) === "workers");
	const bun = names.find((name) => /^bun(\.exe)?$/.test(basename(name)) && ["bin", "MacOS"].includes(basename(dirname(name))));
	assert.ok(worker && bun, `No harness process or no Bun in ${bundle}`);
	return { app: dirname(dirname(worker)), bun };
}

async function must(command: string[], cwd: string): Promise<void> {
	const { spawn } = await import("../src/bun/spawn");
	assert.equal(await spawn(command, { cwd, stdout: "ignore", stderr: "inherit" }).exited, 0, `${command.join(" ")} failed`);
}

async function unpack(archive: string, into: string): Promise<void> {
	mkdirSync(into);
	// Git Bash puts a tar that reads no zip first in PATH.
	if (archive.endsWith(".zip")) return must([join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), "-xf", archive], into);
	writeFileSync(join(into, "payload.tar"), await Bun.zstdDecompress(await Bun.file(archive).bytes()));
	await must(["tar", "-xf", "payload.tar"], into);
	rmSync(join(into, "payload.tar"));
}

const windowsInstallers = [windowsInstallerName("stable"), windowsInstallerName("canary")];
const INSTALLER_MARKER = Buffer.from("ELECTROBUN_ARCHIVE_V1");

/** The archive a disk image or a Linux installer wraps, written into `work`; any other archive is its own payload. */
async function payloadOf(file: string, work: string): Promise<string> {
	if (file.endsWith(".dmg")) {
		const mount = join(work, "disk");
		mkdirSync(mount);
		await must(["hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", mount, file], work);
		try {
			// Never a recursive read: the image links to /Applications, and Bun would walk all of it.
			const app = readdirSync(mount).find((name) => name.endsWith(".app"));
			assert.ok(app, `${file} holds no app`);
			const resources = join(mount, app, "Contents", "Resources");
			const inside = readdirSync(resources).filter((name) => name.endsWith(".tar.zst"));
			assert.equal(inside.length, 1, `${file} holds ${inside.length} archives`);
			cpSync(join(resources, inside[0]), join(work, "disk.tar.zst"));
		} finally {
			await must(["hdiutil", "detach", "-force", mount], work);
		}
		return join(work, "disk.tar.zst");
	}
	if (file.endsWith("Setup.tar.gz")) {
		await must(["tar", "-xzf", file, "-C", work], work);
		const installer = readFileSync(join(work, "installer"));
		const at = installer.lastIndexOf(INSTALLER_MARKER);
		assert.ok(at > 0, `${file} holds no archive`);
		writeFileSync(join(work, "installer.tar.zst"), installer.subarray(at + INSTALLER_MARKER.length));
		return join(work, "installer.tar.zst");
	}
	assert.match(file, /\.(tar\.zst|zip)$/, `No proof for this kind of file: ${file}`);
	return file;
}

async function proveAll(target: string): Promise<void> {
	const files = statSync(target).isDirectory() ? readdirSync(target).filter((name) => !name.endsWith("-update.json")).sort().map((name) => join(target, name)) : [target];
	assert.ok(files.length > 0, `Nothing to prove in ${target}`);
	const proven = new Map<string, string>();
	const work = realpathSync(mkdtempSync(join(tmpdir(), "dev3-published-")));
	try {
		for (const [index, file] of files.entries()) {
			console.log(basename(file));
			// verify-windows-installer.ts installs it and compares every file with the tree the zip here was made of.
			if (windowsInstallers.includes(basename(file))) continue;
			if (basename(file).startsWith("dev3-cli-")) {
				await proveCliTarball(file);
			} else {
				const own = join(work, String(index));
				mkdirSync(own);
				const payload = await payloadOf(file, own);
				const hash = createHash("sha256").update(readFileSync(payload)).digest("hex");
				const twin = proven.get(hash);
				if (twin) console.log(`  carries the same archive, byte for byte, as ${twin}`);
				else await prove(payload);
				proven.set(hash, basename(file));
				rmSync(own, { recursive: true, force: true });
			}
			console.log(`PASS ${basename(file)}`);
		}
	} finally {
		rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
	}
}

async function prove(archive: string): Promise<void> {
	const { spawn } = await import("../src/bun/spawn");
	const root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-packaged-harness-")));
	const held = Promise.withResolvers<void>();
	const bundle = join(root, "installed");
	const source = join(root, "payload");
	const fake = startFakeOpenAI({
		async bashReply(_number, messages) {
			const at = messages.findLastIndex((message) => message.text.includes("packaged-"));
			const phase = /packaged-(\w+)/.exec(messages[at].text)![1];
			const after = messages.slice(at + 1);
			if (!after.some((message) => message.role === "tool")) {
				const check = process.platform === "win32" ? 'test -n "$BASH_VERSION" && git --version && uname -s && sleep 0 && rg --version && ' : "";
				return `${check}echo ${phase} >> counter`;
			}
			if (phase === "turn" || after.some((message) => message.text.includes("You were interrupted"))) return null;
			writeFileSync(join(root, "held"), "");
			await held.promise;
			return null;
		},
	});
	try {
		await unpack(archive, source);
		const { app, bun } = layout(source);
		cpSync(source, bundle, { recursive: true, verbatimSymlinks: true });
		for (const name of ["project", "worktree", "agent", "home/.dev3.0", "tmp"]) mkdirSync(join(root, name), { recursive: true });
		writeFileSync(join(root, "agent/models.json"), fakeModelsJson(fake.baseUrl));
		writeFileSync(join(root, "agent/auth.json"), "{}");
		const home = join(root, "home");
		const run = (phase: string) => spawn([join(bundle, bun), import.meta.path, bundle, phase, root], {
			cwd: root, stdout: "inherit", stderr: "inherit",
			env: { HOME: home, USERPROFILE: home, DEV3_HOME: join(home, ".dev3.0"), TMPDIR: join(root, "tmp"), TEMP: join(root, "tmp"), TMP: join(root, "tmp"), DEV3_TEST_ROOT: join(root, "tmp"), DEV3_TELEMETRY: "off" },
		});
		const passes = async (phase: string) => {
			const proc = run(phase);
			const timer = setTimeout(() => proc.kill("SIGKILL"), 120_000);
			assert.equal(await proc.exited, 0, `${phase} failed`);
			clearTimeout(timer);
		};
		await passes("turn");
		await passes("crash");
		rmSync(join(root, "held"));
		const dies = run("dies");
		await until("its turn waits for the model", () => existsSync(join(root, "held")) || dies.exitCode !== null);
		assert.equal(dies.exitCode, null);
		const old = Number(readFileSync(join(root, "pid"), "utf8"));
		assert.ok(alive(old));
		dies.kill("SIGKILL");
		await dies.exited;
		console.log(`  dies: its harness process ${old} went ${await until("the old harness process ends", () => !alive(old), 15_000)} ms after dev3`);
		// The update puts new files where the old ones ran; Windows refuses that while anything there still runs.
		const swapped = await until("the old bundle can be replaced", () => {
			try {
				renameSync(bundle, join(root, "previous"));
				return true;
			} catch {
				return false;
			}
		}, 15_000);
		cpSync(source, bundle, { recursive: true, verbatimSymlinks: true });
		console.log(`  update: the old bundle was free after ${swapped} ms`);
		await passes("updated");
		assert.deepEqual(readFileSync(join(root, "worktree/counter"), "utf8").trim().split(/\r?\n/), ["turn", "crash", "dies"]);
		for (const phase of [Number(readFileSync(join(root, "pid"), "utf8"))]) await until("the last harness process ends", () => !alive(phase), 15_000);
		console.log(`  ${process.platform}-${process.arch}: every command ran once, no process is left (${app})`);
	} finally {
		held.resolve();
		fake.stop();
		rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
	}
}

const [bundle, phase, root] = process.argv.slice(2);
if (phase) await host(root, join(bundle, layout(bundle).app), phase);
else {
	await proveAll(resolve(bundle));
	process.exit(0);
}
