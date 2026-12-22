import type { BellMaps } from "./state";

export const ATTENTION_BADGES_KEY = "dev3-attention-badges";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
	return Number.isInteger(value) && (value as number) > 0;
}

function isReason(value: unknown): value is string {
	return typeof value === "string" && value !== "";
}

/** The badges in a stored value. Anything malformed is dropped. */
function parseAttentionBadges(raw: string | null, maxReasons: number): BellMaps {
	const badges: BellMaps = { bellCounts: new Map(), bellReasons: new Map(), questionBells: new Map(), offerBells: new Map() };
	try {
		const stored: unknown = JSON.parse(raw ?? "null");
		if (!isRecord(stored) || stored.version !== 1) return badges;
		const { counts, reasons, questions } = stored;
		if (!isRecord(counts) || !isRecord(reasons) || !isRecord(questions)) return badges;
		for (const [taskId, count] of Object.entries(counts)) {
			if (!isCount(count)) continue;
			badges.bellCounts.set(taskId, count);
			const list = reasons[taskId];
			const kept = Array.isArray(list) ? list.filter(isReason).slice(-maxReasons) : [];
			if (kept.length > 0) badges.bellReasons.set(taskId, kept);
			const share = questions[taskId];
			if (isRecord(share) && isCount(share.count) && isReason(share.reason)) {
				badges.questionBells.set(taskId, { count: share.count, reason: share.reason });
			}
		}
	} catch {
		// Broken JSON: start without badges.
	}
	return badges;
}

/** Badges left by the previous run. */
export function readAttentionBadges(maxReasons: number): BellMaps {
	try {
		return parseAttentionBadges(localStorage.getItem(ATTENTION_BADGES_KEY), maxReasons);
	} catch {
		// Unreadable storage: start without badges.
		return parseAttentionBadges(null, maxReasons);
	}
}

/** The badges without what pending offers raised. */
function durableBadges({ bellCounts, bellReasons, questionBells, offerBells }: BellMaps): BellMaps {
	const counts = new Map(bellCounts);
	const reasons = new Map(bellReasons);
	for (const [taskId, offered] of offerBells) {
		const count = (counts.get(taskId) ?? 0) - offered.length;
		const rest = (reasons.get(taskId) ?? []).filter((reason) => !offered.includes(reason));
		if (count > 0) counts.set(taskId, count);
		else counts.delete(taskId);
		if (count > 0 && rest.length > 0) reasons.set(taskId, rest);
		else reasons.delete(taskId);
	}
	return { bellCounts: counts, bellReasons: reasons, questionBells, offerBells: new Map() };
}

function entryOf({ bellCounts, bellReasons, questionBells }: BellMaps, taskId: string): string {
	return JSON.stringify([bellCounts.get(taskId), bellReasons.get(taskId), questionBells.get(taskId)]);
}

function copyEntry<V>(from: Map<string, V>, to: Map<string, V>, taskId: string): void {
	const value = from.get(taskId);
	if (value === undefined) to.delete(taskId);
	else to.set(taskId, value);
}

/**
 * Saves what this window changed since `baseline`, task by task; every other task stays as stored.
 * A task gone from storage comes back only with a new bell here. False when storage failed.
 */
export function writeAttentionBadges(current: BellMaps, baseline: BellMaps): boolean {
	const mine = durableBadges(current);
	const before = durableBadges(baseline);
	const changed = [...new Set([...mine.bellCounts.keys(), ...before.bellCounts.keys()])]
		.filter((taskId) => entryOf(mine, taskId) !== entryOf(before, taskId));
	if (changed.length === 0) return true;
	try {
		const raw = localStorage.getItem(ATTENTION_BADGES_KEY);
		// Stored lists are already capped; an unreadable or other-version value reads as empty.
		const merged = parseAttentionBadges(raw, Number.POSITIVE_INFINITY);
		// Another window took a task down: lowering this window's stale copy must not restore it.
		const saved = changed.filter((taskId) => merged.bellCounts.has(taskId) || (mine.bellCounts.get(taskId) ?? 0) > (before.bellCounts.get(taskId) ?? 0));
		if (saved.length === 0) return true;
		for (const taskId of saved) {
			copyEntry(mine.bellCounts, merged.bellCounts, taskId);
			copyEntry(mine.bellReasons, merged.bellReasons, taskId);
			copyEntry(mine.questionBells, merged.questionBells, taskId);
		}
		const next = merged.bellCounts.size === 0 ? null : JSON.stringify({
			version: 1,
			counts: Object.fromEntries(merged.bellCounts),
			reasons: Object.fromEntries(merged.bellReasons),
			questions: Object.fromEntries(merged.questionBells),
		});
		if (next !== raw) {
			if (next === null) localStorage.removeItem(ATTENTION_BADGES_KEY);
			else localStorage.setItem(ATTENTION_BADGES_KEY, next);
		}
		return true;
	} catch {
		// Private mode or full quota: the next change tries again.
		return false;
	}
}
