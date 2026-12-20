/**
 * A stable identity for a tmux build: its code-signing CDHash, the hash `codesign -dv` prints.
 * Every release re-signs tmux with a fresh secure timestamp, so the file's own sha256 changes on
 * each build while the CodeDirectory, and with it the CDHash, stays put for identical code.
 * See decisions/2026/12/18/tmux-server-runs-from-a-cdhash-keyed-clone.md.
 */
import { createHash } from "node:crypto";

const MH_MAGIC_64 = 0xfeedfacf;
const MH_MAGIC = 0xfeedface;
const FAT_MAGIC = 0xcafebabe;
const LC_CODE_SIGNATURE = 0x1d;
const CSMAGIC_EMBEDDED_SIGNATURE = 0xfade0cc0;
const CSMAGIC_CODEDIRECTORY = 0xfade0c02;
const CSSLOT_CODEDIRECTORY = 0;
const CSSLOT_ALTERNATE_CODEDIRECTORIES = 0x1000;
const CS_HASHTYPE_SHA1 = 1;
const CS_HASHTYPE_SHA256 = 2;
const CDHASH_LENGTH = 20;

/**
 * `cd-<cdhash>` for a signed Mach-O (one per architecture, joined, for a universal binary), or
 * `sha-<sha256>` when any slice carries no signature, so an unsigned dev build still gets a key.
 */
export function tmuxBuildKey(bytes: Uint8Array): string {
	const hashes = machoSlices(bytes)?.map(sliceCdHash);
	if (hashes?.length && hashes.every((hash): hash is string => hash !== null)) return `cd-${hashes.join("-")}`;
	return `sha-${createHash("sha256").update(bytes).digest("hex").slice(0, CDHASH_LENGTH * 2)}`;
}

function machoSlices(bytes: Uint8Array): Uint8Array[] | null {
	if (bytes.length < 8) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint32(0, false) !== FAT_MAGIC) return [bytes];
	const count = view.getUint32(4, false);
	const slices: Uint8Array[] = [];
	for (let i = 0; i < count; i++) {
		const entry = 8 + i * 20;
		if (entry + 20 > bytes.length) return null;
		const [offset, size] = [view.getUint32(entry + 8, false), view.getUint32(entry + 12, false)];
		if (offset + size > bytes.length) return null;
		slices.push(bytes.subarray(offset, offset + size));
	}
	return slices;
}

/** The CDHash of one thin Mach-O, preferring a SHA-256 CodeDirectory as codesign does; null when unsigned or malformed. */
function sliceCdHash(slice: Uint8Array): string | null {
	const signature = codeSignature(slice);
	if (!signature) return null;
	const view = new DataView(signature.buffer, signature.byteOffset, signature.byteLength);
	if (signature.length < 12 || view.getUint32(0, false) !== CSMAGIC_EMBEDDED_SIGNATURE) return null;
	const directories: { blob: Uint8Array; hashType: number }[] = [];
	const count = view.getUint32(8, false);
	for (let i = 0; i < count; i++) {
		const entry = 12 + i * 8;
		if (entry + 8 > signature.length) return null;
		const [type, offset] = [view.getUint32(entry, false), view.getUint32(entry + 4, false)];
		const isDirectory = type === CSSLOT_CODEDIRECTORY || (type >= CSSLOT_ALTERNATE_CODEDIRECTORIES && type < CSSLOT_ALTERNATE_CODEDIRECTORIES + 5);
		if (!isDirectory || offset + 38 > signature.length || view.getUint32(offset, false) !== CSMAGIC_CODEDIRECTORY) continue;
		const length = view.getUint32(offset + 4, false);
		if (offset + length > signature.length) return null;
		directories.push({ blob: signature.subarray(offset, offset + length), hashType: signature[offset + 37] });
	}
	const best = directories.find((d) => d.hashType === CS_HASHTYPE_SHA256) ?? directories.find((d) => d.hashType === CS_HASHTYPE_SHA1);
	if (!best) return null;
	const algorithm = best.hashType === CS_HASHTYPE_SHA256 ? "sha256" : "sha1";
	return createHash(algorithm).update(best.blob).digest("hex").slice(0, CDHASH_LENGTH * 2);
}

/** The bytes LC_CODE_SIGNATURE points at; null without one. */
function codeSignature(slice: Uint8Array): Uint8Array | null {
	if (slice.length < 28) return null;
	const view = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
	const magic = view.getUint32(0, true);
	if (magic !== MH_MAGIC_64 && magic !== MH_MAGIC) return null;
	const ncmds = view.getUint32(16, true);
	let cursor = magic === MH_MAGIC_64 ? 32 : 28;
	for (let i = 0; i < ncmds && cursor + 8 <= slice.length; i++) {
		const [cmd, size] = [view.getUint32(cursor, true), view.getUint32(cursor + 4, true)];
		if (size < 8) return null;
		if (cmd === LC_CODE_SIGNATURE && cursor + 16 <= slice.length) {
			const [offset, length] = [view.getUint32(cursor + 8, true), view.getUint32(cursor + 12, true)];
			return offset + length <= slice.length ? slice.subarray(offset, offset + length) : null;
		}
		cursor += size;
	}
	return null;
}
