import { isSharedAudio, isSharedModel, isSharedVideo, type SharedImage } from "../../shared/types";

/** How the two versions share the stage: two panes, or one frame split by a divider. */
export type CompareLayout = "side" | "wipe";
export type CompareSide = "a" | "b";

/** Only like compares with like: two videos or two images. Audio, 3D models and deleted files never compare. */
export function compareKind(item: Pick<SharedImage, "mime" | "removedAt">): "video" | "image" | null {
	if (item.removedAt || isSharedAudio(item) || isSharedModel(item)) return null;
	return isSharedVideo(item) ? "video" : "image";
}

/** Every other live item of the same kind — what the B picker offers. */
export function compareCandidates(media: SharedImage[], item: SharedImage): SharedImage[] {
	const kind = compareKind(item);
	if (!kind) return [];
	return media.filter((other) => other.id !== item.id && compareKind(other) === kind);
}

/** The partner `dev3 show-media a --vs b` recorded for this item, in either direction. */
export function pairedPartner(media: SharedImage[], item: SharedImage): SharedImage | null {
	const candidates = compareCandidates(media, item);
	return candidates.find((other) => other.id === item.compareWith || other.compareWith === item.id) ?? null;
}

/** One cell of the viewer's history: a lone item, or a `--vs` pair (`b` set) that counts, steps and opens as one. */
export interface MediaEntry {
	a: SharedImage;
	b: SharedImage | null;
}

/**
 * The history grouped into entries, in history order: a recorded `--vs` pair sits at
 * its first member's place, A first. A pair that can no longer compare (a side deleted,
 * kinds differ) falls apart into two lone entries.
 */
export function mediaEntries(media: SharedImage[]): MediaEntry[] {
	const byId = new Map(media.map((item) => [item.id, item]));
	const partner = new Map<string, SharedImage>();
	for (const b of media) {
		const a = b.compareWith ? byId.get(b.compareWith) : undefined;
		const kind = compareKind(b);
		if (!a || a === b || !kind || compareKind(a) !== kind || partner.has(a.id) || partner.has(b.id)) continue;
		partner.set(a.id, b);
		partner.set(b.id, a);
	}
	const entries: MediaEntry[] = [];
	const placed = new Set<string>();
	for (const item of media) {
		if (placed.has(item.id)) continue;
		const other = partner.get(item.id);
		const entry = !other ? { a: item, b: null } : item.compareWith === other.id ? { a: other, b: item } : { a: item, b: other };
		entries.push(entry);
		placed.add(entry.a.id);
		if (entry.b) placed.add(entry.b.id);
	}
	return entries;
}

/** The entry holding the item with this id, or -1. */
export function entryIndexOf(entries: MediaEntry[], id: string | undefined): number {
	return id === undefined ? -1 : entries.findIndex((entry) => entry.a.id === id || entry.b?.id === id);
}

/**
 * The pair compare mode opens on: the recorded `--vs` partner, else the nearest
 * earlier version, else the nearest later one. A is always the older of the two
 * (history order), so "v1 | v2" reads left to right.
 */
export function defaultComparePair(media: SharedImage[], item: SharedImage): { a: SharedImage; b: SharedImage } | null {
	const candidates = compareCandidates(media, item);
	if (candidates.length === 0) return null;
	const at = media.indexOf(item);
	const partner = pairedPartner(media, item)
		?? [...candidates].reverse().find((other) => media.indexOf(other) < at)
		?? candidates[0];
	return media.indexOf(partner) < at ? { a: partner, b: item } : { a: item, b: partner };
}

/** Drift (s) past which the follower jumps instead of catching up by speed. */
export const SYNC_HARD_SEEK_S = 0.25;
/** Drift (s) small enough to leave alone: under a frame at 60 fps. */
export const SYNC_TOLERANCE_S = 0.015;
/** Largest speed correction applied to the follower, as a fraction of the master's rate. */
export const SYNC_MAX_NUDGE = 0.08;
const SYNC_GAIN = 0.5;
/** Nudges move in whole steps, so the audible follower's speed changes a few times, not every frame. */
export const SYNC_NUDGE_STEP = 0.02;

export interface SyncInput {
	masterTime: number;
	masterRate: number;
	masterPaused: boolean;
	followerTime: number;
	followerDuration: number;
	/** A seek the follower has not finished: issuing another one only restarts it. */
	followerSeeking: boolean;
}

export type SyncAction =
	| { kind: "none"; rate: number }
	| { kind: "seek"; time: number; rate: number }
	| { kind: "hold"; time: number };

