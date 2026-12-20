/** Pixel size read from an image's header, or null for bytes it cannot place. PNG, GIF, WebP and JPEG: what a prompt takes. */
export function imageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const at = (offset: number, text: string) => offset + text.length <= bytes.length && [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0));
	const sized = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
	if (bytes.length >= 24 && bytes[0] === 0x89 && at(1, "PNG") && at(12, "IHDR")) return sized(view.getUint32(16), view.getUint32(20));
	if (bytes.length >= 10 && at(0, "GIF8")) return sized(view.getUint16(6, true), view.getUint16(8, true));
	if (bytes.length >= 30 && at(0, "RIFF") && at(8, "WEBP")) {
		if (at(12, "VP8 ")) return sized(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
		if (at(12, "VP8L")) {
			const bits = view.getUint32(21, true);
			return sized((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
		}
		if (at(12, "VP8X")) return sized(1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)), 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)));
		return null;
	}
	if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return jpegDimensions(bytes, view);
	return null;
}

// Start-of-frame markers carry the size; C4 (huffman), C8 (reserved) and CC (arithmetic tables) do not.
const JPEG_FRAME = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function jpegDimensions(bytes: Uint8Array, view: DataView): { width: number; height: number } | null {
	let offset = 2;
	while (offset + 9 <= bytes.length) {
		if (bytes[offset] !== 0xff) return null;
		const marker = bytes[offset + 1];
		if (marker === 0xff) {
			offset += 1;
			continue;
		}
		if (JPEG_FRAME.has(marker)) {
			const height = view.getUint16(offset + 5);
			const width = view.getUint16(offset + 7);
			return width > 0 && height > 0 ? { width, height } : null;
		}
		offset += 2 + view.getUint16(offset + 2);
	}
	return null;
}

/** A base64 string's decoded length, without decoding it. */
export function base64Bytes(data: string): number {
	const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
	return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

/**
 * The head of a base64 image is enough for a PNG, GIF or WebP header. A camera JPEG with large ICC, XMP or thumbnail
 * segments can push its frame marker past it: that image then shows its byte size without a pixel size.
 */
const HEAD_CHARS = 128 * 1024;

/** Size and pixel size of a base64 image, from its head alone. */
export function base64ImageFacts(data: string): { bytes: number; width?: number; height?: number } {
	const head = data.slice(0, HEAD_CHARS - (HEAD_CHARS % 4));
	const size = imageDimensions(Buffer.from(head, "base64"));
	return { bytes: base64Bytes(data), ...(size ?? {}) };
}
