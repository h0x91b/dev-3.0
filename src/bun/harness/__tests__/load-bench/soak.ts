/**
 * What one dev3 Agent chat costs that lives for weeks: how a turn starts at 0.2, 77 and 150 MB of history, and what dev3's
 * process keeps afterwards. Run by hand, never by the tests or CI: `bun run bench:soak`. Two minutes at most.
 *
 * Why it is built this way: decisions/2026/12/25/dev3-agent-soak-bench.md
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { benchEnv, benchLayout, sandboxProfile, shippedHttpLimit } from "./layout";
import type { ModelCall, ProviderMessage } from "./provider";
import type { SoakHostInput, SoakHostMessage } from "./soak-host";
import { describeSoak, SOAK_PHASES, SOAK_RESTARTS, SOAK_WORKLOAD, type SoakResult, soakPlan, soakProblems } from "./soak-plan";
import { DEFAULT_LIMIT_S, requireTime, timeLimit } from "./time-limit";

const { values } = parseArgs({
	options: {
		repo: { type: "string", default: resolve(import.meta.dir, "../../../../..") }, out: { type: "string" }, label: { type: "string", default: "" }, "max-seconds": { type: "string", default: String(DEFAULT_LIMIT_S) },
		"board-mb": { type: "string", default: String(SOAK_WORKLOAD.boardMb) }, turns: { type: "string" }, sizes: { type: "string" }, restarts: { type: "string", default: String(SOAK_RESTARTS) }, "idle-seconds": { type: "string", default: "8" }, profile: { type: "string" }, help: { type: "boolean", default: false },
	},
});
if (values.help) {
	console.log(`bun run bench:soak: one long-lived dev3 Agent chat after another against a fake local model, ${DEFAULT_LIMIT_S} s at most.

  --sizes ${SOAK_PHASES.map(({ mb }) => mb).join(",")}    session sizes in MB
  --turns ${SOAK_PHASES.map(({ turns }) => turns).join(",")}      turns in each
  --restarts ${SOAK_RESTARTS}         workers ended and started again afterwards
  --board-mb 31, --idle-seconds 8, --repo <checkout>, --out <file.json>, --label <text>, --max-seconds ${DEFAULT_LIMIT_S}
  --profile <file.cpuprofile>  the worker's CPU, up to the last chat's last turn; its memory numbers mean nothing`);
	process.exit(0);
}
if (process.platform !== "darwin") throw new Error("The bench reads macOS process counters and runs in a macOS sandbox.");
const list = (text: string | undefined) => text?.split(",").map(Number);
const [sizes, turns] = [list(values.sizes), list(values.turns)];
const phases = (sizes ?? SOAK_PHASES.map(({ mb }) => mb)).map((mb, index) => ({ name: sizes ? `${mb} MB` : SOAK_PHASES[index].name, mb, turns: turns?.[index] ?? SOAK_PHASES[index]?.turns ?? 3 }));
const load = { ...SOAK_WORKLOAD, chats: phases.length, boardMb: Number(values["board-mb"]) };
const numbers = [...phases.flatMap(({ mb, turns: count }) => [mb, count]), load.boardMb, Number(values.restarts), Number(values["idle-seconds"])];
if (!numbers.every((each) => Number.isFinite(each) && each >= 0)) throw new Error("Every size and count is a number.");

const limit = timeLimit(performance.timeOrigin, Number(values["max-seconds"]));
const out = values.out ? resolve(values.out) : null;
const profileTo = values.profile ? resolve(values.profile) : null;
const repo = resolve(values.repo);
const userHome = process.env.HOME!;
const root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-soak-bench-")));
const layout = benchLayout(root);
for (const dir of [layout.home, layout.tmp, layout.testRoot, layout.app, join(root, "logs")]) mkdirSync(dir, { recursive: true });
// Before anything of dev3 is imported: its paths are fixed at load.
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, benchEnv(layout, `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`));

const { killOwn, prepareApp, profiler, sourceName } = await import("./run");
const { spawn, spawnSync } = await import("../../../spawn");
const { seed } = await import("./seed");
const { machineState, processUsage } = await import("./machine");
const cleanUp = () => {
	killOwn(root);
	rmSync(root, { recursive: true, force: true });
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => {
	cleanUp();
	process.exit(130);
});
setTimeout(() => {
	console.error(`The time limit of ${limit.seconds} s is over.`);
	cleanUp();
	process.exit(1);
}, Math.max(0, limit.endsAt - Date.now()));

/** Dirty megabytes by kind of memory, as `footprint` prints them. */
function footprintByKind(pid: number): { allocatorMb: number; jitMb: number } {
	const text = String(spawnSync(["/usr/bin/footprint", "-w", "-f", "bytes", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" }).stdout);
	const of = (kind: RegExp) => text.split("\n").filter((line) => kind.test(line)).reduce((sum, line) => sum + (Number.parseInt(line.trim(), 10) || 0), 0) / 1_048_576;
	return { allocatorMb: of(/app-specific tag 1\s*$/), jitMb: of(/JS JIT generated code\s*$/) };
}

const result: SoakResult = { at: new Date().toISOString(), source: sourceName(repo, userHome), label: values.label, bun: Bun.version, boardMb: load.boardMb, load1: 0, stopped: null, turns: [], checkpoints: [] };
try {
	const piVersion = await prepareApp(repo, layout, limit);
	const profiled = { module: join(root, "profiler.mjs"), out: join(root, "worker.cpuprofile"), stop: join(root, "profile-stop") };
	if (profileTo) {
		const shipped = join(layout.app, "workers", "harness-worker.js");
		const real = join(layout.app, "workers", "harness-worker-real.js");
		renameSync(shipped, real);
		writeFileSync(profiled.module, profiler(profiled.out, profiled.stop));
		writeFileSync(shipped, `import ${JSON.stringify(profiled.module)};\nimport ${JSON.stringify(real)};\n`);
	}
	const maxHttp = await shippedHttpLimit(repo);
	const env = { ...benchEnv(layout, process.env.PATH!), ...(maxHttp ? { BUN_CONFIG_MAX_HTTP_REQUESTS: String(maxHttp) } : {}) };
	const profile = join(root, "sandbox.sb");
	writeFileSync(profile, sandboxProfile(root, userHome));
	const start = (file: string, args: string[], ipc: (message: never) => unknown) => spawn(["/usr/bin/sandbox-exec", "-f", profile, process.execPath, join(import.meta.dir, file), ...args], {
		cwd: root, env, ipc, serialization: "json", stdin: "ignore", stdout: Bun.file(join(root, "logs", `${file}.out`)), stderr: Bun.file(join(root, "logs", `${file}.err`)),
	});
	const calls: ModelCall[] = [];
	const port = Promise.withResolvers<number>();
	start("provider.ts", [JSON.stringify(load), layout.tool], (message: ProviderMessage) => {
		if (message.type === "port") port.resolve(message.port);
		else calls.push(...message.calls);
	});
	const histories = phases.reduce((sum, { mb }) => sum + mb, 0);
	console.error(`Writing ${histories} MB of histories`);
	seed(layout, load, soakPlan(phases), await port.promise, piVersion, () => requireTime(limit));
	result.load1 = machineState().load1;
	const over = Promise.withResolvers<void>();
	const input: SoakHostInput = { repo, appDir: layout.app, phases, restarts: Number(values.restarts), idleSeconds: Number(values["idle-seconds"]) };
	const dev3 = start("soak-host.ts", [JSON.stringify(input)], async (message: SoakHostMessage) => {
		if (message.type === "turn") {
			const { type: _type, ...turn } = message;
			result.turns.push({ ...turn, startMs: null });
			console.error(`  ${turn.id} ${turn.fileMb} MB: ${turn.endedAt - turn.sentAt} ms, worker silent ${turn.workerSilentMs} ms, main late ${turn.mainLateMs} ms, peak ${turn.peakMb} MB${turn.outcome === "settled" ? "" : `, ${turn.outcome}`}`);
		} else if (message.type === "checkpoint") {
			result.checkpoints.push({ ...message.point, footprintMb: processUsage(dev3.pid)?.mb ?? 0, ...footprintByKind(dev3.pid) });
			if (profileTo && message.point.name === `${phases[phases.length - 1].name}, last turn`) {
				writeFileSync(profiled.stop, "");
				for (let waited = 0; waited < 40 && !existsSync(profiled.out); waited++) await Bun.sleep(250);
				await Bun.sleep(500);
				if (existsSync(profiled.out)) copyFileSync(profiled.out, profileTo);
			}
			dev3.send("go");
		} else if (message.type === "done") over.resolve();
	});
	const timeUp = Bun.sleep(Math.max(0, limit.measureUntil - Date.now())).then(() => { result.stopped ??= `time limit of ${limit.seconds} s`; });
	await Promise.race([over.promise, timeUp, dev3.exited.then((code: number) => { result.stopped ??= `dev3 exited with ${code}`; })]);
	// The fake model reports twice a second.
	await Bun.sleep(600);
	for (const turn of result.turns) {
		const first = calls.find(({ id, step }) => id === turn.id && step === 0);
		if (first) turn.startMs = first.received - turn.sentAt;
	}
	if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
	console.log(describeSoak(result, phases));
	if (!result.turns.length) console.error(readFileSync(join(root, "logs", "soak-host.ts.err"), "utf8").slice(-4_000));
	if (result.stopped || soakProblems(result).length) process.exitCode = 1;
} finally {
	cleanUp();
}
process.exit();
