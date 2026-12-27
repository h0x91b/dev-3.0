/**
 * 3D models in a task's Media: what a model file brings along, and its stored copy.
 *
 * A model may come from anywhere, so its references are data, not instructions: a side file is taken only from the
 * model's own folder (real paths, links resolved), only of a type a model needs, and a web address is never followed.
 * See `decisions/2026/12/27/3d-models-in-the-media-viewer.md`.
 */
import { mkdirSync } from "node:fs";
import { copyFile, mkdir, open, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { MAX_MODEL_COMPANIONS, SHARED_MODEL_EXTS, type ModelCompanion, isModelCompanionPath, isModelPath, modelExt } from "../shared/model-media";
import type { SharedImage } from "../shared/types";
import { MAX_SHARED_MEDIA_BYTES, mediaTooLargeDetail, sharedMediaFiles } from "../shared/types";
import type { StorageProject } from "../shared/project-storage";
import { SharedImageError, checkSharedClip, checkSource, newStoredPath, sanitizeName, saveSharedClip, sharedImagesDir, sharedRecord } from "./shared-images";
import { dropEmptyModelFolder } from "./shared-media-delete";

const CHUNK = 1024 * 1024;
/** A reference split over two chunks is still seen whole. */
const OVERLAP = 2048;
/** `mtllib` stands at the top of an OBJ; the rest is numbers. */
const OBJ_HEAD_BYTES = 1024 * 1024;
/** Folders beside a model where exporters put its textures. */
const TEXTURE_FOLDERS = ["textures", "Textures", "texture", "maps", "images", "tex"];

const IMAGE_NAME = "\\.(?:png|jpe?g|webp|avif|bmp|gif|tga|ktx2)";
const FBX_REFERENCE = new RegExp(`[^\\x00-\\x1f"<>|*?]{1,512}${IMAGE_NAME}(?![A-Za-z0-9])`, "gi");
const DAE_REFERENCE = new RegExp(`>\\s*([^<>]{1,1024}${IMAGE_NAME})\\s*<`, "gi");
const GLTF_REFERENCE = /"uri"\s*:\s*("(?!data:)(?:[^"\\]|\\.){1,1024}")/g;

export interface ModelFiles {
	/** The model itself, as named. */
	path: string;
	ext: string;
	/** The model and its side files together. */
	bytes: number;
	companions: { name: string; path: string; bytes: number }[];
}

async function* chunks(path: string, from: number, to: number): AsyncGenerator<string> {
	const file = await open(path, "r");
	try {
		const buffer = Buffer.alloc(CHUNK + OVERLAP);
		let kept = 0;
		for (let at = from; at < to; ) {
			const { bytesRead } = await file.read(buffer, kept, Math.min(CHUNK, to - at), at);
			if (bytesRead === 0) return;
			at += bytesRead;
			const filled = kept + bytesRead;
			yield buffer.toString("latin1", 0, filled);
			kept = Math.min(OVERLAP, filled);
			buffer.copy(buffer, 0, filled - kept, filled);
		}
	} finally {
		await file.close();
	}
}

const utf8 = (latin1: string) => Buffer.from(latin1, "latin1").toString("utf8");

function decoded(uri: string): string {
	try {
		return decodeURIComponent(uri);
	} catch {
		return uri;
	}
}

/** `map_Kd -s 1 1 1 -bm 0.5 my wood.png` → `my wood.png` */
function mtlFile(line: string): string {
	let rest = line.trim();
	while (rest.startsWith("-")) {
		const next = rest.replace(/^-\w+(?:\s+(?:-?[\d.]+(?:e-?\d+)?|on|off|[rgbmlz]|sphere|cube_\w+))*\s+/i, "");
		if (next === rest) break;
		rest = next;
	}
	return rest;
}

async function referencesOf(path: string, ext: string, size: number): Promise<string[]> {
	const found = new Set<string>();
	const scan = async (pattern: RegExp, to: number, read: (match: RegExpMatchArray) => string, from = 0) => {
		for await (const text of chunks(path, from, to)) for (const match of text.matchAll(pattern)) found.add(read(match));
	};
	if (ext === "gltf" || ext === "glb") {
		let to = size;
		if (ext === "glb") {
			for await (const head of chunks(path, 0, Math.min(size, 20))) to = Math.min(size, 20 + Buffer.from(head, "latin1").readUInt32LE(12));
		}
		await scan(GLTF_REFERENCE, to, (match) => {
			try {
				return decoded(JSON.parse(utf8(match[1])) as string);
			} catch {
				return "";
			}
		});
	} else if (ext === "obj") await scan(/^[ \t]*mtllib[ \t]+([^\r\n]+)/gm, Math.min(size, OBJ_HEAD_BYTES), (match) => utf8(match[1]).trim());
	else if (ext === "mtl") await scan(/^[ \t]*(?:map_\w+|bump|norm|disp|refl|decal)[ \t]+([^\r\n]+)/gim, size, (match) => mtlFile(utf8(match[1])));
	else if (ext === "fbx") await scan(FBX_REFERENCE, size, (match) => utf8(match[0]).trim());
	else if (ext === "dae") await scan(DAE_REFERENCE, size, (match) => decoded(utf8(match[1])));
	found.delete("");
	return [...found];
}

