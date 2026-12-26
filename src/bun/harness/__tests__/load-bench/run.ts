/** One run of the load bench: starts the fake model and dev3 in a sandbox, watches both from outside, and stops before the Mac suffers. */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import { spawn, spawnSync } from "../../../spawn";
import { chunkPiVersion } from "../../account-worker";
import type { HostInput, HostMessage, HostSample } from "./host";
import { type BenchLayout, benchEnv, benchLayout, sandboxProfile } from "./layout";
import { machineState, processUsage, threadCpu, watchLoop } from "./machine";
import type { ModelCall, ProviderMessage } from "./provider";
import { type BenchResult, type OutsideSample, type RawRun, summarize } from "./report";
import { benchProject, seed } from "./seed";
import { OutOfTime, requireTime, type TimeLimit } from "./time-limit";
import { answerText, historyMb, planChats, turnFails, type Workload } from "./workload";

export interface RunOptions {
	repo: string;
	root: string;
	userHome: string;
	piVersion: string;
	source: string;
	label: string;
	load: Workload;
	maxWorkers: number | null;
	/** Bun's limit of HTTP requests at once in one process; null for its own, 256. It counts only from the start of the process. */
	maxHttp: number | null;
	quietMinutes: number;
	/** Write a CPU profile of dev3's main thread, or of its only worker, to `file`: Bun profiles one thread of a process. */
	profile: { thread: "main" | "worker"; file: string } | null;
	/** Of the whole command, not of this run. */
	limit: TimeLimit;
	memoryLimitMb: number;
	minFreePct: number;
	/** Leave the run's folder for a look at its logs. */
	keep: boolean;
}

const SAMPLE_MS = 1_000;
/** The free share hardly moves on a Mac with much inactive memory; swapping is the sign that others lose theirs. */
const SWAP_LIMIT_MB = 1_024;
const ASLEEP_MS = 2_000;
export const SLEPT = "invalid: the Mac slept";
const EXIT_MS = 15_000;
const WORKER_THREAD = "dev3-harness";
const HERE = import.meta.dir;

/** Bundles the measured checkout's worker and pi SDK as the shipped app holds them. */
export async function prepareApp(repo: string, layout: BenchLayout, limit: TimeLimit): Promise<string> {
	for (const command of [
		// As `scripts/build-cli.ts` builds them; a checkout from before the thin entry has the worker alone.
		...[["harness-worker.ts", "bun"], ["harness-link-worker.ts", "bun"], ["harness-process.ts", "bun"], ["background-commands-worker.ts", "bun"], ["harness-entry.ts", "node"]].filter(([name]) => existsSync(join(repo, "src/bun/workers", name))).map(([name, target]) => ["build", join(repo, "src/bun/workers", name), "--target", target, "--outdir", join(layout.app, "workers")]),
		[join(repo, "scripts/build-harness-chunk.ts"), join(layout.app, "harness")],
	]) {
		requireTime(limit);
		const built = spawnSync([process.execPath, ...command], { cwd: repo, stdout: "pipe", stderr: "pipe", timeout: Math.max(1, limit.measureUntil - Date.now()), killSignal: "SIGKILL" });
		requireTime(limit);
		if (built.exitCode !== 0) throw new Error(`bun ${command.join(" ")} failed:\n${built.stderr}${built.stdout}`);
	}
	return chunkPiVersion(join(layout.app, "harness", "pi-sdk.js"));
}

/** A module that profiles the thread that loads it until `stop` exists. No await: a worker must not miss its first messages. */
export const profiler = (out: string, stop: string) => `import { Session } from "node:inspector";
import { existsSync, writeFileSync } from "node:fs";
const session = new Session();
session.connect();
session.post("Profiler.enable");
session.post("Profiler.start");
const waiting = setInterval(() => {
	if (!existsSync(${JSON.stringify(stop)})) return;
	clearInterval(waiting);
	session.post("Profiler.stop", (error, result) => writeFileSync(${JSON.stringify(out)}, JSON.stringify(result?.profile ?? String(error))));
}, 200);
`;

