import { crc32, inflateRawSync } from "node:zlib";
import { EXTENSION_MANIFEST_FILE, EXTENSION_MAX_ZIP_BYTES } from "../shared/extensions";

// A zip is hostile input. Nothing is written to disk here: the archive is read in memory, any entry that could reach
// outside a target refuses the whole zip, and only the files the manifest names are ever inflated.

/** Entries, junk included: an extension is a manifest and one or two files. */
export const EXTENSION_ZIP_MAX_ENTRIES = 500;
export const EXTENSION_ZIP_MAX_UNPACKED_BYTES = 50 * 1024 * 1024;

export const ZIP_WITHOUT_EXTENSION = `the zip has no ${EXTENSION_MANIFEST_FILE}`;

interface ZipFile {
	name: string;
	method: number;
	crc: number;
	compressedSize: number;
	size: number;
	localOffset: number;
}

export type ZipFileRead = { ok: true; bytes: Buffer } | { ok: false; error: string };

/** The extension inside a zip: its files by their name beside the manifest. */
export interface ExtensionZip {
	read(name: string, maxBytes: number): ZipFileRead;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;
const FLAG_ENCRYPTED = 0x1;
const UNIX_TYPE_MASK = 0o170000;
const UNIX_FILE = 0o100000;
const UNIX_DIRECTORY = 0o040000;

const mb = (bytes: number): string => `${bytes / 1024 / 1024} MB`;

/** What macOS and Windows add on their own; never part of an extension. */
function isJunk(path: string): boolean {
	const parts = path.split("/");
	const file = parts[parts.length - 1];
	return parts[0] === "__MACOSX" || file === ".DS_Store" || file === "Thumbs.db" || file.startsWith("._");
}

/** A path that could land outside the folder it is unpacked into, on any OS. */
function isUnsafePath(name: string): boolean {
	return name === "" || name.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(name) || /^[A-Za-z]:/.test(name)
		|| name.replace(/\/$/, "").split("/").some((part) => part === "" || part === "." || part === "..");
}

function findEnd(zip: Buffer): number {
	const last = zip.length - EOCD_BYTES;
	for (let at = last; at >= Math.max(0, last - MAX_COMMENT_BYTES); at--) {
		if (zip.readUInt32LE(at) === EOCD_SIGNATURE && at + EOCD_BYTES + zip.readUInt16LE(at + 20) === zip.length) return at;
	}
	throw new Error("this is not a zip file");
}

/** The archive's own list of files, folders left out. Throws on anything a plain zip of an extension never has. */
function listFiles(zip: Buffer): ZipFile[] {
	const end = findEnd(zip);
	const count = zip.readUInt16LE(end + 10);
	const directoryBytes = zip.readUInt32LE(end + 12);
	const directoryAt = zip.readUInt32LE(end + 16);
	if (zip.readUInt16LE(end + 4) !== 0 || zip.readUInt16LE(end + 8) !== count || count === 0xffff) throw new Error("the zip uses a format dev3 does not read (split or zip64)");
	if (count > EXTENSION_ZIP_MAX_ENTRIES) throw new Error(`the zip holds more than ${EXTENSION_ZIP_MAX_ENTRIES} files`);
	if (directoryAt + directoryBytes > end) throw new Error("the zip is damaged");
	const files: ZipFile[] = [];
	const seen = new Set<string>();
	let unpacked = 0;
	let at = directoryAt;
	for (let i = 0; i < count; i++) {
		if (at + 46 > end || zip.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new Error("the zip is damaged");
		const nameBytes = zip.readUInt16LE(at + 28);
		const next = at + 46 + nameBytes + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
		if (next > end) throw new Error("the zip is damaged");
		const name = zip.toString("utf8", at + 46, at + 46 + nameBytes);
		if (isUnsafePath(name)) throw new Error(`the zip holds an unsafe path: ${JSON.stringify(name.slice(0, 120))}`);
		// The upper half of the external attributes is the Unix mode; tools that record none leave it 0.
		const type = (zip.readUInt32LE(at + 38) >>> 16) & UNIX_TYPE_MASK;
		if (type !== 0 && type !== UNIX_FILE && type !== UNIX_DIRECTORY) throw new Error(`the zip holds a link or a special file: ${JSON.stringify(name.slice(0, 120))}`);
		if (zip.readUInt16LE(at + 8) & FLAG_ENCRYPTED) throw new Error("the zip is protected with a password");
		const key = name.replace(/\/$/, "").normalize("NFC").toLowerCase();
		if (seen.has(key)) throw new Error(`the zip lists ${JSON.stringify(name.slice(0, 120))} twice`);
		seen.add(key);
		const size = zip.readUInt32LE(at + 24);
		unpacked += size;
		if (unpacked > EXTENSION_ZIP_MAX_UNPACKED_BYTES) throw new Error(`the zip unpacks to more than ${mb(EXTENSION_ZIP_MAX_UNPACKED_BYTES)}`);
		if (!name.endsWith("/")) {
			files.push({ name, method: zip.readUInt16LE(at + 10), crc: zip.readUInt32LE(at + 16), compressedSize: zip.readUInt32LE(at + 20), size, localOffset: zip.readUInt32LE(at + 42) });
		}
		at = next;
	}
	return files;
}

function inflate(zip: Buffer, file: ZipFile, maxBytes: number): Buffer {
	const at = file.localOffset;
	if (at + 30 > zip.length || zip.readUInt32LE(at) !== LOCAL_SIGNATURE) throw new Error("the zip is damaged");
	const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
	const packed = zip.subarray(start, start + file.compressedSize);
	if (packed.length !== file.compressedSize) throw new Error("the zip is damaged");
	if (file.method !== 0 && file.method !== 8) throw new Error("the zip uses a compression dev3 does not read");
	// `maxOutputLength` stops a bomb whose directory lies about its size.
	const bytes = file.method === 0 ? Buffer.from(packed) : inflateRawSync(packed, { maxOutputLength: maxBytes });
	if (bytes.length !== file.size || crc32(bytes) !== file.crc) throw new Error("the zip is damaged");
	return bytes;
}

/** The folder the one manifest sits in: "" for the top of the zip, else `<folder>/`. */
function extensionPrefix(files: ZipFile[]): string {
	const manifests = files.filter((file) => file.name.split("/").pop() === EXTENSION_MANIFEST_FILE);
	if (manifests.length === 0) throw new Error(ZIP_WITHOUT_EXTENSION);
	if (manifests.length > 1) throw new Error("the zip holds more than one extension");
	const prefix = manifests[0].name.slice(0, -EXTENSION_MANIFEST_FILE.length);
	if (prefix === "") return prefix;
	if (prefix.split("/").length > 2 || files.some((file) => !file.name.startsWith(prefix))) {
		throw new Error(`put ${EXTENSION_MANIFEST_FILE} at the top of the zip or in its one folder`);
	}
	return prefix;
}

/** Reads the zip's list and finds its extension. Throws, in words for the user, when it is not a plain zip of one. */
export function openExtensionZip(zip: Buffer): ExtensionZip {
	if (zip.length > EXTENSION_MAX_ZIP_BYTES) throw new Error(`the zip is larger than ${mb(EXTENSION_MAX_ZIP_BYTES)}`);
	const files = listFiles(zip).filter((file) => !isJunk(file.name));
	const prefix = extensionPrefix(files);
	return {
		read(name, maxBytes) {
			const file = files.find((candidate) => candidate.name === prefix + name);
			if (!file) return { ok: false, error: `${name} is missing` };
			if (file.size > maxBytes) return { ok: false, error: `${name} is larger than ${mb(maxBytes)}` };
			try {
				return { ok: true, bytes: inflate(zip, file, maxBytes) };
			} catch (error) {
				return { ok: false, error: error instanceof Error && error.message.startsWith("the zip") ? error.message : "the zip is damaged" };
			}
		},
	};
}
