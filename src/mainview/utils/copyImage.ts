import { api } from "../rpc";
import { isRemote } from "./platform";
import { base64ToBlob } from "./downloadBytes";

const PNG_PREFIX = "data:image/png;base64,";

/** Re-encode any browser-decodable image data URL as PNG base64 — the one format every clipboard accepts. */
export async function dataUrlToPngBase64(dataUrl: string): Promise<string> {
	if (dataUrl.startsWith(PNG_PREFIX)) return dataUrl.slice(PNG_PREFIX.length);
	const img = new Image();
	img.src = dataUrl;
	await img.decode();
	const canvas = document.createElement("canvas");
	canvas.width = img.naturalWidth;
	canvas.height = img.naturalHeight;
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("canvas unavailable");
	ctx.drawImage(img, 0, 0);
	const png = canvas.toDataURL("image/png");
	if (!png.startsWith(PNG_PREFIX)) throw new Error("PNG encoding failed");
	return png.slice(PNG_PREFIX.length);
}

/**
 * Desktop writes through the host's native clipboard: WKWebView drops the click
 * gesture across the async PNG step. A remote browser owns its own clipboard, so
 * it gets a ClipboardItem built synchronously around the pending blob.
 */
export async function copyImageDataUrl(dataUrl: string): Promise<void> {
	if (!isRemote()) {
		await api.request.copyImageToClipboard({ pngBase64: await dataUrlToPngBase64(dataUrl) });
		return;
	}
	if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) throw new Error("clipboard unavailable");
	const blob = dataUrlToPngBase64(dataUrl).then((b64) => base64ToBlob(b64, "image/png"));
	await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}
