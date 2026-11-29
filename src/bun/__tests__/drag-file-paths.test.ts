import { afterAll, describe, it, expect, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("electrobun/bun", () => ({ PATHS: { VIEWS_FOLDER: "/fake-bundle/Resources/app/views/" }, Utils: {}, Updater: {} }));
const ffi = vi.hoisted(() => ({ dlopen: vi.fn() }));
vi.mock("bun:ffi", () => ({ dlopen: ffi.dlopen, FFIType: { ptr: "ptr", i32: "i32" }, ptr: vi.fn() }));
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	return { ...fs, existsSync: (p: string) => p.endsWith(".dylib") || fs.existsSync(p) };
});

import { matchDroppedFile, resolveDroppedFilePath } from "../drag-file-paths";
import { runAsRemoteRpc } from "../rpc-origin";

const dir = mkdtempSync(join(tmpdir(), "drag-paths-"));
mkdirSync(join(dir, "a"));
mkdirSync(join(dir, "b"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const MTIME = 1_764_300_000_000;

/** A real file of `size` bytes with mtime MTIME, under `sub`. */
function makeFile(sub: string, name: string, size: number): string {
	const path = join(dir, sub, name);
	writeFileSync(path, "x".repeat(size), { flag: "w" });
	utimesSync(path, MTIME / 1000, MTIME / 1000);
	return path;
}
const dropped = (name: string, size: number, lastModified = MTIME + 400) => ({ name, size, lastModified });

describe("matchDroppedFile", () => {
	it("returns the one candidate with the same name, size and mtime, NFD on disk vs NFC from the webview", () => {
		const big = makeFile("a", "Без шлема (1080p).mp4".normalize("NFD"), 9);
		const other = makeFile("a", "cover.png", 5);
		expect(matchDroppedFile(dropped("Без шлема (1080p).mp4".normalize("NFC"), 9), [other, big])).toBe(big);
	});

	it("refuses a size or mtime mismatch, an ambiguous match and a missing mtime instead of guessing", () => {
		const a = makeFile("a", "movie.mp4", 7);
		const b = makeFile("b", "movie.mp4", 7);
		expect(matchDroppedFile(dropped("movie.mp4", 8), [a])).toBeNull();
		expect(matchDroppedFile(dropped("movie.mp4", 7, MTIME - 5000), [a])).toBeNull();
		expect(matchDroppedFile(dropped("movie.mp4", 7), [a, b])).toBeNull();
		expect(matchDroppedFile(dropped("movie.mp4", 7, 0), [a])).toBeNull();
	});

	it.each([
		["a line-editing key sequence", "x'\u0002\u0008\u0005;touch PWNED;#\r.mp4"],
		["a C1 control", "csi\u009b.mp4"],
	])("refuses a real file whose name carries %s — it would be typed into the pty as keystrokes", (_label, name) => {
		const path = makeFile("a", name, 3);
		expect(matchDroppedFile(dropped(name, 3), [path])).toBeNull();
	});
});

describe("resolveDroppedFilePath", () => {
	it("answers a remote viewer with null without touching the host pasteboard", async () => {
		expect(await runAsRemoteRpc(async () => resolveDroppedFilePath(dropped("big.mov", 200_000_000)))).toBeNull();
		expect(ffi.dlopen).not.toHaveBeenCalled();
	});
});
