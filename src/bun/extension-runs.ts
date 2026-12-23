import { isValidExtensionId } from "../shared/extensions";
import type { ExtensionFailureReport } from "../shared/extension-failures";
import { extensionStatusReport, type ExtensionRun, type ExtensionStatusReport } from "../shared/extension-status";
import { getExtensionsOverview } from "./extensions";

/**
 * What windows reported about each version of an extension's code, in memory only, so a late report from a
 * window still running yesterday's code is never read as the state of the code on disk now.
 */
const RUNS_PER_EXTENSION = 4;
const EXTENSION_LIMIT = 200;
const RENDERED_LIMIT = 100;
const CODE_HASH = /^[0-9a-f]{64}$/;

const runs = new Map<string, ExtensionRun[]>();

function runOf(id: unknown, codeHash: unknown): ExtensionRun | null {
	if (typeof id !== "string" || !isValidExtensionId(id) || typeof codeHash !== "string" || !CODE_HASH.test(codeHash)) return null;
	const list = runs.get(id) ?? [];
	const known = list.find((run) => run.codeHash === codeHash);
	if (known) return known;
	const run: ExtensionRun = { codeHash, state: null, failure: null, rendered: [] };
	list.push(run);
	runs.set(id, list.slice(-RUNS_PER_EXTENSION));
	while (runs.size > EXTENSION_LIMIT) runs.delete(runs.keys().next().value!);
	return run;
}

/** A window has the extension's bundle loaded: its plugin runs, or waits for a service it injects. */
export function recordExtensionLoaded(id: unknown, codeHash: unknown, waiting: boolean): void {
	const run = runOf(id, codeHash);
	if (!run) return;
	run.state = waiting ? "waiting" : "running";
	run.failure = null;
	if (waiting) run.rendered = [];
}

export function recordExtensionRendered(id: unknown, codeHash: unknown, itemId: unknown): void {
	const run = runOf(id, codeHash);
	if (!run || typeof itemId !== "string" || !itemId.startsWith(`${id as string}:`) || run.rendered.length >= RENDERED_LIMIT) return;
	if (!run.rendered.includes(itemId)) run.rendered.push(itemId);
}

export function recordExtensionRunFailure(report: ExtensionFailureReport, now = new Date()): void {
	const run = runOf(report.extensionId, report.codeHash);
	if (!run) return;
	const at = now.toISOString();
	// The failure that unloaded it is the cause; whatever a dying plugin reports after it is not.
	if (run.failure?.unloaded && !report.unloaded) return;
	run.failure = { ...report, at, lastAt: at, count: 1 };
}

export function forgetExtensionRuns(id: string): void {
	runs.delete(id);
}

export function getExtensionRuns(id: string): readonly ExtensionRun[] {
	return runs.get(id) ?? [];
}

/** The extensions on disk now, each joined with what windows said about that exact code. */
export async function getExtensionStatus(): Promise<ExtensionStatusReport> {
	return extensionStatusReport(await getExtensionsOverview(), getExtensionRuns);
}

export function resetExtensionRunsForTests(): void {
	runs.clear();
}
