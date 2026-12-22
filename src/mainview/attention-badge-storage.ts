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

/** Badges left by the previous run. Anything malformed is dropped. */
export function readAttentionBadges(maxReasons: number): BellMaps {
	const badges: BellMaps = { bellCounts: new Map(), bellReasons: new Map(), questionBells: new Map(), offerBells: new Map() };
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(ATTENTION_BADGES_KEY) ?? "null");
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
		// Unreadable storage or broken JSON: start without badges.
	}
	return badges;
}

/** The badges without what pending offers raised. */
function durableBadges({ bellCounts, bellReasons, offerBells }: BellMaps) {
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
	return { counts, reasons };
}

export function writeAttentionBadges(badges: BellMaps): void {
	const { counts, reasons } = durableBadges(badges);
	try {
		if (counts.size === 0) {
			localStorage.removeItem(ATTENTION_BADGES_KEY);
			return;
		}
		localStorage.setItem(ATTENTION_BADGES_KEY, JSON.stringify({
			version: 1,
			counts: Object.fromEntries(counts),
			reasons: Object.fromEntries(reasons),
			questions: Object.fromEntries(badges.questionBells),
		}));
	} catch {
		// Private mode or full quota: badges just do not survive a restart.
	}
}