function inside(folder: string, path: string): boolean {
	const rel = relative(folder, path);
	return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** The file a reference means, looked for only in the model's own folder; null when it is not there. */
async function sideFile(folder: string, stem: string, reference: string): Promise<{ name: string; path: string; bytes: number } | null> {
	if (reference.includes("\0") || /^(?:https?|data|ftp|blob|javascript):/i.test(reference)) return null;
	const plain = reference.replace(/^file:\/+/i, "/").replaceAll("\\", "/");
	const base = plain.slice(plain.lastIndexOf("/") + 1);
	if (!base || !isModelCompanionPath(base)) return null;
	const absolute = plain.startsWith("/") || /^[a-z]:/i.test(plain);
	const tries = [...(absolute ? [] : [plain]), base, ...[...TEXTURE_FOLDERS, `${stem}.fbm`].map((dir) => `${dir}/${base}`)];
	for (const each of tries) {
		const wanted = resolve(folder, each);
		if (!inside(folder, wanted)) continue;
		try {
			const real = await realpath(wanted);
			if (!inside(folder, real) || !isModelCompanionPath(real)) continue;
			const info = await stat(real);
			if (info.isFile()) return { name: relative(folder, wanted).split(sep).join("/"), path: real, bytes: info.size };
		} catch {
			// Not there: try the next place.
		}
	}
	return null;
}

/** The first bytes say what the file is, so a renamed file is refused here and not as an empty stage. */
async function hasModelSignature(path: string, ext: string, size: number): Promise<boolean> {
	let head = "";
	for await (const text of chunks(path, 0, Math.min(size, 64 * 1024))) head += text;
	switch (ext) {
		case "glb": return head.startsWith("glTF") && size >= 20;
		case "gltf": return /^(?:\u00ef\u00bb\u00bf)?\s*\{/.test(head);
		case "fbx": return head.startsWith("Kaydara FBX Binary") || head.includes("FBXHeaderExtension") || head.trimStart().startsWith("; FBX");
		case "stl": return /^\s*solid\b/.test(head) || (size >= 84 && Buffer.from(head.slice(80, 84), "latin1").readUInt32LE(0) * 50 + 84 <= size);
		case "ply": return head.startsWith("ply");
		case "usdz":
		case "3mf": return head.startsWith("PK\x03\x04");
		case "dae": return head.includes("<COLLADA");
		case "obj": return !head.includes("\0") && /^[ \t]*(?:v|vt|vn|f|o|g|mtllib|usemtl)[ \t]/m.test(head);
		default: return false;
	}
}

/** The model at `path` with the side files it names; throws {@link SharedImageError} when it cannot be shown. */
export async function readModelFiles(path: string): Promise<ModelFiles> {
	const { size } = checkSource(path);
	const ext = modelExt(path);
	if (!isModelPath(path)) throw new SharedImageError(`Unsupported 3D model type "${ext || "(none)"}" (use ${SHARED_MODEL_EXTS.join("/")}): ${path}`);
	if (size > MAX_SHARED_MEDIA_BYTES) throw tooLarge(path, size);
	if (!(await hasModelSignature(path, ext, size))) throw new SharedImageError(`Not a real ${ext.toUpperCase()} file: ${path}`);
	const folder = await realpath(dirname(path));
	const stem = basename(path).replace(/\.[^.]+$/, "");
	const companions = new Map<string, ModelFiles["companions"][number]>();
	const queue = await referencesOf(path, ext, size);
	for (let i = 0; i < queue.length && companions.size < MAX_MODEL_COMPANIONS; i++) {
		const side = await sideFile(folder, stem, queue[i]);
		if (!side || companions.has(side.name)) continue;
		companions.set(side.name, side);
		if (modelExt(side.path) === "mtl") queue.push(...(await referencesOf(side.path, "mtl", side.bytes)));
	}
	const list = [...companions.values()];
	const bytes = list.reduce((sum, each) => sum + each.bytes, size);
	if (bytes > MAX_SHARED_MEDIA_BYTES) throw tooLarge(path, bytes);
	return { path, ext, bytes, companions: list };
}

function tooLarge(path: string, bytes: number): SharedImageError {
	return new SharedImageError(`3D model too large with its textures (${mediaTooLargeDetail(bytes, MAX_SHARED_MEDIA_BYTES)}): ${path}. Decimate it or compress its textures.`);
}

async function copyExactly(from: string, to: string, bytes: number): Promise<void> {
	await copyFile(from, `${to}.partial`);
	try {
		const copied = (await stat(`${to}.partial`)).size;
		if (copied !== bytes) throw new Error(`copied ${copied} of ${bytes} bytes`);
		await rename(`${to}.partial`, to);
	} catch (error) {
		await unlink(`${to}.partial`).catch(() => {});
		throw error;
	}
}

/** Copies the model: alone into the pool, or with its side files into a folder that keeps their layout. */
export async function storeModelFiles(project: StorageProject, files: ModelFiles): Promise<{ storedPath: string; companions?: ModelCompanion[] }> {
	const own = files.bytes - files.companions.reduce((sum, each) => sum + each.bytes, 0);
	const flat = newStoredPath(project, files.ext);
	if (files.companions.length === 0) {
		await copyExactly(files.path, flat, own);
		return { storedPath: flat };
	}
	const folder = join(sharedImagesDir(project), basename(flat).replace(/^shared-/, "model-").replace(/\.[^.]+$/, ""));
	const storedPath = join(folder, sanitizeName(basename(files.path)) || `model.${files.ext}`);
	const companions = files.companions.map((each) => ({ name: each.name, storedPath: join(folder, each.name), bytes: each.bytes }));
	try {
		mkdirSync(folder);
		await copyExactly(files.path, storedPath, own);
		for (const [i, each] of companions.entries()) {
			await mkdir(dirname(each.storedPath), { recursive: true });
			await copyExactly(files.companions[i].path, each.storedPath, each.bytes);
		}
	} catch (error) {
		await removeStoredMedia({ storedPath, companions });
		throw error;
	}
	return { storedPath, companions };
}

/** Takes back a copy no record points at. */
export async function removeStoredMedia(item: Pick<SharedImage, "storedPath" | "companions" | "preview">): Promise<void> {
	const files = sharedMediaFiles(item);
	for (const file of files) await unlink(file).catch(() => {});
	dropEmptyModelFolder({ files });
}

/** `dev3 show-media` of a model: the twin of `saveSharedClip`. */
export async function saveSharedModel(project: StorageProject, sourcePath: string, caption?: string): Promise<SharedImage> {
	const files = await readModelFiles(sourcePath);
	const stored = await storeModelFiles(project, files);
	return { ...sharedRecord(sourcePath, stored.storedPath, files.ext, files.bytes, caption), ...(stored.companions && { companions: stored.companions }) };
}

/** `dev3 show-media`: validates every file before copying any, and removes the earlier copies if a later one fails. */
export async function saveShownMedia(project: StorageProject, items: { path: string; caption?: string }[]): Promise<SharedImage[]> {
	for (const it of items) {
		if (modelExt(it.path) === "blend") throw new SharedImageError(`Blender files cannot be shown: export ${it.path} as GLB and show that.`);
		if (isModelPath(it.path)) await readModelFiles(it.path);
		else checkSharedClip(it.path);
	}
	const saved: SharedImage[] = [];
	try {
		for (const it of items) saved.push(await (isModelPath(it.path) ? saveSharedModel : saveSharedClip)(project, it.path, it.caption));
	} catch (err) {
		await Promise.all(saved.map(removeStoredMedia));
		throw err;
	}
	return saved;
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_PREVIEW_BYTES = 1024 * 1024;

/** Stores the picture a viewer drew of a model; null when it is not a small PNG. */
export async function saveModelPreview(project: StorageProject, mediaId: string, base64: string): Promise<string | null> {
	if (!/^[\w-]{1,64}$/.test(mediaId) || base64.length > MAX_PREVIEW_BYTES * 1.4) return null;
	const bytes = Buffer.from(base64, "base64");
	if (bytes.length === 0 || bytes.length > MAX_PREVIEW_BYTES || !PNG.every((byte, i) => bytes[i] === byte)) return null;
	const path = join(sharedImagesDir(project), `preview-${mediaId}.png`);
	await writeFile(path, bytes);
	return path;
}