/** Where the follower should be for a master playhead: the same second, clamped to its own length. */
export function followerTarget(masterTime: number, followerDuration: number): number {
	const end = Number.isFinite(followerDuration) && followerDuration > 0 ? followerDuration : Number.POSITIVE_INFINITY;
	return Math.min(Math.max(0, masterTime), end);
}

/**
 * One tick of master → follower sync. Paused, the follower lands on the exact
 * frame; playing, a big drift is a seek and a small one a temporary speed
 * nudge, because seeking a playing video stalls it for a decode each time.
 * decisions/2026/12/16/media-compare-master-clock-sync.md
 */
export function syncStep(input: SyncInput): SyncAction {
	const { masterTime, masterRate, masterPaused, followerTime, followerDuration, followerSeeking } = input;
	const target = followerTarget(masterTime, followerDuration);
	const drift = followerTime - target;
	if (Number.isFinite(followerDuration) && followerDuration > 0 && masterTime >= followerDuration) {
		return { kind: "hold", time: followerDuration };
	}
	if (followerSeeking) return { kind: "none", rate: masterRate };
	if (masterPaused) return Math.abs(drift) > 0.001 ? { kind: "seek", time: target, rate: masterRate } : { kind: "none", rate: masterRate };
	if (Math.abs(drift) > SYNC_HARD_SEEK_S) return { kind: "seek", time: target, rate: masterRate };
	if (Math.abs(drift) <= SYNC_TOLERANCE_S) return { kind: "none", rate: masterRate };
	const steps = Math.ceil((Math.abs(drift) * SYNC_GAIN) / SYNC_NUDGE_STEP - 1e-9);
	const nudge = Math.sign(drift) * Math.min(SYNC_MAX_NUDGE, steps * SYNC_NUDGE_STEP);
	return { kind: "none", rate: masterRate * (1 - nudge) };
}

/** Seconds on each side of the playhead a loop covers. */
export const LOOP_HALF_WINDOW_S = 2;

export interface LoopRange {
	start: number;
	end: number;
}

/** In/out points around `center`, shifted to stay inside the clip; a clip shorter than the window loops whole. */
export function loopAround(center: number, duration: number, half = LOOP_HALF_WINDOW_S): LoopRange | null {
	if (!Number.isFinite(duration) || duration <= 0) return null;
	const width = Math.min(duration, half * 2);
	const start = Math.min(Math.max(0, center - half), duration - width);
	return { start, end: start + width };
}

/** Where a playing master jumps back to once it runs past the out point; null to keep playing. */
export function loopWrap(time: number, loop: LoopRange): number | null {
	return time >= loop.end ? loop.start : null;
}

/** A toolbar time to a tenth of a second ("1:05.3"): exact enough to tell two loops apart, short enough to read. */
export function formatCompareTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return "–:––";
	const tenths = Math.round(seconds * 10);
	const minutes = Math.floor(tenths / 600);
	const rest = (tenths % 600) / 10;
	return `${minutes}:${rest.toFixed(1).padStart(4, "0")}`;
}

/** A seek that leaves the range ends the loop: the reviewer moved on. Tolerates the wrap's own landing. */
export function isInsideLoop(time: number, loop: LoopRange): boolean {
	return time >= loop.start - 0.05 && time <= loop.end + 0.05;
}

/** The divider's place for a pointer, as a 0..1 fraction of the stage width. */
export function wipeFractionAt(clientX: number, rect: { left: number; width: number }): number {
	if (!(rect.width > 0)) return 0.5;
	return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
}

/** Arrow keys move the divider 2% (10% with Shift), clamped to the stage. */
export function stepWipe(fraction: number, direction: 1 | -1, big: boolean): number {
	return Math.min(1, Math.max(0, Math.round((fraction + direction * (big ? 0.1 : 0.02)) * 1000) / 1000));
}

/** B's layer is clipped to the right of the divider, so A shows on the left and B on the right. */
export function wipeClipPath(fraction: number): string {
	const left = Math.min(100, Math.max(0, fraction * 100));
	return `inset(0 0 0 ${Number(left.toFixed(3))}%)`;
}

/** A's own region in wipe, left of the divider: where a marker placed on A can land. */
export function wipeClipPathA(fraction: number): string {
	const right = 100 - Math.min(100, Math.max(0, fraction * 100));
	return `inset(0 ${Number(right.toFixed(3))}% 0 0)`;
}
