/**
 * How many dev3 Agent chats one Mac carries at once. Run by hand, never by the tests or CI: `bun run bench:agents --help`.
 * One command lasts two minutes at most unless `--max-seconds` says otherwise.
 *
 * Why it is built this way: decisions/2026/12/24/dev3-agent-load-bench.md
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { benchEnv, benchLayout, shippedHttpLimit } from "./layout";
import { type BenchResult, compare, describe, estimate } from "./report";
import { DEFAULT_LIMIT_S, OutOfTime, timeLimit, USAGE } from "./time-limit";
import { DEFAULT_WORKLOAD, type Workload } from "./workload";

const { values, positionals } = parseArgs({
	args: process.argv.slice(2), allowPositionals: true,
	options: {
		chats: { type: "string", default: "50" }, repo: { type: "string", default: resolve(import.meta.dir, "../../../../..") }, out: { type: "string" }, label: { type: "string", default: "" },
		"max-workers": { type: "string" }, "max-http": { type: "string" }, "quiet-minutes": { type: "string", default: "0" }, "max-seconds": { type: "string", default: String(DEFAULT_LIMIT_S) }, "memory-gb": { type: "string", default: "64" }, "min-free": { type: "string", default: "15" },
		profile: { type: "string" }, compare: { type: "boolean", default: false }, keep: { type: "boolean", default: false }, "harness-process": { type: "boolean", default: false }, help: { type: "boolean", default: false },
		...(Object.fromEntries(Object.keys(DEFAULT_WORKLOAD).map((key) => [key, { type: "string" }])) as Record<keyof typeof DEFAULT_WORKLOAD, { type: "string" }>),
	},
});
const readRuns = (file: string) => JSON.parse(readFileSync(file, "utf8")) as BenchResult[];

if (values.help) {
	console.log(USAGE);
	process.exit(0);
}
if (values.compare) {
	const [before, after] = positionals.map(readRuns);
	if (!before || !after) throw new Error("--compare needs two result files: before.json after.json");
	for (const old of before) {
		const next = after.find((result) => result.load.chats === old.load.chats);
		console.log(`\n${old.load.chats} chats\n${next ? compare(old, next) : "not in the second file"}`);
	}
	process.exit(0);
}
if (process.platform !== "darwin") throw new Error("The bench reads macOS process counters and runs in a macOS sandbox.");

const load = { ...DEFAULT_WORKLOAD };
for (const key of Object.keys(load) as (keyof typeof load)[]) if (values[key] !== undefined) load[key] = Number(values[key]);
const sizes = values.chats.split(",").map(Number);
if (![...sizes, ...Object.values(load)].every(Number.isFinite)) throw new Error("Every size and workload option is a number.");

const limit = timeLimit(performance.timeOrigin, Number(values["max-seconds"]));
const out = values.out ? resolve(values.out) : null;
const repo = resolve(values.repo);
const userHome = process.env.HOME!;
const root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-load-bench-")));
const layout = benchLayout(root);
for (const dir of [layout.home, layout.tmp, layout.testRoot, layout.app]) mkdirSync(dir, { recursive: true });
// Before anything of dev3 is imported: its paths are fixed at load.
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, benchEnv(layout, `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`, values["harness-process"]));

const { prepareApp, runOnce, sourceName, killOwn, SLEPT } = await import("./run");
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => {
	killOwn(root);
	rmSync(root, { recursive: true, force: true });
	process.exit(130);
});

const results: BenchResult[] = [];
// The run ends itself before this. Should it hang, its processes still die on time.
setTimeout(() => {
	console.error(`The time limit of ${limit.seconds} s is over: killed ${killOwn(root)} processes.${results.length ? "" : " Nothing was measured."}`);
	rmSync(root, { recursive: true, force: true });
	process.exit(1);
}, Math.max(0, limit.endsAt - Date.now()));
try {
	const piVersion = await prepareApp(repo, layout, limit);
	const maxHttp = values["max-http"] ? Number(values["max-http"]) : await shippedHttpLimit(repo);
	const source = sourceName(repo, userHome);
	for (const chats of sizes) {
		if (results.length > 1) {
			const next = estimate(results, chats);
			console.error(`Expected at ${chats} chats: ${next.memoryMb} MB, main thread ${next.mainCpu} % and busiest worker ${next.workerCpu} % of a core at the peak (100 is all there is).`);
		}
		const result = await runOnce({
			repo, root, userHome, piVersion, source, label: values.label, load: { ...load, chats } as Workload, maxWorkers: values["max-workers"] ? Number(values["max-workers"]) : null, maxHttp, quietMinutes: Number(values["quiet-minutes"]),
			profile: values.profile && out ? { thread: values.profile === "main" ? "main" : "worker", file: `${out.replace(/\.json$/, "")}-${chats}-${values.profile}.cpuprofile` } : null,
			limit, keep: values.keep, memoryLimitMb: Number(values["memory-gb"]) * 1024, minFreePct: Number(values["min-free"]),
		});
		if (sourceName(repo, userHome) !== source) throw new Error(`${repo} was at ${source} when the run began and is at ${sourceName(repo, userHome)} now: the run is dropped.`);
		if (result.stopped?.startsWith(SLEPT)) {
			console.error(`${chats} chats: ${result.stopped}. The run is dropped.`);
			continue;
		}
		results.push(result);
		if (out) writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
		console.log(`\n${describe([result])}`);
		if (result.stopped?.startsWith("memory")) break;
	}
} catch (error) {
	const late = error instanceof OutOfTime;
	console.error(late && results.length ? `No time was left for the other sizes: the limit is ${limit.seconds} s for all of them.` : late ? error.message : error);
	if (!late || !results.length) process.exitCode = 1;
} finally {
	if (results.length > 1) console.log(`\n${describe(results)}`);
	if (!out && results.length) console.log(`\n${JSON.stringify(results)}`);
	const left = killOwn(root);
	if (left) console.error(`Killed ${left} of the bench's own processes that had outlived it.`);
	if (!values.keep) rmSync(root, { recursive: true, force: true });
	else console.error(`Kept ${root}`);
}
process.exit();
