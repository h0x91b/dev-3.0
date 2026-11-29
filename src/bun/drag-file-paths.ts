// The host path of a file dropped into the webview, read back from the macOS drag
// pasteboard (src/native/macos/dev3-drag-paths.m). Used only for drops too large to
// upload. See decisions/2026/11/28/oversized-drop-path-from-drag-pasteboard.md.

import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { PATHS } from "./electrobun-platform";
import { createLogger } from "./logger";
import { isRemoteRpcCall } from "./rpc-origin";

const log = createLogger("drag-file-paths");

/** What the renderer knows about a dropped `File`; `lastModified` is in ms. */
export interface DroppedFile {
	name: string;
	size: number;
	lastModified: number;
}

/** The path is typed into the pty as keystrokes, where these edit the line and escape any quoting. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

function sameFile(path: string, file: DroppedFile): boolean {
	if (CONTROL_CHARS.test(path) || basename(path).normalize("NFC") !== file.name.normalize("NFC")) return false;
	try {
		const s = statSync(path);
		// Webviews round `lastModified` differently, so mtime is compared to the second.
		return s.isFile() && s.size === file.size && Math.abs(s.mtimeMs - file.lastModified) < 1000;
	} catch {
		return false;
	}
}

/**
 * The one pasteboard path with the dropped file's name, size and mtime, else null.
 * The pasteboard can be stale, and a guessed path is worse than none.
 */
export function matchDroppedFile(file: DroppedFile, candidates: string[]): string | null {
	if (!(file.lastModified > 0)) return null;
	const matches = candidates.filter((path) => sameFile(path, file));
	return matches.length === 1 ? matches[0] : null;
}

function loadReader(): (() => string[]) | null {
	if (process.platform !== "darwin" || process.env.DEV3_HEADLESS === "1") return null;
	const dylib = join(PATHS.VIEWS_FOLDER, "..", "native", "dev3-drag-paths.dylib");
	if (!existsSync(dylib)) {
		log.info("drag-paths shim dylib not found — oversized drops keep the plain error", { dylib });
		return null;
	}
	try {
		const lib = dlopen(dylib, { dev3_drag_file_paths: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 } });
		return () => {
			const buffer = new Uint8Array(1024 * 1024);
			const written = lib.symbols.dev3_drag_file_paths(ptr(buffer), buffer.length);
			return new TextDecoder().decode(buffer.subarray(0, written)).split("\0").filter(Boolean);
		};
	} catch (err) {
		log.warn("drag-paths shim failed to load", { error: String(err) });
		return null;
	}
}

let reader: (() => string[]) | null | undefined;

/** Null off macOS and for a remote viewer, whose file is on its own device. */
export function resolveDroppedFilePath(file: DroppedFile): string | null {
	if (isRemoteRpcCall()) return null;
	if (reader === undefined) reader = loadReader();
	if (!reader) return null;
	try {
		return matchDroppedFile(file, reader());
	} catch (err) {
		log.warn("reading the drag pasteboard failed", { error: String(err) });
		return null;
	}
}