/** The measured commit, `+` when its `src` has uncommitted changes outside the bench. */
export function sourceName(repo: string, userHome: string): string {
	const git = (...args: string[]) => String(spawnSync(["/usr/bin/git", ...args], { cwd: repo, env: { HOME: userHome }, stdout: "pipe", stderr: "ignore" }).stdout).trim();
	return `${git("rev-parse", "--short=10", "HEAD")}${git("status", "--porcelain", "--", "src", ":!src/bun/harness/__tests__") ? "+" : ""}`;
}

/** Kills whatever still names this run's folder, and nothing else. Every process the bench starts does. */
export function killOwn(root: string): number {
	const listed = String(spawnSync(["/bin/ps", "-axo", "pid=,command="], { stdout: "pipe", cwd: "/" }).stdout).split("\n");
	const pids = listed.filter((line) => line.includes(root)).map((line) => Number.parseInt(line, 10)).filter((pid) => pid > 1 && pid !== process.pid);
	for (const pid of pids) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	}
	return pids.length;
}

/** Finished turns whose answer is not in the session, or whose run never closed in the ledger. */
function missingOnDisk(layout: BenchLayout, load: Workload, finished: readonly string[], open: ReadonlySet<number>): string[] {
	return planChats(load).flatMap((chat) => {
		const ids = finished.filter((id) => id.startsWith(`P${chat.index}.`));
		if (!ids.length) return [];
		const dir = harnessTaskDataDir(layout.dev3Home, benchProject(layout), chat.taskId);
		const stored = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".jsonl")) : [];
		const session = stored.filter((name) => name !== "runs.jsonl").map((name) => readFileSync(join(dir, name), "utf8")).join("\n");
		const ledger = readFileSync(join(dir, "runs.jsonl"), "utf8");
		const count = (type: string) => ledger.split(`"type":"${type}"`).length - 1;
		const missing = ids.filter((id) => !session.includes(answerText(id)));
		// A chat stopped in the middle of its next turn has a run open by right.
		return missing.length || open.has(chat.index) || count("run-end") >= count("run-start") ? missing : [`${ids[ids.length - 1]} (run not closed)`];
	});
}

