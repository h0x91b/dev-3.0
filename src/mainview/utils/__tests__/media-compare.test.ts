import { describe, expect, it } from "vitest";
import type { SharedImage } from "../../../shared/types";
import {
	SYNC_HARD_SEEK_S,
	SYNC_MAX_NUDGE,
	SYNC_NUDGE_STEP,
	compareCandidates,
	compareKind,
	defaultComparePair,
	entryIndexOf,
	followerTarget,
	formatCompareTime,
	isInsideLoop,
	loopAround,
	loopWrap,
	mediaEntries,
	pairedPartner,
	stepWipe,
	syncStep,
	wipeClipPath,
	wipeClipPathA,
	wipeFractionAt,
} from "../media-compare";

function item(id: string, mime: string, extra: Partial<SharedImage> = {}): SharedImage {
	return { id, mime, name: `${id}`, storedPath: `/s/${id}`, originalPath: `/o/${id}`, bytes: 1, createdAt: 0, ...extra };
}

const base = { masterRate: 1, masterPaused: false, followerDuration: 10, followerSeeking: false };

describe("syncStep", () => {
	it("leaves a follower within tolerance alone at the master's rate", () => {
		expect(syncStep({ ...base, masterTime: 3, followerTime: 3.01 })).toEqual({ kind: "none", rate: 1 });
	});

	it("slows a follower that runs ahead and speeds one that lags, never past the nudge cap", () => {
		const ahead = syncStep({ ...base, masterTime: 3, followerTime: 3.1 });
		const behind = syncStep({ ...base, masterTime: 3, followerTime: 2.9 });
		expect(ahead.kind).toBe("none");
		expect(behind.kind).toBe("none");
		if (ahead.kind !== "none" || behind.kind !== "none") return;
		expect(ahead.rate).toBeLessThan(1);
		expect(behind.rate).toBeGreaterThan(1);
		const far = syncStep({ ...base, masterTime: 3, followerTime: 3 + SYNC_HARD_SEEK_S - 0.01 });
		if (far.kind === "none") expect(far.rate).toBeGreaterThanOrEqual(1 - SYNC_MAX_NUDGE);
	});

	it("moves the nudge in whole steps, so small drift changes keep the same speed", () => {
		const rates = [3.02, 3.03, 3.035, 3.04].map((followerTime) => syncStep({ ...base, masterTime: 3, followerTime }));
		for (const action of rates) expect(action).toEqual({ kind: "none", rate: 1 - SYNC_NUDGE_STEP });
		const larger = syncStep({ ...base, masterTime: 3, followerTime: 3.06 });
		expect(larger).toEqual({ kind: "none", rate: 1 - 2 * SYNC_NUDGE_STEP });
	});

	it("scales the nudge with the master's playback speed", () => {
		const action = syncStep({ ...base, masterRate: 2, masterTime: 3, followerTime: 3.1 });
		if (action.kind !== "none") throw new Error("expected a nudge");
		expect(action.rate).toBeGreaterThan(1.8);
		expect(action.rate).toBeLessThan(2);
	});

	it("seeks a playing follower once drift passes the hard threshold", () => {
		expect(syncStep({ ...base, masterTime: 5, followerTime: 4 })).toEqual({ kind: "seek", time: 5, rate: 1 });
	});

	it("puts a paused follower on the master's exact time (frame stepping)", () => {
		expect(syncStep({ ...base, masterPaused: true, masterTime: 2.04, followerTime: 2 })).toEqual({ kind: "seek", time: 2.04, rate: 1 });
		expect(syncStep({ ...base, masterPaused: true, masterTime: 2, followerTime: 2 })).toEqual({ kind: "none", rate: 1 });
	});

	it("does not stack seeks while the follower is still seeking", () => {
		expect(syncStep({ ...base, masterTime: 8, followerTime: 1, followerSeeking: true })).toEqual({ kind: "none", rate: 1 });
	});

	it("holds a shorter follower on its last frame once the master passes its end", () => {
		expect(syncStep({ ...base, masterTime: 12, followerTime: 9.9 })).toEqual({ kind: "hold", time: 10 });
	});

	it("follows the master before the follower's duration is known", () => {
		expect(followerTarget(4, Number.NaN)).toBe(4);
		expect(syncStep({ ...base, followerDuration: Number.NaN, masterTime: 6, followerTime: 0 })).toEqual({ kind: "seek", time: 6, rate: 1 });
	});
});

describe("loop", () => {
	it("centres four seconds on the playhead", () => {
		expect(loopAround(5, 20)).toEqual({ start: 3, end: 7 });
	});

	it("shifts the window inside the clip near either edge", () => {
		expect(loopAround(0.5, 20)).toEqual({ start: 0, end: 4 });
		expect(loopAround(19.5, 20)).toEqual({ start: 16, end: 20 });
	});

	it("loops a clip shorter than the window whole, and refuses an unknown duration", () => {
		expect(loopAround(1, 3)).toEqual({ start: 0, end: 3 });
		expect(loopAround(1, Number.NaN)).toBeNull();
	});

	it("wraps at the out point only", () => {
		const loop = { start: 3, end: 7 };
		expect(loopWrap(6.9, loop)).toBeNull();
		expect(loopWrap(7, loop)).toBe(3);
		expect(loopWrap(9, loop)).toBe(3);
	});

	it("treats a seek outside the range as leaving the loop", () => {
		const loop = { start: 3, end: 7 };
		expect(isInsideLoop(3, loop)).toBe(true);
		expect(isInsideLoop(7.02, loop)).toBe(true);
		expect(isInsideLoop(1, loop)).toBe(false);
		expect(isInsideLoop(12, loop)).toBe(false);
	});
});

