import { SHARED_MODEL_EXTS, type ModelCompanion } from "../model-media";
import type { Task } from "./task";

/** Raster image extensions accepted by `dev3 show-image` (lowercase, no dot).
 * SVG is excluded on purpose — an inline data-URI SVG in the webview is an XSS
 * vector, and screenshots/renders are raster anyway. Shared by the CLI (early
 * validation) and the bun copy path (authoritative check). */
export const SHARED_IMAGE_EXTS: readonly string[] = ["png", "jpg", "jpeg", "gif", "webp", "bmp"];

/** Per-image size cap for `dev3 show-image` (bytes). */
export const MAX_SHARED_IMAGE_BYTES = 25 * 1024 * 1024;

/**
 * Per-file cap for `dev3 show-media` clips and 3D models (bytes; a file of
 * exactly this size passes; a model counts with its side files). They never travel
 * as base64: the viewer streams them over HTTP (`src/bun/shared-media-stream.ts`),
 * so for a clip the cap only bounds disk use. A model is parsed whole in a worker;
 * real ones reach 60 MB, and this leaves room for uncompressed scans.
 */
export const MAX_SHARED_MEDIA_BYTES = 300 * 1024 * 1024;

/** A byte cap as the whole-MiB figure the CLI and the app print ("300 MB"). */
export function formatMediaCap(bytes: number): string {
	return `${Math.floor(bytes / 1024 / 1024)} MB`;
}

/** Exact sizes for a too-large error — rounded MB would print "300 MB, max 300 MB" one byte over. */
export function mediaTooLargeDetail(size: number, cap: number): string {
	return `${size.toLocaleString("en-US")} bytes; max ${formatMediaCap(cap)} = ${cap.toLocaleString("en-US")} bytes`;
}

/** True for a {@link SharedImage} record that holds a `dev3 show-media` video. */
export function isSharedVideo(item: { mime: string }): boolean {
	return item.mime.startsWith("video/");
}

/** True for a {@link SharedImage} record that holds a `dev3 show-media` audio track. */
export function isSharedAudio(item: { mime: string }): boolean {
	return item.mime.startsWith("audio/");
}

/** A `dev3 show-media` clip, video or audio: streamed and played, never read as an image. */
export function isSharedClip(item: { mime: string }): boolean {
	return isSharedVideo(item) || isSharedAudio(item);
}

/** True for a {@link SharedImage} record that holds a 3D model. */
export function isSharedModel(item: { mime: string }): boolean {
	return item.mime.startsWith("model/");
}

/** A clip or a model: large, streamed over HTTP, deletable to free disk. */
export function isStreamedMedia(item: { mime: string }): boolean {
	return isSharedClip(item) || isSharedModel(item);
}

/** Each kind lives in a field of its own, because an older app reads every entry of a field it knows as that kind. */
export const SHARED_MEDIA_LISTS = ["sharedImages", "sharedVideos", "sharedAudio", "sharedModels"] as const;
export type SharedMediaLists = Pick<Task, (typeof SHARED_MEDIA_LISTS)[number]>;

export function sharedMediaListOf(item: { mime: string }): (typeof SHARED_MEDIA_LISTS)[number] {
	return isSharedModel(item) ? "sharedModels" : isSharedAudio(item) ? "sharedAudio" : isSharedVideo(item) ? "sharedVideos" : "sharedImages";
}

/** The change that maps every list the task has. */
export function mapSharedMedia(task: SharedMediaLists, change: (item: SharedImage) => SharedImage): SharedMediaLists {
	const updates: SharedMediaLists = {};
	for (const key of SHARED_MEDIA_LISTS) if (task[key]) updates[key] = task[key].map(change);
	return updates;
}

/** Every file a record owns on disk, the main one first. */
export function sharedMediaFiles(item: Pick<SharedImage, "storedPath" | "companions" | "preview">): string[] {
	return [item.storedPath, ...(item.companions ?? []).map((each) => each.storedPath), ...(item.preview ? [item.preview] : [])];
}

