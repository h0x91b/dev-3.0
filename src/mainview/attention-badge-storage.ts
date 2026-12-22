import type { AppState } from "./state";

export const ATTENTION_BADGES_KEY = "dev3-attention-badges";

export type AttentionBadges = Pick<AppState, "bellCounts" | "bellReasons" | "questionBells">;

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
export function readAttentionBadges(maxReasons: number): AttentionBadges {
	const badges: AttentionBadges = { bellCounts: new Map(), bellReasons: new Map(), questionBells: new Map() };
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(ATTENTION_BADGES_KEY) ?? "null");
		if (!isRecord(stored) || stored.v !== 1) return badges;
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

export function writeAttentionBadges({ bellCounts, bellReasons, questionBells }: AttentionBadges): void {
	try {
		if (bellCounts.size === 0) {
			localStorage.removeItem(ATTENTION_BADGES_KEY);
			return;
		}
		localStorage.setItem(ATTENTION_BADGES_KEY, JSON.stringify({
			v: 1,
			counts: Object.fromEntries(bellCounts),
			reasons: Object.fromEntries(bellReasons),
			questions: Object.fromEntries(questionBells),
		}));
	} catch {
		// Private mode or full quota: badges just do not survive a restart.
	}
}