describe("formatCompareTime", () => {
	it("prints minutes and seconds to a tenth", () => {
		expect(formatCompareTime(8)).toBe("0:08.0");
		expect(formatCompareTime(65.27)).toBe("1:05.3");
		expect(formatCompareTime(59.96)).toBe("1:00.0");
		expect(formatCompareTime(Number.NaN)).toBe("–:––");
	});
});

describe("wipe", () => {
	const rect = { left: 100, width: 400 };

	it("maps the pointer to a fraction of the stage, clamped to its edges", () => {
		expect(wipeFractionAt(300, rect)).toBe(0.5);
		expect(wipeFractionAt(100, rect)).toBe(0);
		expect(wipeFractionAt(50, rect)).toBe(0);
		expect(wipeFractionAt(900, rect)).toBe(1);
		expect(wipeFractionAt(200, { left: 0, width: 0 })).toBe(0.5);
	});

	it("clips B to the right of the divider", () => {
		expect(wipeClipPath(0.25)).toBe("inset(0 0 0 25%)");
		expect(wipeClipPath(0)).toBe("inset(0 0 0 0%)");
		expect(wipeClipPath(1.5)).toBe("inset(0 0 0 100%)");
	});

	it("clips A's marker layer to the left of the divider, so the two regions meet exactly at it", () => {
		expect(wipeClipPathA(0.25)).toBe("inset(0 75% 0 0)");
		expect(wipeClipPathA(0.64)).toBe("inset(0 36% 0 0)");
		expect(wipeClipPathA(-1)).toBe("inset(0 100% 0 0)");
	});

	it("steps 2% per arrow and 10% with Shift, without leaving the stage", () => {
		expect(stepWipe(0.5, 1, false)).toBe(0.52);
		expect(stepWipe(0.5, -1, true)).toBe(0.4);
		expect(stepWipe(0.99, 1, true)).toBe(1);
		expect(stepWipe(0.01, -1, false)).toBe(0);
	});
});

describe("compare pairing", () => {
	const img1 = item("img1", "image/png");
	const vid1 = item("vid1", "video/mp4");
	const voice = item("voice", "audio/mpeg");
	const vid2 = item("vid2", "video/mp4");
	const gone = item("gone", "video/mp4", { removedAt: 1 });
	const vid3 = item("vid3", "video/webm");
	const media = [img1, vid1, voice, vid2, gone, vid3];

	it("compares only like with like, never audio or a deleted file", () => {
		expect(compareKind(voice)).toBeNull();
		expect(compareKind(gone)).toBeNull();
		expect(compareCandidates(media, vid2).map((m) => m.id)).toEqual(["vid1", "vid3"]);
		expect(compareCandidates(media, img1)).toEqual([]);
		expect(compareCandidates(media, voice)).toEqual([]);
	});

	it("pairs with the nearest earlier version, older one as A", () => {
		expect(defaultComparePair(media, vid3)).toEqual({ a: vid2, b: vid3 });
		expect(defaultComparePair(media, vid2)).toEqual({ a: vid1, b: vid2 });
	});

	it("falls back to the next version when there is no earlier one", () => {
		expect(defaultComparePair(media, vid1)).toEqual({ a: vid1, b: vid2 });
		expect(defaultComparePair(media, img1)).toBeNull();
	});

	it("prefers the --vs partner recorded in either direction", () => {
		const b = { ...vid3, compareWith: "vid1" };
		const list = [img1, vid1, vid2, b];
		expect(pairedPartner(list, vid1)).toBe(b);
		expect(pairedPartner(list, b)).toBe(vid1);
		expect(pairedPartner(list, vid2)).toBeNull();
		expect(defaultComparePair(list, b)).toEqual({ a: vid1, b });
		expect(defaultComparePair(list, vid1)).toEqual({ a: vid1, b });
	});

	it("ignores a recorded partner that was deleted", () => {
		const b = { ...vid3, compareWith: "gone" };
		expect(pairedPartner([gone, vid2, b], b)).toBeNull();
		expect(defaultComparePair([gone, vid2, b], b)).toEqual({ a: vid2, b });
	});
});

describe("mediaEntries", () => {
	const png = (id: string, extra: Partial<SharedImage> = {}) => item(id, "image/png", extra);

	it("folds a --vs pair into one entry at A's place, A first, and leaves the rest alone", () => {
		const one = png("one");
		const a = png("a");
		const b = png("b", { compareWith: "a" });
		const two = png("two");
		const entries = mediaEntries([one, a, b, two]);
		expect(entries).toEqual([{ a: one, b: null }, { a, b }, { a: two, b: null }]);
		expect(entryIndexOf(entries, "b")).toBe(1);
		expect(entryIndexOf(entries, "two")).toBe(2);
		expect(entryIndexOf(entries, "missing")).toBe(-1);
		expect(entryIndexOf(entries, undefined)).toBe(-1);
	});

	it("keeps A as the recorded side even when B comes first in the list", () => {
		const a = png("a");
		const b = png("b", { compareWith: "a" });
		expect(mediaEntries([b, a])).toEqual([{ a, b }]);
	});

	it("splits a pair that can no longer compare: a deleted side, mixed kinds, a missing partner", () => {
		const a = png("a");
		const deleted = png("b", { compareWith: "a", removedAt: 1 });
		expect(mediaEntries([a, deleted])).toHaveLength(2);
		const clip = item("v", "video/mp4", { compareWith: "a" });
		expect(mediaEntries([a, clip])).toHaveLength(2);
		const orphan = png("o", { compareWith: "gone" });
		expect(mediaEntries([orphan])).toEqual([{ a: orphan, b: null }]);
	});
});
