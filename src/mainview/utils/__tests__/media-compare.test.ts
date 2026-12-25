import { describe, expect, it } from "vitest";
import type { SharedImage } from "../../../shared/types";
import { SYNC_HARD_SEEK_S, SYNC_MAX_NUDGE, compareCandidates, compareKind, defaultComparePair, mediaEntries, syncStep } from "../media-compare";

function item(id: string, mime: string, extra: Partial<SharedImage> = {}): SharedImage {
	return { id, mime, name: `${id}`, storedPath: `/s/${id}`, originalPath: `/o/${id}`, bytes: 1, createdAt: 0, ...extra };
}

const base = { masterRate: 1, masterPaused: false, followerDuration: 10, followerSeeking: false };

describe("syncStep", () => {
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

	it("seeks a playing follower once drift passes the hard threshold", () => {
		expect(syncStep({ ...base, masterTime: 5, followerTime: 4 })).toEqual({ kind: "seek", time: 5, rate: 1 });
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
});

describe("mediaEntries", () => {
	const png = (id: string, extra: Partial<SharedImage> = {}) => item(id, "image/png", extra);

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
