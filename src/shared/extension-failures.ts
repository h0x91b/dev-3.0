import { isValidExtensionId } from "./extensions";

/**
 * The failure channel for third-party extensions: what the renderer reports, and the per-extension
 * state bun keeps (`decisions/2026/12/09/extension-failure-channel.md`). Pure, shared by both sides.
 *
 * - `load`: the bundle did not import, has no plugin export, or `apply()` threw while it loaded.
 * - `apply`: the plugin's `apply()` threw after load (a plugin injecting `board` starts once a board opens),
 *   or a plugin it started failed to start; only the first unloads the extension.
 * - `render`: one of its slot items threw while rendering.
 * - `callback`: one of its items' callbacks (`when`, `label`, `run`, …) threw or returned nothing usable.
 * - `guard`: dev3 refused something it did: an undeclared or foreign id, an item over a slot's budget.
 */
export const EXTENSION_FAILURE_KINDS = ["load", "apply", "render", "callback", "guard"] as const;
export type ExtensionFailureKind = (typeof EXTENSION_FAILURE_KINDS)[number];

export const EXTENSION_FAILURE_HISTORY_LIMIT = 20;
/** More records than this and the oldest-updated one is dropped: a bound on what a renderer can make bun hold. */
export const EXTENSION_FAILURE_RECORD_LIMIT = 200;
const MESSAGE_LIMIT = 2_000;
const STACK_LIMIT = 8_000;
const NAME_LIMIT = 200;

/** One failure as the renderer saw it. */
export interface ExtensionFailureReport {
	extensionId: string;
	kind: ExtensionFailureKind;
	message: string;
	stack?: string;
	/** The slot an item failure happened in, e.g. `boardViews`. */
	slot?: string;
	/** The failing item's registered id, e.g. `focus-list:focus`. */
	itemId?: string;
	/** `InstalledExtension.codeHash` of the code this window runs. */
	codeHash?: string;
	/** The failure took the extension down; absent when it keeps running without the failed item. */
	unloaded?: true;
}

export interface ExtensionFailureEvent extends ExtensionFailureReport {
	/** ISO time of the first occurrence. */
	at: string;
	/** ISO time of the latest occurrence; equal to `at` unless it repeated. */
	lastAt: string;
	/** How many times it happened in a row: an identical report right after collapses into this. */
	count: number;
}

export interface ExtensionFailureRecord {
	extensionId: string;
	/** The latest failure since the extension last loaded cleanly, or null when it has loaded since. */
	current: ExtensionFailureEvent | null;
	/** Oldest first, at most `EXTENSION_FAILURE_HISTORY_LIMIT` events. */
	history: ExtensionFailureEvent[];
}

/** Every extension that failed since the app started, by id. */
export type ExtensionFailuresSnapshot = Record<string, ExtensionFailureRecord>;

function clip(value: unknown, limit: number): string | undefined {
	if (typeof value !== "string" || value.length === 0) return undefined;
	return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

/** Bun's check of what a renderer (desktop or a remote browser) sent: anything malformed is dropped, long text clipped. */
export function normalizeExtensionFailureReport(raw: unknown): ExtensionFailureReport | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.extensionId !== "string" || !isValidExtensionId(r.extensionId)) return null;
	if (!(EXTENSION_FAILURE_KINDS as readonly unknown[]).includes(r.kind)) return null;
	const report: ExtensionFailureReport = {
		extensionId: r.extensionId,
		kind: r.kind as ExtensionFailureKind,
		message: clip(r.message, MESSAGE_LIMIT) ?? "(no message)",
	};
	const stack = clip(r.stack, STACK_LIMIT);
	const slot = clip(r.slot, NAME_LIMIT);
	const itemId = clip(r.itemId, NAME_LIMIT);
	if (stack) report.stack = stack;
	if (slot) report.slot = slot;
	if (itemId) report.itemId = itemId;
	const codeHash = clip(r.codeHash, NAME_LIMIT);
	if (codeHash) report.codeHash = codeHash;
	if (r.unloaded === true) report.unloaded = true;
	return report;
}

function sameFailure(a: ExtensionFailureReport, b: ExtensionFailureReport): boolean {
	return a.kind === b.kind && a.message === b.message && a.slot === b.slot && a.itemId === b.itemId && a.codeHash === b.codeHash;
}

/** The record after one more failure. A repeat of the latest event bumps its count instead of filling the history. */
export function recordExtensionFailure(record: ExtensionFailureRecord | undefined, report: ExtensionFailureReport, now: Date): ExtensionFailureRecord {
	const at = now.toISOString();
	const history = [...(record?.history ?? [])];
	const last = history[history.length - 1];
	let event: ExtensionFailureEvent;
	if (last && sameFailure(last, report)) {
		event = { ...last, stack: report.stack ?? last.stack, lastAt: at, count: last.count + 1 };
		history[history.length - 1] = event;
	} else {
		event = { ...report, at, lastAt: at, count: 1 };
		history.push(event);
	}
	return { extensionId: report.extensionId, current: event, history: history.slice(-EXTENSION_FAILURE_HISTORY_LIMIT) };
}

/** A clean load clears the current failure; the history stays. */
export function clearCurrentExtensionFailure(record: ExtensionFailureRecord): ExtensionFailureRecord {
	return record.current ? { ...record, current: null } : record;
}
