import { readFile } from "node:fs/promises";
import { atomicWriteFile } from "./atomic-write";
import { withFileLock } from "./file-lock";
import { DEV3_HOME } from "./paths";

export type AutoHibernateSnoozes = Map<string, { until: number; activityAt: number }>;

// New file: older app versions never read it.
const SNOOZES_FILE = `${DEV3_HOME}/auto-hibernate-snoozes.json`;

export async function loadAutoHibernateSnoozes(): Promise<AutoHibernateSnoozes> {
	const snoozes: AutoHibernateSnoozes = new Map();
	let raw: string;
	try {
		raw = await readFile(SNOOZES_FILE, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return snoozes;
		throw error;
	}
	let entries: unknown;
	try {
		entries = (JSON.parse(raw) as { snoozes?: unknown } | null)?.snoozes;
	} catch {
		// Hand-edited or foreign content only costs the snoozes, never the scheduler.
		return snoozes;
	}
	if (!entries || typeof entries !== "object") return snoozes;
	for (const [id, entry] of Object.entries(entries)) {
		const { until, activityAt } = (entry ?? {}) as { until?: unknown; activityAt?: unknown };
		if (typeof until === "number" && Number.isFinite(until) && typeof activityAt === "number" && Number.isFinite(activityAt)) {
			snoozes.set(id, { until, activityAt });
		}
	}
	return snoozes;
}

export async function saveAutoHibernateSnoozes(snoozes: AutoHibernateSnoozes): Promise<void> {
	await withFileLock(SNOOZES_FILE, async () => {
		await atomicWriteFile(SNOOZES_FILE, JSON.stringify({ snoozes: Object.fromEntries(snoozes) }, null, 2));
	});
}
