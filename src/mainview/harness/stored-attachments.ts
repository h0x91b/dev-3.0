import type { StoredAttachments, UnsentKey } from "../../shared/unsent-text";
import { loadBlob, rememberBlob, storeBlob } from "../unsent-text";
import { trayImage, type TrayImage } from "./composer-images";
import { type TrayPaste, trayPaste } from "./composer-pastes";

/** What a message carries besides its words. */
export interface Attachments {
	images: TrayImage[];
	pastes: TrayPaste[];
}

export const NO_STORED: StoredAttachments = { images: [], pastes: [] };

/** The attachments' names on disk; what is not there yet goes up first. */
export async function storeAttachments(key: UnsentKey, { images, pastes }: Attachments): Promise<StoredAttachments> {
	return {
		images: await Promise.all(images.map(async (image) => ({ blob: await storeBlob(key, image, image.data), name: image.name, mimeType: image.mimeType, bytes: image.bytes }))),
		pastes: await Promise.all(pastes.map(async (paste) => ({ blob: await storeBlob(key, paste, paste.text) }))),
	};
}

/** Reads them back; `lost`: how many are no longer on disk. */
export async function loadAttachments(key: UnsentKey, stored: StoredAttachments): Promise<Attachments & { lost: number }> {
	const images = await Promise.all(stored.images.map(async ({ blob, name, mimeType, bytes }) => {
		const data = await loadBlob(key, blob);
		if (data === null) return [];
		const image = trayImage({ data, mimeType, name, bytes });
		rememberBlob(image, blob);
		return [image];
	}));
	const pastes = await Promise.all(stored.pastes.map(async ({ blob }) => {
		const text = await loadBlob(key, blob);
		if (text === null) return [];
		const paste = trayPaste(text);
		rememberBlob(paste, blob);
		return [paste];
	}));
	const loaded = { images: images.flat(), pastes: pastes.flat() };
	return { ...loaded, lost: stored.images.length + stored.pastes.length - loaded.images.length - loaded.pastes.length };
}
