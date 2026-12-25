/**
 * One contender for `run.lock`, run as its own process by `harness-lock.test.ts`:
 *   bun lock-contender.ts <dir> <id> <durationMs>
 * It takes the lock again and again and logs `enter`/`exit` lines (one O_APPEND write each). Now and
 * then it "crashes" while holding: it stops touching the lock and abandons it, sometimes torn.
 * A hold is 2 ms against a 1.5 s stale window (a busy machine freezes a process for half a second), so only an abandoned lock may be taken over.
 */
import "./exit-with-parent";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acquireRunLock, LOCK_FILE, markDev3HostThread } from "../../lock";

// Each contender is a dev3 host of its own.
markDev3HostThread();

const [dir, id, durationMs] = process.argv.slice(2);
const log = (line: string) => appendFileSync(join(dir, "contenders.log"), `${line} ${id}\n`);
const staleMs = 1_500;
const until = Date.now() + Number(durationMs);
let n = 0;
while (Date.now() < until) {
	n += 1;
	const result = acquireRunLock(dir, `${id}-${n}`, { instance: `${id}-${n}`, staleMs });
	if (!result.ok) {
		await Bun.sleep(1);
		continue;
	}
	log("enter");
	if (Math.random() < 0.05) {
		log("crash");
		if (Math.random() < 0.5) writeFileSync(join(dir, LOCK_FILE), '{"pid":');
		continue;
	}
	await Bun.sleep(2);
	log("exit");
	result.lock.release();
}
