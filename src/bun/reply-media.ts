/**
 * The files a dev3 Agent reply shows (`<media src>` in a ```dev3 block) as part of the task's Media: a copy of what the
 * user saw, filed quietly, once per content. See `decisions/2026/12/26/inline-media-in-the-media-viewer.md`.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { posix } from "node:path";
import { parseFragment } from "parse5";
import type { SharedImage, Task } from "../shared/types";
import { MAX_SHARED_MEDIA_BYTES, SHARED_MEDIA_LISTS, isSharedClip, isSharedModel, isStreamedMedia, mapSharedMedia, sharedMediaListOf, taskSharedMedia } from "../shared/types";
import { isModelPath } from "../shared/model-media";
import { harnessOwnerTaskId } from "../shared/harness-chats";
import { mediaSource } from "../shared/inline-media-source";
import { type ChatImageRef, type ChatImageRequest, chatImageVersion, type ChatMediaRequest, REPLY_CLIPS_AUTO_BYTES, type ReplyMediaRequest, storedReplyMedia } from "../shared/reply-media";
import * as data from "./data";
import { HARNESS_IMAGE_MAX_BYTES, IMAGE_EXT, imageMimeOf, worktreeFile, worktreeMediaPath } from "./harness/worktree-image";
import { createLogger } from "./logger";
import { downloadReplyMedia } from "./reply-media-download";
import { imageExt, newStoredPath, sharedRecord } from "./shared-images";
import { type ModelFiles, readModelFiles, removeStoredMedia, storeModelFiles } from "./shared-models";

const log = createLogger("reply-media");
/** The block's own limits (`inline-blocks/sanitize.ts`): more than this draws nothing. */
const MAX_BLOCK_CHARS = 24_000;
const MAX_BLOCK_MEDIA = 24;
const MAX_ALT = 300;
const MAX_VERSIONS = 20;

const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

/** Names the bytes of a picture. */
export const imageVersion = (bytes: Buffer) => `image:${digest(bytes)}`;

/** Names a clip as it is on disk now, without its path: a clip is too big to hash each time a reply shows it. */
export async function clipVersion(path: string): Promise<string> {
	const { size, mtimeMs } = await stat(path);
	return `clip:${digest(`${path}\0${size}\0${mtimeMs}`).slice(0, 32)}`;
}

/** Names a model with its side files the same way: a texture changed since makes it another model. */
export async function modelVersion(files: ModelFiles): Promise<string> {
	const parts = await Promise.all([files.path, ...files.companions.map((each) => each.path)].map(clipVersion));
	return `model:${digest(parts.join("\0")).slice(0, 32)}`;
}

/** Of one file, or of a model and its side files in a fixed order. */
async function filesDigest(paths: readonly string[]): Promise<string> {
	const hash = createHash("sha256");
	for (const path of paths) for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
	return hash.digest("hex");
}

const inNameOrder = <T extends { name: string }>(sides: readonly T[] = []) => [...sides].sort((a, b) => (a.name < b.name ? -1 : 1));

interface ParsedNode {
	tagName?: string;
	attrs?: { name: string; value: string }[];
	childNodes?: ParsedNode[];
}