/** A task's shared images, clips and models as one oldest→newest history — what the viewer steps through. */
export function taskSharedMedia(task: SharedMediaLists): SharedImage[] {
	const lists = SHARED_MEDIA_LISTS.flatMap((key) => (task[key]?.length ? [task[key]] : []));
	if (lists.length < 2) return lists[0] ?? [];
	return lists.flat().sort((a, b) => a.createdAt - b.createdAt);
}

/** A clip at or over this size counts as "large": the one threshold disk cleanup reasons about. */
export const LARGE_SHARED_MEDIA_BYTES = 15 * 1024 * 1024;

/** A clip or model whose stored file the user can still delete (not already a tombstone). */
export function isDeletableSharedMedia(item: SharedImage): boolean {
	return isStreamedMedia(item) && !item.removedAt;
}

/** Every deletable, unpinned large clip except the newest one — what "delete older large clips" removes. */
export function olderLargeSharedClips(media: SharedImage[]): SharedImage[] {
	const large = media.filter((item) => isSharedClip(item) && isDeletableSharedMedia(item) && !item.pinnedAt && item.bytes >= LARGE_SHARED_MEDIA_BYTES);
	const newest = large.reduce<SharedImage | null>((best, item) => (!best || item.createdAt > best.createdAt ? item : best), null);
	return large.filter((item) => item !== newest);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Large media expires this long after it was shown, whatever the tiers say (the 60-day prune). */
export const SHARED_MEDIA_MAX_AGE_DAYS = 60;
/** After the first retention run, tasks closed before it lose nothing for this long. */
export const SHARED_MEDIA_ROLLOUT_GRACE_DAYS = 7;

/**
 * After a task is completed or cancelled, how many of its newest large clips survive
 * each window since the close: 15 for a week, 3 until day 30, then 1.
 */
export const SHARED_MEDIA_RETENTION_TIERS: ReadonlyArray<{ fromDays: number; keepNewest: number }> = [
	{ fromDays: 0, keepNewest: 15 },
	{ fromDays: 7, keepNewest: 3 },
	{ fromDays: 30, keepNewest: 1 },
];

const RETENTION_STATUSES = new Set(["completed", "cancelled"]);

export type SharedMediaRetentionReason = "open-task" | "removed" | "pinned" | "small" | "tier" | "age";

/** When automatic cleanup will remove one shared item; `removesAt` null means never. */
export interface SharedMediaRetention {
	id: string;
	removesAt: number | null;
	reason: SharedMediaRetentionReason;
}

/**
 * Retention verdict for every item of a task — pure, so a viewer or a library page can
 * say "removes in N days" without asking the host. Open tasks are never touched;
 * pinned and sub-15 MB items never; a closed task's large clips by rank and age.
 * `retentionStartedAt` (the machine's first retention run) restarts the clock for
 * tasks closed before it and holds every removal for a rollout grace week.
 * decisions/2026/11/24/shared-media-retention-tiers.md
 */
export function sharedMediaRetention(
	task: Pick<Task, "status" | "movedAt" | "updatedAt"> & SharedMediaLists,
	retentionStartedAt?: number,
): SharedMediaRetention[] {
	const media = taskSharedMedia(task);
	const closed = RETENTION_STATUSES.has(task.status);
	const movedAt = Date.parse(task.movedAt ?? task.updatedAt ?? "");
	const graced = retentionStartedAt !== undefined && !(movedAt >= retentionStartedAt);
	const closedAt = graced ? retentionStartedAt : movedAt;
	const notBefore = graced ? retentionStartedAt + SHARED_MEDIA_ROLLOUT_GRACE_DAYS * DAY_MS : Number.NEGATIVE_INFINITY;
	const ranked = media
		.filter((item) => isDeletableSharedMedia(item) && item.bytes >= LARGE_SHARED_MEDIA_BYTES && !item.pinnedAt)
		.sort((a, b) => b.createdAt - a.createdAt);
	const rank = new Map(ranked.map((item, i) => [item.id, i]));
	return media.map((item): SharedMediaRetention => {
		if (item.removedAt) return { id: item.id, removesAt: null, reason: "removed" };
		if (!closed) return { id: item.id, removesAt: null, reason: "open-task" };
		if (item.pinnedAt) return { id: item.id, removesAt: null, reason: "pinned" };
		// An unknown or broken size counts as small: never removed by tier or age.
		if (!(item.bytes >= LARGE_SHARED_MEDIA_BYTES)) return { id: item.id, removesAt: null, reason: "small" };
		const byAge = Math.max(item.createdAt + SHARED_MEDIA_MAX_AGE_DAYS * DAY_MS, notBefore);
		const r = rank.get(item.id);
		if (r === undefined || !Number.isFinite(closedAt)) return { id: item.id, removesAt: byAge, reason: "age" };
		// The first window whose keep-count no longer covers this rank removes it.
		const tier = SHARED_MEDIA_RETENTION_TIERS.find((t) => r >= t.keepNewest);
		const byTier = tier ? Math.max(closedAt + tier.fromDays * DAY_MS, notBefore) : Number.POSITIVE_INFINITY;
		return byTier < byAge ? { id: item.id, removesAt: byTier, reason: "tier" } : { id: item.id, removesAt: byAge, reason: "age" };
	});
}

/** Clip ids automatic cleanup removes now: due by tier or age, and deletable as a clip. */
export function dueSharedMediaIds(task: Parameters<typeof sharedMediaRetention>[0], now: number, retentionStartedAt?: number): string[] {
	const byId = new Map(taskSharedMedia(task).map((item) => [item.id, item]));
	return sharedMediaRetention(task, retentionStartedAt)
		.filter((v) => v.removesAt !== null && v.removesAt <= now && isDeletableSharedMedia(byId.get(v.id)!))
		.map((v) => v.id);
}

/** What a clip deletion did (or, as a dry run, would do). `freeableBytes` is the honest disk gain. */
export interface SharedMediaDeleteSummary {
	count: number;
	bytes: number;
	freeableBytes: number;
	failed: Array<{ id: string; reason: string }>;
	/** Refused and left alone by a `skipRefused` call (shared file, outside this project's pools). */
	skipped: Array<{ id: string; reason: string }>;
}

/** Max images accepted in a single `dev3 show-image` invocation. */
export const MAX_SHARED_IMAGES_PER_CALL = 20;

/** Maximum accepted HTML source size for `dev3 show-artifact` (bytes). */
export const MAX_SHARED_ARTIFACT_HTML_BYTES = 50 * 1024 * 1024;

/**
 * Video extensions `dev3 show-media` and a bundled artifact clip accept (lowercase,
 * no dot). MP4 and WebM only: they are the two containers every engine dev3 renders
 * in — WKWebView, Chromium and mobile Safari — decodes without a plugin or a
 * transcode step. A container is not a codec: the player still reports a track it
 * cannot decode.
 */
export const SHARED_VIDEO_EXTS: readonly string[] = ["mp4", "webm"];

/**
 * Audio extensions `dev3 show-media` and a bundled artifact track accept (lowercase,
 * no dot). All four were measured decoding in WKWebView (macOS 26) and Chromium; WebView2, WebKitGTK
 * and older WebKit are unverified, so the reference asks for an MP3 fallback next
 * to OGG. FLAC, Opus and AAC-in-ADTS stay out: transport would carry them, but
 * playback would depend on the engine.
 */
export const SHARED_AUDIO_EXTS: readonly string[] = ["mp3", "m4a", "wav", "ogg"];

/** Video plus audio: every extension that answers to the media caps below. */
export const SHARED_MEDIA_EXTS: readonly string[] = [...SHARED_VIDEO_EXTS, ...SHARED_AUDIO_EXTS];

/** Everything `dev3 show-media` takes; an artifact bundles only the clips. */
export const SHOW_MEDIA_EXTS: readonly string[] = [...SHARED_MEDIA_EXTS, ...SHARED_MODEL_EXTS];

/** Local asset extensions accepted by `dev3 show-artifact --assets`. */
export const SHARED_ARTIFACT_ASSET_EXTS: readonly string[] = ["css", "js", ...SHARED_IMAGE_EXTS, ...SHARED_MEDIA_EXTS];

/** Maximum local assets accepted by one `dev3 show-artifact --assets` call. */
export const MAX_SHARED_ARTIFACT_ASSETS = 40;

/** Per-file size cap for a local HTML artifact asset (bytes). */
export const MAX_SHARED_ARTIFACT_ASSET_BYTES = 25 * 1024 * 1024;

/** Combined cap for every bundled asset of one artifact (bytes). */
export const MAX_SHARED_ARTIFACT_ASSETS_TOTAL_BYTES = 100 * 1024 * 1024;

/**
 * Per-file cap for a bundled artifact video or audio track (bytes), tighter than
 * the generic asset cap. Every asset reaches the viewer as one base64 data URL
 * inside the composed document, so a clip costs about 1.34× its bytes in the RPC
 * payload and again in the document string — and it is paid on every open, not on
 * first play. 16 MB holds a ~12 s 1080p screen capture with room to spare while
 * keeping the worst-case single clip under ~22 MB of transport.
 */
export const MAX_SHARED_ARTIFACT_MEDIA_BYTES = 16 * 1024 * 1024;

/**
 * Combined cap for all bundled video and audio in one artifact (bytes). Sits below
 * {@link MAX_SHARED_ARTIFACT_MEDIA_BYTES} × the asset count on purpose: five
 * clips of the per-file maximum would be a 100 MB document nobody can open.
 */
export const MAX_SHARED_ARTIFACT_MEDIA_TOTAL_BYTES = 48 * 1024 * 1024;

/**
 * An image an agent surfaced to the human via `dev3 show-image`, bound to a task.
 * The source file is copied into the project's worktree `shared-images/` dir (next
 * to `uploads/`), so the record survives the original (often /tmp) file being
 * removed. Rendered in the {@link https://…|TaskImageViewer} lightbox with a
 * clickable history (newest activated first). Image bytes reach the webview via
 * the `readImageBase64` RPC (works in desktop and browser transports).
 * `dev3 show-media` clips use this same record — videos in `Task.sharedVideos`,
 * audio in `Task.sharedAudio` — and play in the same viewer, streamed via
 * `getSharedMediaUrl`; a `video/*` or `audio/*` {@link SharedImage.mime} marks
 * them ({@link isSharedClip}).
 */
export interface SharedImage {
	id: string;
	/** True until the user opens a viewer containing this image. Absent means read for legacy records. */
	isUnread?: boolean;
	/** Absolute path of the copied file under ~/.dev3.0/worktrees/<slug>/shared-images/. */
	storedPath: string;
	/** The path the agent originally passed (kept for provenance / tooltip). */
	originalPath: string;
	/** Basename of the original file. */
	name: string;
	mime: string;
	bytes: number;
	/** Optional batch caption from `dev3 show-image --caption`. */
	caption?: string;
	/** ms epoch when the image was shared. */
	createdAt: number;
	/** ms epoch when the user deleted the stored file to free disk; the record stays as a tombstone. */
	removedAt?: number;
	/** Estimated bytes the deletion freed: 0 when the stored file looked like an APFS clone of a still-live original. */
	removedBytes?: number;
	/** ms epoch when the user pinned it ("keep"): no automatic cleanup removes a pinned item. */
	pinnedAt?: number;
	/** A dev3 Agent reply showed it inline and dev3 filed it by itself; `dev3 show-image` of the same file clears this. */
	fromReply?: true;
	/** The dev3 Agent chat that showed it (`harnessConversationKey`): a comment on it goes there. */
	conversation?: string;
	/** What the chat calls the bytes it has on screen (`src/shared/reply-media.ts`), to find this copy again. */
	versions?: string[];
	/** A 3D model's side files (`.bin`, `.mtl`, textures), stored beside it; `bytes` counts them too. */
	companions?: ModelCompanion[];
	/** Stored picture of a 3D model, drawn once by the first viewer that opened it. */
	preview?: string;
	/** On the B side of `dev3 show-media a --vs b`: the id of A, so the viewer opens the pair compared. */
	compareWith?: string;
}

/** One file of a `show-image`/`show-media` call, optionally with the `--vs` version it is compared against. */
export interface SharedMediaRequestItem {
	path: string;
	caption?: string;
	vs?: { path: string; caption?: string };
}

/** Why two files cannot be compared, or null when they can: two videos or two images, never audio. */
export function compareMismatch(aExt: string, bExt: string): string | null {
	if (SHARED_MODEL_EXTS.includes(aExt) || SHARED_MODEL_EXTS.includes(bExt)) return "--vs compares two videos or two images, not 3D models";
	const kind = (ext: string) => (SHARED_VIDEO_EXTS.includes(ext) ? "video" : SHARED_AUDIO_EXTS.includes(ext) ? "audio" : "image");
	const a = kind(aExt);
	const b = kind(bExt);
	if (a === "audio" || b === "audio") return "--vs compares two videos or two images, not audio";
	if (a !== b) return `--vs compares like with like: ${a} vs ${b}`;
	return null;
}

/** One local asset copied beside a task-bound HTML artifact. */
export interface SharedArtifactAsset {
	/** Relative path preserved so references in HTML and CSS keep working. */
	name: string;
	storedPath: string;
	originalPath: string;
	mime: string;
	bytes: number;
}

/**
 * One published revision of an artifact. Holds every field that a publish
 * produces; the newest revision is the {@link SharedArtifact} record itself,
 * so this type only ever describes an older one.
 */
export interface SharedArtifactVersion {
	/** 1-based publish number, contiguous and renumbered when records collapse. */
	version: number;
	name: string;
	storedPath: string;
	originalPath: string;
	bytes: number;
	createdAt: number;
	assets: SharedArtifactAsset[];
	bundlePath?: string;
	bundleBytes?: number;
}

/**
 * The task's single Live Artifact: a page that is replaced in place (no versions)
 * plus a state store the page and the agent share (`dev3 live …`). `page` is an
 * ordinary stored artifact record, so every artifact reader renders it unchanged.
 * See `decisions/2026/10/21/live-artifact-per-task.md`.
 */
export interface LiveArtifact {
	page: SharedArtifact;
	/** Bumped on every publish or adopt, so open pages know to reload. */
	pageRev: number;
	createdAt: number;
	updatedAt: number;
}

/**
 * A task-bound HTML artifact surfaced via `dev3 show-artifact`.
 *
 * The stored HTML contains the stable dev3 artifact theme contract. The download
 * folds everything into one standalone HTML, or builds a ZIP of the HTML and its
 * assets on demand when attachments need it (`loadSharedArtifactDownload`).
 * `bundlePath`/`bundleBytes` are only on records written before 2026-11-12, when
 * that ZIP was stored; older app versions download through it, nothing here reads it.
 *
 * Re-publishing the same artifact adds a VERSION instead of a new record: the
 * top-level fields above always describe the newest version, while
 * `previousVersions` keeps the older ones. Records written before versioning
 * carry none of the three optional fields and read as a single version 1.
 * See `src/shared/artifact-versions.ts` for the helpers that project a version.
 */
export interface SharedArtifact {
	id: string;
	/**
	 * Identity a re-publish groups on: `id:<slug>` from `--artifact-id`, else
	 * `title:<normalized title>`. `--new` mints a unique key so nothing attaches.
	 */
	groupKey?: string;
	/** Version number of THIS record — the newest one. Absent means 1. */
	version?: number;
	/**
	 * Older versions, oldest→newest. Trimmed to `MAX_ARTIFACT_VERSIONS`; what the
	 * cap dropped is derived from `version` minus the retained count.
	 */
	previousVersions?: SharedArtifactVersion[];
	/** True until the user opens a viewer containing this artifact. Absent means read for legacy records. */
	isUnread?: boolean;
	kind: "html";
	title: string;
	name: string;
	storedPath: string;
	originalPath: string;
	bytes: number;
	createdAt: number;
	assets: SharedArtifactAsset[];
	bundlePath?: string;
	bundleBytes?: number;
}
