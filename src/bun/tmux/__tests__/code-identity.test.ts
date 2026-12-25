import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { tmuxBuildKey } from "../code-identity";

const be32 = (value: number) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const le32 = (value: number) => be32(value).reverse();

/** A CodeDirectory blob: only magic, length and hashType (byte 37) matter to the key. */
function codeDirectory(hashType: number, code: string): number[] {
	const body = [...new TextEncoder().encode(code)];
	const blob = [...be32(0xfade0c02), ...be32(0), ...new Array(36).fill(0), ...body];
	blob[37] = hashType;
	blob.splice(4, 4, ...be32(blob.length));
	return blob;
}

/** A CMS blob standing in for the signature, which carries the per-build secure timestamp. */
function cms(timestamp: string): number[] {
	const body = [...new TextEncoder().encode(timestamp)];
	return [...be32(0xfade0b01), ...be32(8 + body.length), ...body];
}

function superBlob(slots: [number, number[]][]): number[] {
	let offset = 12 + slots.length * 8;
	const index: number[] = [];
	const blobs: number[] = [];
	for (const [type, blob] of slots) {
		index.push(...be32(type), ...be32(offset));
		blobs.push(...blob);
		offset += blob.length;
	}
	return [...be32(0xfade0cc0), ...be32(offset), ...be32(slots.length), ...index, ...blobs];
}

/** A thin 64-bit Mach-O with one load command; `signature` null leaves LC_CODE_SIGNATURE out. */
function macho(signature: number[] | null): Uint8Array {
	const text = [...new TextEncoder().encode("__TEXT code pages")];
	const commands = signature ? [...le32(0x1d), ...le32(16), ...le32(0), ...le32(signature.length)] : [];
	const header = [...le32(0xfeedfacf), ...le32(0x0100000c), ...le32(0), ...le32(2), ...le32(signature ? 1 : 0), ...le32(commands.length), ...le32(0), ...le32(0)];
	const dataoff = header.length + commands.length + text.length;
	if (signature) commands.splice(8, 4, ...le32(dataoff));
	return new Uint8Array([...header, ...commands, ...text, ...(signature ?? [])]);
}

const signed = (code: string, timestamp: string) => macho(superBlob([[0, codeDirectory(2, code)], [0x10000, cms(timestamp)]]));
const sha256 = (bytes: number[] | Uint8Array) => createHash("sha256").update(new Uint8Array(bytes)).digest("hex");

describe("tmuxBuildKey", () => {
	// Every release re-signs tmux with a fresh secure timestamp: the file changes, the build does not.
	it("stays the same when only the signature's timestamp differs, though the file's own hash changes", () => {
		const [monday, tuesday] = [signed("tmux 3.6a", "2026-12-18T11:12:46"), signed("tmux 3.6a", "2026-12-18T12:10:50")];
		expect(sha256(monday)).not.toBe(sha256(tuesday));
		expect(tmuxBuildKey(monday)).toBe(tmuxBuildKey(tuesday));
	});

	it("changes when the code changes", () => {
		expect(tmuxBuildKey(signed("tmux 3.6a", "t"))).not.toBe(tmuxBuildKey(signed("tmux 3.7", "t")));
	});
});
