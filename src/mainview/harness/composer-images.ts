import { HARNESS_PROMPT_IMAGE_TYPES, type HarnessMessageImage, type HarnessPendingSource, type HarnessPromptImage, MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGES, MAX_PROMPT_IMAGES_BYTES } from "../../shared/harness-conversation";
import { api } from "../rpc";
import { type AttachmentRead, boundedReadCache, pendingSourceKey, READ_FAILED, READ_REMOVED, readPending } from "./read-cache";

/** An image in the composer's tray: what goes to the host, plus what the tray shows. */
export interface TrayImage extends HarnessPromptImage {
	key: string;
	name: string;
	/** Decoded size: the limits count bytes, not base64. */
	bytes: number;
}

/**
 * Why something stayed out of the tray, an edited message's attachment is missing, or a draft lost its attachments;
 * the tray says so instead of dropping it silently.
 */
export type TrayRefusal = "type" | "pdf" | "unavailable" | "drawer" | "count" | "size" | "total" | "unreadable" | "gone" | "pasteCount" | "pasteTotal" | "messageTotal" | "cleared";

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

/** A PDF gets its own refusal: it is the file people most often expect to attach. */
const isPdf = (file: { type: string; name?: string }) => file.type === "application/pdf" || /\.pdf$/i.test(file.name ?? "");

/** Which files fit after what the tray already holds, in order, and why each other one did not. */
export function admitImages(current: readonly { bytes: number }[], files: readonly { type: string; size: number; name?: string }[]): { admitted: number[]; refused: TrayRefusal[] } {
	const admitted: number[] = [];
	const refused: TrayRefusal[] = [];
	let count = current.length;
	let total = current.reduce((sum, image) => sum + image.bytes, 0);
	files.forEach((file, index) => {
		const reason: TrayRefusal | null = !ACCEPTED.has(file.type)
			? isPdf(file)
				? "pdf"
				: "type"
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
export async function readImageFiles(current: readonly TrayImage[], files: readonly File[]): Promise<{ images: TrayImage[]; refused: TrayRefusal[] }> {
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

/** Why reads came back empty: the host said gone, or the read itself failed. */
export function missedReads(reads: readonly AttachmentRead[]): TrayRefusal[] {
	return [...(reads.includes(null) || reads.includes(READ_REMOVED) ? ["gone" as const] : []), ...(reads.includes(READ_FAILED) ? ["unreadable" as const] : [])];
}

/** Stored images' data URLs (review 2693 W3). */
export const MAX_CACHED_IMAGE_CHARS = 32 * MB;
const imageReads = boundedReadCache(MAX_CACHED_IMAGE_CHARS);

const pictureOf = (answer: { dataUrl: string | null; removed?: true }) => (answer.removed ? READ_REMOVED : answer.dataUrl);

export function messageImageUrl(projectId: string, taskId: string, entryId: string, index: number): Promise<AttachmentRead> {
	return imageReads.read(`${taskId}/${entryId}/${index}`, () => api.request.readHarnessMessageImage({ projectId, taskId, entryId, index }).then(pictureOf));
}

/** A generated original, from dev3's media library. */
export function generatedImageUrl(imageId: string): Promise<AttachmentRead> {
	return imageReads.read(`generated/${imageId}`, () => api.request.readHarnessGeneratedImage({ imageId }).then((answer) => answer.dataUrl));
}

/** What a question showed as its option `index`. */
export function questionPictureUrl(projectId: string, taskId: string, questionId: string, index: number): Promise<AttachmentRead> {
	return imageReads.read(`${taskId}/question/${questionId}/${index}`, () => api.request.readHarnessQuestionPicture({ projectId, taskId, questionId, index }).then(pictureOf));
}

/** An image on a message the session has not stored yet (a steer, a queued message, the running prompt). */
export function pendingImageUrl(projectId: string, taskId: string, source: HarnessPendingSource, index: number): Promise<AttachmentRead> {
	return readPending(imageReads, `${taskId}/${pendingSourceKey(source)}/${index}`, () =>
		api.request.readHarnessPendingAttachment({ projectId, taskId, source, kind: "image", index }).then((answer) => answer.value),
	);
}

/** Tests only: how much base64 the read cache holds. */
export function _cachedImageChars(): number {
	return imageReads.chars();
}

/** A stored message's images back into tray images, for an edit, and the reads that came back empty. */
export async function trayFromMessage(projectId: string, taskId: string, entryId: string, images: readonly HarnessMessageImage[]): Promise<{ images: TrayImage[]; reads: AttachmentRead[] }> {
	const urls = await Promise.all(images.map((image) => messageImageUrl(projectId, taskId, entryId, image.index)));
	const loaded = urls.flatMap((url, position) => {
		const match = typeof url === "string" ? /^data:([^;]+);base64,(.*)$/s.exec(url) : null;
		return match ? [{ key: keyOf(), name: `${images[position].index + 1}`, mimeType: match[1], data: match[2], bytes: base64Bytes(match[2]) }] : [];
	});
	return { images: loaded, reads: urls };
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
	imageReads.clear();
	sentImages.clear();
}
