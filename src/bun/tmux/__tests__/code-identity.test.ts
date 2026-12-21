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
	it("is the CDHash: the truncated SHA-256 of the CodeDirectory, as codesign prints it", () => {
		expect(tmuxBuildKey(signed("tmux 3.6a", "t1"))).toBe(`cd-${sha256(codeDirectory(2, "tmux 3.6a")).slice(0, 40)}`);
	});

	// Every release re-signs tmux with a fresh secure timestamp: the file changes, the build does not.
	it("stays the same when only the signature's timestamp differs, though the file's own hash changes", () => {
		const [monday, tuesday] = [signed("tmux 3.6a", "2026-12-18T11:12:46"), signed("tmux 3.6a", "2026-12-18T12:10:50")];
		expect(sha256(monday)).not.toBe(sha256(tuesday));
		expect(tmuxBuildKey(monday)).toBe(tmuxBuildKey(tuesday));
	});

	it("changes when the code changes", () => {
		expect(tmuxBuildKey(signed("tmux 3.6a", "t"))).not.toBe(tmuxBuildKey(signed("tmux 3.7", "t")));
	});

	it("prefers a SHA-256 alternate CodeDirectory over a SHA-1 primary one", () => {
		const sha256Directory = codeDirectory(2, "sha256 view");
		const bytes = macho(superBlob([[0, codeDirectory(1, "sha1 view")], [0x1000, sha256Directory], [0x10000, cms("t")]]));
		expect(tmuxBuildKey(bytes)).toBe(`cd-${sha256(sha256Directory).slice(0, 40)}`);
	});

	it("joins one CDHash per slice of a universal binary", () => {
		const [arm, intel] = [signed("arm64", "t"), signed("x86_64", "t")];
		const header = [...be32(0xcafebabe), ...be32(2)];
		const entry = (offset: number, size: number) => [...be32(0), ...be32(0), ...be32(offset), ...be32(size), ...be32(0)];
		const armOffset = header.length + 40;
		const fat = new Uint8Array([...header, ...entry(armOffset, arm.length), ...entry(armOffset + arm.length, intel.length), ...arm, ...intel]);
		expect(tmuxBuildKey(fat)).toBe(`${tmuxBuildKey(arm)}-${tmuxBuildKey(intel).slice(3)}`);
	});

	it.each([
		["an unsigned Mach-O", macho(null)],
		["a signature without a CodeDirectory", macho(superBlob([[0x10000, cms("t")]]))],
		["a file that is not a Mach-O", new TextEncoder().encode("#!/bin/sh\necho tmux\n")],
		["a truncated file", new Uint8Array([0xcf, 0xfa])],
	])("falls back to the file's SHA-256 for %s", (_name, bytes) => {
		expect(tmuxBuildKey(bytes)).toBe(`sha-${sha256(bytes).slice(0, 40)}`);
	});
});