export async function runOnce(options: RunOptions): Promise<BenchResult> {
	const { load, repo, limit } = options;
	requireTime(limit);
	// A folder per size, inside the bench's own: a run never meets what the previous one wrote.
	const root = join(options.root, `run-${load.chats}`);
	const layout = { ...benchLayout(root), app: benchLayout(options.root).app };
	for (const dir of [layout.home, layout.tmp, layout.testRoot, join(root, "logs")]) mkdirSync(dir, { recursive: true });
	const plan = planChats(load);
	const env = { ...benchEnv(layout, process.env.PATH!, process.env.DEV3_HARNESS_PROCESS === "1"), ...(options.maxHttp ? { BUN_CONFIG_MAX_HTTP_REQUESTS: String(options.maxHttp) } : {}) };
	const profile = join(root, "sandbox.sb");
	writeFileSync(profile, sandboxProfile(options.root, options.userHome));

	const calls: ModelCall[] = [];
	const answered: RawRun["answered"] = [];
	const modelLateMs: number[] = [];
	const requestsOpen: number[] = [];
	const host: HostSample[] = [];
	const outside: OutsideSample[] = [];
	let unknownRequests = 0;
	let cards = null as RawRun["cards"];
	let idle = null as RawRun["idle"];
	let stopped = null as string | null;
	let endedAt = 0;
	let finish = () => {};
	const over = new Promise<void>((resolve) => { finish = resolve; });
	let measuring = true;
	const timeUp = Bun.sleep(Math.max(0, limit.measureUntil - Date.now())).then(() => {
		if (measuring) stopped ??= `time limit of ${limit.seconds} s`;
		finish();
	});
	const tooLate = timeUp.then(() => { throw new OutOfTime(limit); });
	tooLate.catch(() => {});
	const profiled = { module: join(root, "profiler.mjs"), out: join(root, "thread.cpuprofile"), stop: join(root, "profile-stop") };
	const shipped = join(layout.app, "workers", "harness-worker.js");
	const real = join(layout.app, "workers", "harness-worker-real.js");
	if (options.profile) writeFileSync(profiled.module, profiler(profiled.out, profiled.stop));
	if (options.profile?.thread === "worker") {
		if (!existsSync(real)) renameSync(shipped, real);
		writeFileSync(shipped, `import ${JSON.stringify(profiled.module)};\nimport ${JSON.stringify(real)};\n`);
	}
	const start = (file: string, args: string[], cwd: string, ipc: (message: never) => void, preload: string[] = []) => spawn(["/usr/bin/sandbox-exec", "-f", profile, process.execPath, ...preload, join(HERE, file), ...args], {
		cwd, env, ipc, serialization: "json", stdin: "ignore", stdout: Bun.file(join(root, "logs", `${file}.out`)), stderr: Bun.file(join(root, "logs", `${file}.err`)),
	});
	const failed = (file: string) => new Error(`${file} did not start:\n${readFileSync(join(root, "logs", `${file}.err`), "utf8").slice(-4_000)}`);

	let gotPort: (port: number) => void = () => {};
	const portReady = new Promise<number>((resolve) => { gotPort = resolve; });
	const model = start("provider.ts", [JSON.stringify(load), layout.tool], root, (message: ProviderMessage) => {
		if (message.type === "port") return gotPort(message.port);
		calls.push(...message.calls);
		answered.push(...message.ended);
		modelLateMs.push(message.lateMs);
		requestsOpen.push(message.openMost);
		unknownRequests = message.unknown;
	});
	let dev3: ReturnType<typeof start> | null = null;
	try {
		const port = await Promise.race([portReady, tooLate, model.exited.then(() => { throw failed("provider.ts"); })]);
		console.error(`${load.chats} chats: writing ${Math.round(plan.reduce((sum, chat) => sum + historyMb(chat), 0))} MB of histories`);
		const boardBytes = seed(layout, load, plan, port, options.piVersion, () => requireTime(limit));
		const { load1: load1Before, swapUsedMb: swapBefore } = machineState();

		let gotReady = () => {};
		const ready = new Promise<void>((resolve) => { gotReady = resolve; });
		dev3 = start("host.ts", [JSON.stringify({ repo, appDir: layout.app, load, maxWorkers: options.maxWorkers, quietMinutes: options.quietMinutes } satisfies HostInput)], root, (message: HostMessage) => {
			if (message.type === "ready") gotReady();
			else if (message.type === "done") {
				endedAt = Date.now();
				writeFileSync(profiled.stop, "");
			}
			else if (message.type === "sample") {
				if (!endedAt) host.push(message);
			}
			else if (message.type === "cards") cards = message;
			else if (message.type === "idle") idle = { ...message, settledMb: processUsage(dev3!.pid)?.mb ?? 0, quiet: null };
			else {
				if (idle && options.quietMinutes) idle.quiet = { minutes: options.quietMinutes, mb: Math.round(processUsage(dev3!.pid)?.mb ?? 0), workers: message.workers };
				finish();
			}
		}, options.profile?.thread === "main" ? ["--preload", profiled.module] : []);
		const dev3Pid = dev3.pid;
		void dev3.exited.then((code: number) => {
			if (!idle) stopped ??= `dev3 exited with ${code ?? "a signal"}`;
			finish();
		});
		await Promise.race([ready, tooLate, dev3.exited.then(() => { throw failed("host.ts"); })]);
		const startedAt = Date.now();
		const baselineMb = processUsage(dev3Pid)?.mb ?? 0;

		const lateSince = watchLoop(Number.POSITIVE_INFINITY, () => {});
		const slept = { wall: Date.now(), awake: performance.now() };
		let previous = { at: performance.now(), dev3: processUsage(dev3Pid), model: processUsage(model.pid), threads: new Map(threadCpu(dev3Pid).map((each) => [each.id, each.cpuMs])) };
		const watch = setInterval(() => {
			const now = { at: performance.now(), dev3: processUsage(dev3Pid), model: processUsage(model.pid), threads: threadCpu(dev3Pid) };
			if (endedAt || !now.dev3 || !now.model || !previous.dev3 || !previous.model) return;
			const share = (ms: number) => Math.round((Math.max(0, ms) / (now.at - previous.at)) * 1000) / 10;
			const threads = now.threads.map((each) => ({ name: each.name, cpu: share(each.cpuMs - (previous.threads.get(each.id) ?? 0)) }));
			const workers = threads.filter(({ name }) => name === WORKER_THREAD).map(({ cpu }) => cpu);
			const machine = machineState();
			outside.push({
				at: Date.now(), ...machine, dev3Mb: now.dev3.mb, dev3Cpu: share(now.dev3.cpuMs - previous.dev3.cpuMs), mainCpu: threads.find(({ name }) => name === "main")?.cpu ?? 0,
				workerCpuMax: Math.max(0, ...workers), workerCpu: workers.reduce((sum, cpu) => sum + cpu, 0), toolCpu: share(now.dev3.childCpuMs - previous.dev3.childCpuMs),
				modelCpu: share(now.model.cpuMs - previous.model.cpuMs), controlLateMs: Math.round(lateSince()),
			});
			previous = { ...now, threads: new Map(now.threads.map((each) => [each.id, each.cpuMs])) };
			if (outside.length % 15 === 0) {
				const live = host[host.length - 1];
				console.error(`  ${outside.length} s: ${live?.liveTurns ?? 0} live turns, ${Math.round(now.dev3.mb)} MB, main ${outside[outside.length - 1].mainCpu} %, worker ${Math.max(0, ...workers)} %, stall ${live?.lateMax ?? 0} ms, load ${machine.load1}, memory free ${machine.memoryFreePct} %`);
			}
			const usedMb = now.dev3.mb + now.model.mb;
			const memory = machine.memoryPressure > 1 ? "the system reports memory pressure" : machine.memoryFreePct < options.minFreePct ? `only ${machine.memoryFreePct} % free` : machine.swapUsedMb > swapBefore + SWAP_LIMIT_MB ? `the Mac swapped out ${machine.swapUsedMb - swapBefore} MB` : usedMb > options.memoryLimitMb ? `the bench holds ${Math.round(usedMb)} MB` : null;
			// The monotonic clock stands still while the Mac sleeps.
			const asleepMs = Date.now() - slept.wall - (performance.now() - slept.awake);
			if (asleepMs > ASLEEP_MS) {
				stopped = `${SLEPT} for ${Math.round(asleepMs / 1000)} s`;
				finish();
			} else if (memory) {
				stopped = `memory: ${memory}`;
				finish();
			}
		}, SAMPLE_MS);
		await over;
		measuring = false;
		clearInterval(watch);
		endedAt ||= Date.now();
		if (options.profile) {
			writeFileSync(profiled.stop, "");
			for (let waited = 0; waited < 60 && Date.now() < limit.endsAt - 3_000 && !existsSync(profiled.out); waited++) await Bun.sleep(500);
			await Bun.sleep(1_000);
			if (existsSync(profiled.out)) copyFileSync(profiled.out, options.profile.file);
			else console.error("No CPU profile: its thread did not write it in time.");
		}
		if (stopped) dev3.kill(9);
		else if (dev3.exitCode === null) {
			dev3.send("exit");
			await Promise.race([dev3.exited, Bun.sleep(EXIT_MS), timeUp]);
		}
		const finished = host.flatMap((sample) => sample.finished.map(({ id }) => id)).filter((id) => !turnFails(load, ...(id.slice(1).split(".").map(Number) as [number, number])));
		const finishedIds = new Set(host.flatMap((sample) => sample.finished.map(({ id }) => id)));
		const stillOpen = new Set(host.flatMap((sample) => sample.sent).filter(({ id }) => !finishedIds.has(id)).map(({ chat }) => chat));
		const raw: RawRun = {
			load, plan, startedAt, endedAt, calls, answered, modelLateMs, requestsOpen, unknownRequests, host, outside, cards, idle, stopped,
			missingOnDisk: missingOnDisk(layout, load, finished, stillOpen), cores: cpus().length, boardBytes, baselineMb,
		};
		if (unknownRequests) console.error(`The fake model refused ${unknownRequests} requests without a bench mark.`);
		return summarize(raw, options.label, options.source, Math.round(plan.reduce((sum, chat) => sum + historyMb(chat), 0)), load1Before, options.maxWorkers, options.maxHttp);
	} finally {
		dev3?.kill(9);
		model.kill(9);
		await Promise.all([dev3?.exited, model.exited]);
		killOwn(root);
		if (!options.keep) rmSync(root, { recursive: true, force: true });
	}
}
