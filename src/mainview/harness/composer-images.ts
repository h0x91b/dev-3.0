import { HARNESS_PROMPT_IMAGE_TYPES, type HarnessMessageImage, type HarnessPromptImage, MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGES, MAX_PROMPT_IMAGES_BYTES } from "../../shared/harness-conversation";
import { api } from "../rpc";

/** An image in the composer's tray: what goes to the host, plus what the tray shows. */
export interface TrayImage extends HarnessPromptImage {
	key: string;
	name: string;
	/** Decoded size: the limits count bytes, not base64. */
	bytes: number;
}

/** Why a file stayed out of the tray, or an edited message's image is missing; the tray says so instead of dropping it silently. */
export type ImageRefusal = "type" | "count" | "size" | "total" | "unreadable" | "gone";

const ACCEPTED: ReadonlySet<string> = new Set(HARNESS_PROMPT_IMAGE_TYPES);
const MB = 1024 * 1024;
export const IMAGE_LIMITS = { count: MAX_PROMPT_IMAGES, eachMb: MAX_PROMPT_IMAGE_BYTES / MB, totalMb: MAX_PROMPT_IMAGES_BYTES / MB };

let nextKey = 0;
const keyOf = () => `img-${++nextKey}`;

/** Decoded byte length of a base64 string, without decoding it. */
export function base64Bytes(data: string): number {
	const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
	return Math.floor((data.length * 3) / 4) - padding;
}

/** Which files fit after what the tray already holds, in order, and why each other one did not. */
export function admitImages(current: readonly { bytes: number }[], files: readonly { type: string; size: number }[]): { admitted: number[]; refused: ImageRefusal[] } {
	const admitted: number[] = [];
	const refused: ImageRefusal[] = [];
	let count = current.length;
	let total = current.reduce((sum, image) => sum + image.bytes, 0);
	files.forEach((file, index) => {
		const reason: ImageRefusal | null = !ACCEPTED.has(file.type)
			? "type"
			: count >= MAX_PROMPT_IMAGES
				? "count"
				: file.size > MAX_PROMPT_IMAGE_BYTES
					? "size"
					: total + file.size > MAX_PROMPT_IMAGES_BYTES
						? "total"
						: null;
		if (reason) {
			if (!refused.includes(reason)) refused.push(reason);
			return;
		}
		admitted.push(index);
		count += 1;
		total += file.size;
	});
	return { admitted, refused };
}

function readBase64(file: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const url = String(reader.result ?? "");
			const comma = url.indexOf(",");
			if (comma >= 0) resolve(url.slice(comma + 1));
			else reject(new Error("unreadable"));
		};
		reader.onerror = () => reject(reader.error ?? new Error("unreadable"));
		reader.readAsDataURL(file);
	});
}

/** Reads the files that fit into tray images; the refusals name every limit a file hit. */
export async function readImageFiles(current: readonly TrayImage[], files: readonly File[]): Promise<{ images: TrayImage[]; refused: ImageRefusal[] }> {
	const { admitted, refused } = admitImages(current, files);
	const images: TrayImage[] = [];
	for (const index of admitted) {
		const file = files[index];
		try {
			const data = await readBase64(file);
			images.push({ key: keyOf(), name: file.name, data, mimeType: file.type, bytes: base64Bytes(data) });
		} catch {
			if (!refused.includes("unreadable")) refused.push("unreadable");
		}
	}
	return { images, refused };
}

export const imageSrc = (image: HarnessPromptImage): string => `data:${image.mimeType};base64,${image.data}`;

/** Every file dropped, pasted or picked: one that is not a supported image is refused by name, not skipped. */
export function filesOf(list: FileList | null | undefined): File[] {
	return list ? Array.from(list) : [];
}

export function hasFiles(transfer: DataTransfer | null): boolean {
	return !!transfer && Array.from(transfer.types ?? []).includes("Files");
}

/**
 * Stored images, kept per message so a row re-renders without reading the session again. Bounded by size, not
 * count: a few large screenshots must not pin hundreds of MB of base64 for the app's life (review 2693 W3).
 */
export const MAX_CACHED_IMAGE_CHARS = 32 * MB;
const cache = new Map<string, { url: Promise<string | null>; chars: number }>();
let cachedChars = 0;

function trimCache(): void {
	for (const [key, entry] of cache) {
		if (cachedChars <= MAX_CACHED_IMAGE_CHARS) return;
		cache.delete(key);
		cachedChars -= entry.chars;
	}
}

export function messageImageUrl(projectId: string, taskId: string, entryId: string, index: number): Promise<string | null> {
	const key = `${taskId}/${entryId}/${index}`;
	const hit = cache.get(key);
	if (hit) {
		// Most recently used last: the trim drops the oldest first.
		cache.delete(key);
		cache.set(key, hit);
		return hit.url;
	}
	const entry = { url: Promise.resolve<string | null>(null), chars: 0 };
	entry.url = api.request.readHarnessMessageImage({ projectId, taskId, entryId, index }).then(
		(answer) => {
			if (cache.get(key) === entry && answer.dataUrl) {
				entry.chars = answer.dataUrl.length;
				cachedChars += entry.chars;
				trimCache();
			}
			return answer.dataUrl;
		},
		() => {
			if (cache.get(key) === entry) cache.delete(key);
			return null;
		},
	);
	cache.set(key, entry);
	return entry.url;
}

/** Tests only: how much base64 the read cache holds. */
export function _cachedImageChars(): number {
	return cachedChars;
}

/** A stored message's images back into tray images, for an edit, and how many the session no longer has. */
export async function trayFromMessage(projectId: string, taskId: string, entryId: string, images: readonly HarnessMessageImage[]): Promise<{ images: TrayImage[]; lost: number }> {
	const urls = await Promise.all(images.map((image) => messageImageUrl(projectId, taskId, entryId, image.index)));
	const loaded = urls.flatMap((url, position) => {
		const match = url ? /^data:([^;]+);base64,(.*)$/s.exec(url) : null;
		return match ? [{ key: keyOf(), name: `${images[position].index + 1}`, mimeType: match[1], data: match[2], bytes: base64Bytes(match[2]) }] : [];
	});
	return { images: loaded, lost: images.length - loaded.length };
}

/**
 * The images this window sent, per task, so the running turn's prompt row shows them before the session stores
 * them; the view forgets a task's once no run of it is live.
 */
const sentImages = new Map<string, { runId: string; urls: string[] }>();
const MAX_SENT_TASKS = 4;

export function rememberSentImages(taskId: string, runId: string, images: readonly HarnessPromptImage[]): void {
	sentImages.delete(taskId);
	if (!images.length) return;
	sentImages.set(taskId, { runId, urls: images.map(imageSrc) });
	if (sentImages.size > MAX_SENT_TASKS) sentImages.delete(sentImages.keys().next().value as string);
}

export function sentImagesOf(taskId: string, runId: string): string[] | undefined {
	const sent = sentImages.get(taskId);
	return sent?.runId === runId ? sent.urls : undefined;
}

export function forgetSentImages(taskId: string): void {
	sentImages.delete(taskId);
}

/** Tests only: whether a task still holds sent images. */
export function _hasSentImages(taskId: string): boolean {
	return sentImages.has(taskId);
}

/** Tests only. */
export function _resetComposerImages(): void {
	cache.clear();
	cachedChars = 0;
	sentImages.clear();
}
