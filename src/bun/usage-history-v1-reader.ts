import { readSync } from "node:fs";

const CHUNK_BYTES = 1024 * 1024;
const QUOTE = 0x22, BACKSLASH = 0x5c, COMMA = 0x2c, COLON = 0x3a;
const OPEN_ARRAY = 0x5b, CLOSE_ARRAY = 0x5d, OPEN_OBJECT = 0x7b, CLOSE_OBJECT = 0x7d;

export type HistoryPart = { path: "version"; value: unknown } | { path: string; values: unknown[] };

/**
 * Reads a v1 usage history (hundreds of MB) without ever holding it: yields the
 * top-level `version` and, in pieces, the elements of `<key>: []` and `<key>: { <key>: [] }`.
 * An empty array still yields one empty part. Throws on anything cut short or malformed.
 */
export function* readHistoryV1(fd: number, chunkBytes = CHUNK_BYTES): Generator<HistoryPart> {
	const chunk = Buffer.allocUnsafe(chunkBytes);
	let buf = Buffer.alloc(0);
	let at = 0;
	const stack: number[] = [];
	const keys: string[] = [];
	let inString = false, escaped = false, closed = false;
	// Starts, in `buf`, of the text still needed: the open string, a `version` value, the array elements not yet yielded.
	let stringAt = -1, versionAt = -1, itemsAt = -1, itemsEnd = -1;
	let lastString = "";

	const inItems = () => stack[0] === OPEN_OBJECT &&
		(stack.length === 2 && stack[1] === OPEN_ARRAY || stack.length === 3 && stack[1] === OPEN_OBJECT && stack[2] === OPEN_ARRAY);
	const atKeys = () => stack.length === 1 || stack.length === 2 && stack[1] === OPEN_OBJECT;
	const path = () => keys.slice(0, stack.length - 1).join(".");
	const parseItems = (end: number): unknown[] => JSON.parse(`[${buf.toString("utf8", itemsAt, end)}]`);

	for (;;) {
		const read = readSync(fd, chunk, 0, chunkBytes, null);
		if (read === 0) break;
		const keep = Math.min(...[at, stringAt, versionAt, itemsAt].filter((start) => start >= 0));
		buf = Buffer.concat([buf.subarray(keep), chunk.subarray(0, read)]);
		at -= keep;
		if (stringAt >= 0) stringAt -= keep;
		if (versionAt >= 0) versionAt -= keep;
		if (itemsAt >= 0) itemsAt -= keep;
		itemsEnd = -1;

		for (; at < buf.length; at++) {
			const byte = buf[at];
			if (inString) {
				if (escaped) escaped = false;
				else if (byte === BACKSLASH) escaped = true;
				else if (byte === QUOTE) {
					inString = false;
					if (stringAt >= 0) lastString = JSON.parse(buf.toString("utf8", stringAt, at + 1));
					stringAt = -1;
				}
				continue;
			}
			if (byte === QUOTE) {
				inString = true;
				if (atKeys()) stringAt = at;
			} else if (byte === OPEN_ARRAY || byte === OPEN_OBJECT) {
				if (closed || stack.length === 0 && byte !== OPEN_OBJECT) throw new Error("Invalid usage history");
				stack.push(byte);
				if (byte === OPEN_ARRAY && inItems()) itemsAt = at + 1;
			} else if (byte === CLOSE_ARRAY || byte === CLOSE_OBJECT) {
				if (stack[stack.length - 1] !== byte - 2) throw new Error("Invalid usage history");
				if (inItems()) {
					yield { path: path(), values: parseItems(at) };
					itemsAt = -1;
				}
				if (versionAt >= 0 && stack.length === 1) {
					yield { path: "version", value: JSON.parse(buf.toString("utf8", versionAt, at)) };
					versionAt = -1;
				}
				stack.pop();
				closed = stack.length === 0;
			} else if (byte === COLON && atKeys()) {
				keys[stack.length - 1] = lastString;
				if (stack.length === 1 && lastString === "version") versionAt = at + 1;
			} else if (byte === COMMA) {
				if (inItems()) itemsEnd = at;
				else if (stack.length === 1 && versionAt >= 0) {
					yield { path: "version", value: JSON.parse(buf.toString("utf8", versionAt, at)) };
					versionAt = -1;
				}
			}
		}
		if (itemsAt >= 0 && itemsEnd > itemsAt) {
			yield { path: path(), values: parseItems(itemsEnd) };
			itemsAt = itemsEnd + 1;
		}
	}
	if (!closed) throw new Error("Truncated usage history");
}
