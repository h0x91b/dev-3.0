import { parentPort, workerData } from "node:worker_threads";
import { spawn } from "../spawn";
import { CHECK_MS, saveStall, StallJudge, stallFileText, threadSection, WATCHER_LATE, WATCHER_WOKE } from "../stall-sampler";
import type { StallWatchJob, StallWatchReply } from "../stall-watch";
import { bindThreadScheduling } from "../thread-scheduling";

// Looks at the host's beat counter from its own thread, because a stuck thread cannot report where it is stuck.
// Bundled to dist/workers by scripts/build-cli.ts.
const { beats, directory, threadId } = workerData as StallWatchJob;
const SAMPLE_TIMEOUT_MS = 20_000;

// As urgent as the thread it watches; on a busy Mac it would otherwise wake after the stall.
(await bindThreadScheduling())?.raise();

const counter = new Int32Array(beats);
const judge = new StallJudge(() => Atomics.load(counter, 0), Date.now());
let sampling = false;

async function sample(): Promise<StallWatchReply> {
	const silentMs = judge.silentMs(Date.now());
	const proc = spawn(["/usr/bin/sample", String(process.pid), "1", "-file", "/dev/stdout"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
	const deadline = setTimeout(() => proc.kill(9), SAMPLE_TIMEOUT_MS);
	try {
		// Its first words are "Sampling process N": by then it is attached.
		const began = new Response(proc.stderr).body!.getReader().read().then(() => Date.now());
		const [report, code, beganAt] = await Promise.all([new Response(proc.stdout).text(), proc.exited, began]);
		// It also exits 0 with an empty call graph when macOS lets it read no thread.
		if (code !== 0 || !threadSection(report, threadId)) return { outcome: "failed", code };
		const seenMs = Math.max(0, (judge.resumedAt ?? Date.now()) - beganAt);
		if (seenMs === 0) {
			judge.missed(Date.now());
			return { outcome: "missed" };
		}
		const text = stallFileText({ report, threadId, silentMs, seenMs });
		return { outcome: "saved", file: saveStall(directory, text, process.pid, new Date()), silentMs, seenMs };
	} finally {
		clearTimeout(deadline);
	}
}

let due = Date.now() + CHECK_MS;
setInterval(() => {
	const now = Date.now();
	const late = now - due;
	due = now + CHECK_MS;
	if (late > Atomics.load(counter, WATCHER_LATE)) Atomics.store(counter, WATCHER_LATE, late);
	Atomics.store(counter, WATCHER_WOKE, now | 0);
	if (!judge.check(now) || sampling) return;
	sampling = true;
	void sample()
		.catch((): StallWatchReply => ({ outcome: "failed", code: null }))
		.then((reply) => parentPort?.postMessage(reply))
		.finally(() => { sampling = false; });
}, CHECK_MS);
