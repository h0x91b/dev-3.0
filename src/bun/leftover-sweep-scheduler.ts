import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { projectDataDir } from "../shared/project-storage";
import { loadProjects } from "./data";
import { sweepLeftovers, sweepMayDelete } from "./leftover-sweep";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";

const log = createLogger("leftover-sweep");

const STARTUP_DELAY_MS = 10 * 60_000;
const INTERVAL_MS = 24 * 60 * 60_000;
let startupTimer: ReturnType<typeof setTimeout> | null = null;
let dailyTimer: ReturnType<typeof setInterval> | null = null;
let running = false;

/** Every project's data folder: those under `~/.dev3.0`, a removed project's too, and those kept inside a project. */
async function dataDirs(): Promise<string[]> {
	const root = join(DEV3_HOME, "data");
	const homes = (await readdir(root).catch(() => [])).map((name) => join(root, name));
	return [...new Set([...homes, ...(await loadProjects()).map((project) => projectDataDir(DEV3_HOME, project))])];
}

async function runOnce(): Promise<void> {
	if (running) return;
	running = true;
	try {
		const rehearse = !(await sweepMayDelete());
		const result = await sweepLeftovers({ dataDirs: await dataDirs(), rehearse });
		if (result.removed || result.kept) log.info(rehearse ? "Listed leftover temporary files; none removed yet" : "Swept leftover temporary files", { ...result });
	} catch (error) {
		log.warn("The sweep of leftover files failed", { error: String((error as NodeJS.ErrnoException).code ?? error) });
	} finally {
		running = false;
	}
}

/** First pass off the startup path, then once a day. */
export function startLeftoverSweepScheduler(): void {
	if (startupTimer || dailyTimer) return;
	startupTimer = setTimeout(() => {
		startupTimer = null;
		void runOnce();
	}, STARTUP_DELAY_MS);
	dailyTimer = setInterval(() => void runOnce(), INTERVAL_MS);
	startupTimer.unref?.();
	dailyTimer.unref?.();
}

export function stopLeftoverSweepScheduler(): void {
	if (startupTimer) clearTimeout(startupTimer);
	if (dailyTimer) clearInterval(dailyTimer);
	startupTimer = null;
	dailyTimer = null;
}
