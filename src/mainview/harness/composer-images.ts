import { HARNESS_PROMPT_IMAGE_TYPES, type HarnessMessageImage, type HarnessPromptImage, MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGES, MAX_PROMPT_IMAGES_BYTES } from "../../shared/harness-conversation";
import { api } from "../rpc";

/** An image in the composer's tray: what goes to the host, plus what the tray shows. */
export interface TrayImage extends HarnessPromptImage {
	key: string;
	name: string;
	/** Decoded size: the limits count bytes, not base64. */
	bytes: number;
}

/** Why a file stayed out of the tray; the tray says so instead of dropping it silently. */
export type ImageRefusal = "type" | "count" | "size" | "total" | "unreadable";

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

/** Stored images, kept per message for the app's life: a row re-renders without reading the session again. */
const MAX_CACHED = 32;
const cache = new Map<string, Promise<string | null>>();

export function messageImageUrl(projectId: string, taskId: string, entryId: string, index: number): Promise<string | null> {
	const key = `${taskId}/${entryId}/${index}`;
	let url = cache.get(key);
	if (!url) {
		url = api.request.readHarnessMessageImage({ projectId, taskId, entryId, index }).then(
			(answer) => answer.dataUrl,
			() => {
				cache.delete(key);
				return null;
			},
		);
		cache.set(key, url);
		if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
	}
	return url;
}

/** A stored message's images back into tray images, for an edit; an image the session lost is left out. */
export async function trayFromMessage(projectId: string, taskId: string, entryId: string, images: readonly HarnessMessageImage[]): Promise<TrayImage[]> {
	const urls = await Promise.all(images.map((image) => messageImageUrl(projectId, taskId, entryId, image.index)));
	return urls.flatMap((url, position) => {
		const match = url ? /^data:([^;]+);base64,(.*)$/s.exec(url) : null;
		return match ? [{ key: keyOf(), name: `${images[position].index + 1}`, mimeType: match[1], data: match[2], bytes: base64Bytes(match[2]) }] : [];
	});
}

/** The images this window sent per run, so the running turn's prompt row shows them before the session stores it. */
const sentImages = new Map<string, string[]>();
const MAX_SENT_RUNS = 4;

export function rememberSentImages(runId: string, images: readonly HarnessPromptImage[]): void {
	if (!images.length) return;
	sentImages.set(runId, images.map(imageSrc));
	if (sentImages.size > MAX_SENT_RUNS) sentImages.delete(sentImages.keys().next().value as string);
}

export function sentImagesOf(runId: string): string[] | undefined {
	return sentImages.get(runId);
}

/** Tests only. */
export function _resetComposerImages(): void {
	cache.clear();
	sentImages.clear();
}