const DEV3_FENCE = /^ {0,3}(`{3,})dev3[ \t]*\r?\n([\s\S]*?)^ {0,3}\1`*[ \t]*$/gm;

/** The worktree files the closed ```dev3 blocks of a finished reply show, in order. A web address is not one of them. */
export function replyMediaOf(text: string): ReplyMediaRequest[] {
	const out: ReplyMediaRequest[] = [];
	for (const [, , html] of text.matchAll(DEV3_FENCE)) {
		if (html.length > MAX_BLOCK_CHARS || !html.includes("<media")) continue;
		const found: ReplyMediaRequest[] = [];
		const walk = (nodes: ParsedNode[] = []) => {
			for (const node of nodes) {
				const attr = (name: string) => node.attrs?.find((each) => each.name === name)?.value.trim();
				const src = node.tagName === "media" ? attr("src") : undefined;
				if (src && mediaSource(src).at === "worktree") found.push({ src, ...(attr("alt") ? { alt: attr("alt") } : {}) });
				walk(node.childNodes);
			}
		};
		walk((parseFragment(html) as unknown as ParsedNode).childNodes);
		if (found.length <= MAX_BLOCK_MEDIA) out.push(...found);
	}
	return out;
}

interface Found {
	path: string;
	bytes: number;
	version: string;
	/** A picture, already read: exactly what was hashed is what is stored. */
	picture?: { bytes: Buffer; ext: string };
	model?: ModelFiles;
}

/** A model a reply names, with the side files its own folder holds; null when it is not one, or not in the worktree. */
export async function worktreeModel(worktreePath: string, src: string): Promise<ModelFiles | null> {
	const file = await worktreeFile(worktreePath, src).catch(() => null);
	return file && isModelPath(file.path) ? readModelFiles(file.path).catch(() => null) : null;
}

/** The file as it is now, by the same rules that let the reply show it. */
async function find(worktreePath: string, src: string): Promise<Found | null> {
	if (isModelPath(src.replace(/[?#].*$/, ""))) {
		const model = await worktreeModel(worktreePath, src);
		return model && { path: model.path, bytes: model.bytes, version: await modelVersion(model), model };
	}
	const clip = await worktreeMediaPath(worktreePath, src);
	if (clip) {
		const { size } = await stat(clip);
		return size > MAX_SHARED_MEDIA_BYTES ? null : { path: clip, bytes: size, version: await clipVersion(clip) };
	}
	const file = await worktreeFile(worktreePath, src).catch(() => null);
	if (!file || file.size > HARNESS_IMAGE_MAX_BYTES) return null;
	const bytes = await readFile(file.path);
	const mime = imageMimeOf(bytes);
	return mime ? { path: file.path, bytes: bytes.length, version: imageVersion(bytes), picture: { bytes, ext: IMAGE_EXT[mime] } } : null;
}

const live = (task: Task) => taskSharedMedia(task).filter((item) => !item.removedAt && existsSync(item.storedPath));

type ContentKind = "image" | "clip" | "model";
const contentKind = (item: SharedImage): ContentKind => (isSharedModel(item) ? "model" : isSharedClip(item) ? "clip" : "image");

/** The record that already holds these bytes; only one of the same size is ever read. */
async function sameContent(media: readonly SharedImage[], file: { path: string; bytes: number; kind: ContentKind; sides?: readonly { name: string; path: string }[] }): Promise<SharedImage | undefined> {
	let wanted: string | undefined;
	const sides = inNameOrder(file.sides);
	for (const item of media) {
		const held = inNameOrder(item.companions);
		if (item.bytes !== file.bytes || contentKind(item) !== file.kind || held.map((each) => each.name).join("\0") !== sides.map((each) => each.name).join("\0")) continue;
		wanted ??= await filesDigest([file.path, ...sides.map((each) => each.path)]);
		if (await filesDigest([item.storedPath, ...held.map((each) => each.storedPath)]) === wanted) return item;
	}
	return undefined;
}

const changeRecord = (task: Task, id: string, change: (item: SharedImage) => SharedImage): Partial<Task> => mapSharedMedia(task, (item) => (item.id === id ? change(item) : item));

type Project = Awaited<ReturnType<typeof data.getProject>>;

/** Adds the version a record is also seen as, so the chat finds it again without reading any file. */
async function alsoSeenAs(project: Project, taskId: string, item: SharedImage, ...versions: string[]): Promise<string> {
	const missing = versions.filter((version) => !item.versions?.includes(version));
	if (missing.length) {
		await data.updateTaskWith(project, taskId, (task) => ({ updates: changeRecord(task, item.id, (each) => ({ ...each, versions: [...(each.versions ?? []), ...missing].slice(-MAX_VERSIONS) })), result: null }));
	}
	return item.id;
}

/** Files a stored copy, unless the same version was filed meanwhile: then the copy goes. */
async function file(project: Project, taskId: string, record: SharedImage): Promise<string> {
	const { result } = await data.updateTaskWith(project, taskId, (task) => {
		const media = taskSharedMedia(task);
		const twin = record.versions?.map((version) => storedReplyMedia(media, version)).find(Boolean);
		if (twin) return { updates: {}, result: twin.id };
		// Neighbours of one block keep their order: the history sorts by this time.
		const createdAt = Math.max(record.createdAt, (media[media.length - 1]?.createdAt ?? 0) + 1);
		const key = sharedMediaListOf(record);
		return { updates: { [key]: [...(task[key] ?? []), { ...record, createdAt }] }, result: record.id };
	});
	if (result !== record.id) await removeStoredMedia(record);
	return result;
}

interface Context {
	project: Project;
	taskId: string;
	conversation: string;
	/** Nobody clicked: the reply just ended. */
	auto: boolean;
}

function newRecord({ conversation }: Context, item: { from: string; storedPath: string; ext: string; bytes: number; alt?: string; version?: string }): SharedImage {
	const { isUnread: _quiet, ...record } = sharedRecord(item.from, item.storedPath, item.ext, item.bytes, item.alt?.slice(0, MAX_ALT));
	return { ...record, fromReply: true, conversation, ...(item.version ? { versions: [item.version] } : {}) };
}

async function keepWorktreeFile(context: Context, worktreePath: string, request: ReplyMediaRequest): Promise<string | null> {
	const { project, taskId, auto } = context;
	const media = live(await data.getTask(project, taskId));
	const known = storedReplyMedia(media, request.version);
	if (known) return known.id;
	const found = await find(worktreePath, request.src);
	// Changed since the chat read it: what is on disk now is not what the user is looking at.
	if (!found || (request.version && request.version !== found.version)) return null;
	const filed = storedReplyMedia(media, found.version);
	if (filed) return filed.id;
	const clip = !found.picture;
	const twin = await sameContent(media, { path: found.path, bytes: found.bytes, kind: found.model ? "model" : clip ? "clip" : "image", sides: found.model?.companions });
	if (twin) return alsoSeenAs(project, taskId, twin, found.version);
	if (auto && clip) {
		const held = media.reduce((sum, item) => sum + (item.fromReply && isStreamedMedia(item) ? item.bytes : 0), 0);
		if (held + found.bytes > REPLY_CLIPS_AUTO_BYTES) return null;
	}
	if (found.model) {
		const stored = await storeModelFiles(project, found.model);
		if (await modelVersion(found.model) !== found.version) {
			await removeStoredMedia(stored);
			throw new Error("The model changed while it was copied");
		}
		return file(project, taskId, { ...newRecord(context, { from: found.path, storedPath: stored.storedPath, ext: found.model.ext, bytes: found.bytes, alt: request.alt, version: found.version }), ...(stored.companions && { companions: stored.companions }) });
	}
	const ext = found.picture?.ext ?? imageExt(found.path);
	const storedPath = newStoredPath(project, ext);
	const partial = `${storedPath}.partial`;
	try {
		if (found.picture) await writeFile(partial, found.picture.bytes, { flag: "wx" });
		else {
			await copyFile(found.path, partial);
			// Written to while it was copied: a torn copy is no copy.
			if (await clipVersion(found.path) !== found.version || (await stat(partial)).size !== found.bytes) throw new Error("The file changed while it was copied");
		}
		await rename(partial, storedPath);
	} catch (error) {
		await unlink(partial).catch(() => {});
		throw error;
	}
	return file(project, taskId, newRecord(context, { from: found.path, storedPath, ext, bytes: found.bytes, alt: request.alt, version: found.version }));
}

/** A chat's own picture as the host holds it. `from`: the file it came from, or a name for one that never was a file. */
export interface ChatImage {
	bytes: Buffer;
	from?: string;
}

async function keepChatImage(context: Context, { image, alt }: ChatImageRequest, read: ReadChatImage): Promise<string | null> {
	const { project, taskId } = context;
	const media = live(await data.getTask(project, taskId));
	const name = chatImageVersion(context.conversation, image);
	const known = storedReplyMedia(media, name);
	if (known) return known.id;
	const held = await read(image);
	const mime = held && imageMimeOf(held.bytes);
	if (!held || !mime) return null;
	const { bytes } = held;
	const versions = [imageVersion(bytes), ...(name ? [name] : [])];
	const filed = storedReplyMedia(media, versions[0]);
	if (filed) return alsoSeenAs(project, taskId, filed, ...versions);
	const ext = IMAGE_EXT[mime];
	const storedPath = newStoredPath(project, ext);
	const partial = `${storedPath}.partial`;
	try {
		await writeFile(partial, bytes, { flag: "wx" });
		const twin = await sameContent(media, { path: partial, bytes: bytes.length, kind: "image" });
		if (twin) {
			await unlink(partial);
			return alsoSeenAs(project, taskId, twin, ...versions);
		}
		await rename(partial, storedPath);
	} catch (error) {
		await unlink(partial).catch(() => {});
		throw error;
	}
	return file(project, taskId, { ...newRecord(context, { from: held.from ?? `image-${"index" in image ? image.index + 1 : 1}.${ext}`, storedPath, ext, bytes: bytes.length, alt }), versions });
}

/** Runs only on the user's Expand, for a web file they had loaded in the chat. */
async function keepWebFile(context: Context, url: string, alt: string | undefined): Promise<string> {
	const { project, taskId } = context;
	const partial = `${newStoredPath(project, "web")}.partial`;
	const { ext, bytes } = await downloadReplyMedia(url, partial);
	try {
		const media = live(await data.getTask(project, taskId));
		const twin = await sameContent(media, { path: partial, bytes, kind: Object.values(IMAGE_EXT).includes(ext) ? "image" : "clip" });
		if (twin) {
			await unlink(partial).catch(() => {});
			return twin.id;
		}
		const storedPath = newStoredPath(project, ext);
		await rename(partial, storedPath);
		const { origin, pathname } = new URL(url);
		// The query may carry a signature: it is not kept.
		const record = newRecord(context, { from: `${origin}${pathname}`, storedPath, ext, bytes, alt });
		const name = posix.basename(pathname);
		return await file(project, taskId, { ...record, name: name.includes(".") ? record.name : `${name || "file"}.${ext}` });
	} catch (error) {
		await unlink(partial).catch(() => {});
		throw error;
	}
}

/** One job at a time per task: two replies with the same file must not both find it missing. */
const jobs = new Map<string, Promise<unknown>>();

function inTurn<T>(taskId: string, run: () => Promise<T>): Promise<T> {
	const job = (jobs.get(taskId) ?? Promise.resolve()).then(run, run);
	jobs.set(taskId, job);
	void job.catch(() => {}).then(() => jobs.get(taskId) === job && jobs.delete(taskId));
	return job;
}

/** Reads a chat's own picture; null when the chat has none there any more. */
export type ReadChatImage = (image: ChatImageRef) => Promise<ChatImage | null>;

export interface KeptReplyMedia {
	task: Task;
	/** One per request, in order; null when that file is not there to keep, or not as the chat showed it. */
	ids: (string | null)[];
}

/** Puts what a chat shows in the task's Media and says which record each one is. `taskId` is the chat's key. */
export function keepReplyMedia(ids: { projectId: string; taskId: string }, requests: readonly ChatMediaRequest[], { auto = false, filed, read }: { auto?: boolean; read?: ReadChatImage; /** Told of the task when its Media changed. */ filed?: (task: Task) => void } = {}): Promise<KeptReplyMedia> {
	const taskId = harnessOwnerTaskId(ids.taskId);
	return inTurn(taskId, async () => {
		const project = await data.getProject(ids.projectId);
		const before = await data.getTask(project, taskId);
		const context: Context = { project, taskId, conversation: ids.taskId, auto };
		const kept: (string | null)[] = [];
		for (const request of requests.slice(0, auto ? undefined : MAX_BLOCK_MEDIA)) {
			if ("image" in request) {
				kept.push(await keepChatImage(context, request, read ?? (async () => null)).catch((error) => {
					log.warn("Could not keep a chat's picture", { taskId: taskId.slice(0, 8), auto, of: request.image.of, error: String(error) });
					return null;
				}));
				continue;
			}
			const source = mediaSource(request.src);
			const copied = request.id && live(await data.getTask(project, taskId)).find((item) => item.id === request.id);
			if (copied) {
				kept.push(copied.id);
				continue;
			}
			try {
				if (source.at === "web" && !auto) kept.push(await keepWebFile(context, source.url, request.alt));
				else kept.push(source.at === "worktree" && before.worktreePath ? await keepWorktreeFile(context, before.worktreePath, request) : null);
			} catch (error) {
				log.warn("Could not keep a reply's file", { taskId: taskId.slice(0, 8), auto, web: source.at === "web", error: String(error) });
				kept.push(null);
			}
		}
		const task = await data.getTask(project, taskId);
		if (JSON.stringify(SHARED_MEDIA_LISTS.map((key) => task[key])) !== JSON.stringify(SHARED_MEDIA_LISTS.map((key) => before[key]))) filed?.(task);
		return { task, ids: kept };
	});
}

/** A finished reply's files join the task's Media with no popup, toast, sound or badge. */
export function keepFinishedReply(ids: { projectId: string; taskId: string }, text: string, filed: (task: Task) => void): void {
	const requests = replyMediaOf(text);
	if (requests.length === 0) return;
	keepReplyMedia(ids, requests, { auto: true, filed }).catch((error) => log.warn("Could not keep a reply's files", { taskId: ids.taskId.slice(0, 8), error: String(error) }));
}

/** Pictures an agent just made or asked about join the task's Media the same way. */
export function keepShownImages(ids: { projectId: string; taskId: string }, requests: readonly ChatImageRequest[], read: ReadChatImage, filed: (task: Task) => void): void {
	keepReplyMedia(ids, requests, { auto: true, filed, read }).catch((error) => log.warn("Could not keep a chat's pictures", { taskId: ids.taskId.slice(0, 8), error: String(error) }));
}

/**
 * `dev3 show-image` / `show-media` of a file a reply already put in Media: the old record becomes the new one, so its
 * comments stay and the content appears once. Returns the records to file and the ids they replace.
 */
export async function takeOverReplyMedia(task: Task, incoming: readonly SharedImage[]): Promise<{ records: SharedImage[]; replaced: Set<string> }> {
	const fromReplies = live(task).filter((item) => item.fromReply);
	const replaced = new Set<string>();
	const records: SharedImage[] = [];
	for (const item of incoming) {
		const twin = await sameContent(fromReplies.filter((each) => !replaced.has(each.id)), { path: item.storedPath, bytes: item.bytes, kind: contentKind(item), sides: item.companions?.map((each) => ({ name: each.name, path: each.storedPath })) });
		if (!twin) {
			records.push(item);
			continue;
		}
		replaced.add(twin.id);
		await removeStoredMedia(item);
		const { fromReply: _filed, ...kept } = twin;
		records.push({ ...kept, name: item.name, originalPath: item.originalPath, createdAt: item.createdAt, isUnread: true, ...(item.caption ? { caption: item.caption } : {}) });
	}
	return { records, replaced };
}
