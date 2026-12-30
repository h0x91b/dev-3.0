import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { loadWindowStates, resolveRestoreFrame, saveWindowStates, type WindowState } from "../window-state";

const tmpDirs: string[] = [];
function tmpFile(): string {
	const dir = mkdtempSync(join(tmpdir(), "dev3-winstate-"));
	tmpDirs.push(dir);
	return join(dir, "window-state.json");
}

afterEach(() => {
	while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

const baseState: WindowState = {
	frame: { x: 100, y: 100, width: 1200, height: 800 },
	fullscreen: false,
	displayId: 1,
	displayBounds: { x: 0, y: 0, width: 1920, height: 1080 },
};

const secondState: WindowState = {
	frame: { x: 2100, y: 40, width: 900, height: 600 },
	fullscreen: true,
	displayId: 2,
	displayBounds: { x: 1920, y: 0, width: 2560, height: 1440 },
};

describe("loadWindowStates / saveWindowStates", () => {
	it("also writes the first window at the top level, so an older install still restores it", () => {
		const path = tmpFile();
		saveWindowStates([baseState, secondState], path);
		const raw = JSON.parse(readFileSync(path, "utf-8"));
		expect(raw.frame).toEqual(baseState.frame);
		expect(raw.fullscreen).toBe(baseState.fullscreen);
		expect(raw.displayId).toBe(baseState.displayId);
	});

	it("reads a file written by the old single-window format", () => {
		const path = tmpFile();
		writeFileSync(path, JSON.stringify(baseState), "utf-8");
		expect(loadWindowStates(path)).toEqual([baseState]);
	});

	it("drops structurally invalid entries and keeps the good ones", () => {
		const path = tmpFile();
		const broken = { ...baseState, frame: { x: 0, y: 0, width: 0, height: 0 } };
		writeFileSync(path, JSON.stringify({ ...baseState, windows: [broken, secondState] }), "utf-8");
		expect(loadWindowStates(path)).toEqual([secondState]);
	});
});

// The app opened no window at all on such a file, at every start, in every version.
it("does not reopen a Windows window in the size of a minimised one", () => {
	const displays = [{ id: 1, bounds: baseState.displayBounds }];
	const minimised = { ...baseState, frame: { x: -32000, y: -32000, width: 160, height: 28 } };
	expect(resolveRestoreFrame(minimised, displays, "win32")).toBeNull();
	expect(resolveRestoreFrame(baseState, displays, "win32")).toEqual({ frame: baseState.frame, fullscreen: false });
});
