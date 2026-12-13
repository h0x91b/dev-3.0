import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	BUNDLE_SIDECAR_NAME,
	headlessViewsCandidates,
	readBundleSidecarViewsDir,
	resolveHeadlessViews,
	writeBundleSidecar,
} from "../headless-views";
import { removeTempTree } from "./helpers/remove-temp-tree";

const roots: string[] = [];
function tempRoot(): string {
	const root = mkdtempSync(join(tmpdir(), "dev3-headless-views-"));
	roots.push(root);
	return root;
}
afterEach(() => {
	for (const root of roots.splice(0)) removeTempTree(root);
});

function touch(path: string): void {
	mkdirSync(resolve(path, ".."), { recursive: true });
	writeFileSync(path, "<!doctype html>");
}

/** The desktop app's layout, as installed on Windows: `<app>/views/mainview` + `<app>/workers`. */
function desktopBundle(root: string): string {
	const app = join(root, "Programs", "dev-3.0", "Resources", "app");
	touch(join(app, "views", "mainview", "index.html"));
	return join(app, "views");
}

function candidatesFor(root: string, execDir: string, commit = "abc12345"): string[] {
	return headlessViewsCandidates({
		execDir,
		sidecarViewsDir: readBundleSidecarViewsDir(execDir, commit),
		moduleDir: join(root, "B", "~BUN"),
		cwd: join(root, "cwd"),
	});
}

describe("headless views resolution", () => {
	// h0x91b/dev-3.0#2499: the CLI the desktop app copies into ~/.dev3.0/bin found no UI.
	it("finds the desktop app's UI from the sidecar next to its copy of the CLI", () => {
		const root = tempRoot();
		const viewsDir = desktopBundle(root);
		const binDir = join(root, "home", ".dev3.0", "bin");
		mkdirSync(binDir, { recursive: true });
		writeBundleSidecar(binDir, { viewsDir, commit: "abc12345" });

		const found = resolveHeadlessViews(candidatesFor(root, binDir));

		expect(found).toEqual({ viewsDir, workersDir: resolve(viewsDir, "..", "workers") });
	});

	it("serves a flat dist/ with the workers inside it", () => {
		const root = tempRoot();
		const binDir = join(root, "libexec");
		touch(join(binDir, "dist", "index.html"));

		expect(resolveHeadlessViews(candidatesFor(root, binDir))).toEqual({
			viewsDir: join(binDir, "dist"),
			workersDir: join(binDir, "dist", "workers"),
		});
	});

	it("prefers the dist/ shipped beside the binary over a sidecar", () => {
		const root = tempRoot();
		const binDir = join(root, "libexec");
		touch(join(binDir, "dist", "index.html"));
		writeBundleSidecar(binDir, { viewsDir: desktopBundle(root), commit: "abc12345" });

		expect(resolveHeadlessViews(candidatesFor(root, binDir))?.viewsDir).toBe(join(binDir, "dist"));
	});

	it("ignores a sidecar written by a different build", () => {
		const root = tempRoot();
		const binDir = join(root, "bin");
		mkdirSync(binDir, { recursive: true });
		writeBundleSidecar(binDir, { viewsDir: desktopBundle(root), commit: "newer999" });

		expect(readBundleSidecarViewsDir(binDir, "abc12345")).toBeNull();
		expect(resolveHeadlessViews(candidatesFor(root, binDir))).toBeNull();
	});

	// Review of <pr:2505>: builds made outside git all carry the same placeholder commit.
	it("never matches a build without a real commit", () => {
		const root = tempRoot();
		const binDir = join(root, "bin");
		mkdirSync(binDir, { recursive: true });
		for (const commit of ["unknown", ""]) {
			writeBundleSidecar(binDir, { viewsDir: desktopBundle(root), commit });
			expect(readBundleSidecarViewsDir(binDir, commit), JSON.stringify(commit)).toBeNull();
		}
	});

	it("ignores a missing or malformed sidecar", () => {
		const root = tempRoot();
		const binDir = join(root, "bin");
		mkdirSync(binDir, { recursive: true });
		expect(readBundleSidecarViewsDir(binDir, "abc12345")).toBeNull();

		writeFileSync(join(binDir, BUNDLE_SIDECAR_NAME), "{ not json");
		expect(readBundleSidecarViewsDir(binDir, "abc12345")).toBeNull();

		writeFileSync(join(binDir, BUNDLE_SIDECAR_NAME), JSON.stringify({ commit: "abc12345" }));
		expect(readBundleSidecarViewsDir(binDir, "abc12345")).toBeNull();
	});

	it("returns null when no candidate holds an index.html", () => {
		const root = tempRoot();
		expect(resolveHeadlessViews(candidatesFor(root, join(root, "bin")))).toBeNull();
	});
});
