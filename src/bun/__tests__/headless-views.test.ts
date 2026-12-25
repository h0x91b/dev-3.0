import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { headlessViewsCandidates, readBundleSidecarViewsDir, resolveHeadlessViews, writeBundleSidecar } from "../headless-views";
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
});
