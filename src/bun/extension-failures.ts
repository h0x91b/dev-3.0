import {
	EXTENSION_FAILURE_RECORD_LIMIT,
	clearCurrentExtensionFailure,
	normalizeExtensionFailureReport,
	recordExtensionFailure,
	type ExtensionFailureRecord,
	type ExtensionFailuresSnapshot,
} from "../shared/extension-failures";
import { isValidExtensionId } from "../shared/extensions";

/**
 * Per-extension failure state, in memory only: a failure exists only while a renderer runs the
 * extension, and every reader (Settings, a future `dev3 extension status`) asks the running app.
 * Why no file: `decisions/2026/12/09/extension-failure-channel.md`.
 */
const records = new Map<string, ExtensionFailureRecord>();

export function getExtensionFailures(): ExtensionFailuresSnapshot {
	return Object.fromEntries(records);
}

/** Records one renderer report; a malformed one is ignored. Returns whether anything was recorded. */
export function recordExtensionFailureReport(raw: unknown, now = new Date()): boolean {
	const report = normalizeExtensionFailureReport(raw);
	if (!report) return false;
	const next = recordExtensionFailure(records.get(report.extensionId), report, now);
	// Re-inserted, so the Map's order is least recently failed first.
	records.delete(report.extensionId);
	records.set(report.extensionId, next);
	while (records.size > EXTENSION_FAILURE_RECORD_LIMIT) records.delete(records.keys().next().value!);
	return true;
}

/** A renderer loaded the extension cleanly: its current failure is over, the history stays. Returns whether that changed anything. */
export function markExtensionLoaded(id: string): boolean {
	const record = records.get(id);
	if (!record?.current) return false;
	records.set(id, clearCurrentExtensionFailure(record));
	return true;
}

/** The extension was removed: nothing about it is worth keeping. Returns whether there was a record. */
export function forgetExtensionFailures(id: string): boolean {
	return isValidExtensionId(id) && records.delete(id);
}

export function resetExtensionFailuresForTests(): void {
	records.clear();
}
