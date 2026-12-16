import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUNDLE_SIDECAR_NAME, readBundleSidecarViewsDir, writeBundleSidecar } from "../headless-views";
import { installManagedCli } from "../managed-cli-install";
import { removeTempTree } from "./helpers/remove-temp-tree";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) removeTempTree(root);
});

function setup() {
	const root = mkdtempSync(join(tmpdir(), "dev3-managed-cli-"));
	roots.push(root);
	const source = join(root, "bundle", "cli", "dev3");
	mkdirSync(join(root, "bundle", "cli"), { recursive: true });
	writeFileSync(source, "new-cli");
	const binDir = join(root, "home", ".dev3.0", "bin");
	const spec = { name: "dev3", binDir, sources: [join(root, "missing", "dev3"), source], viewsDir: join(root, "bundle", "views"), commit: "new11111" };
	const log = { info: vi.fn(), warn: vi.fn() };
	return { root, binDir, spec, log };
}

describe("installManagedCli", () => {
	it("copies the first existing bundled CLI and records this build's views next to it", () => {
		const { binDir, spec, log } = setup();

		expect(installManagedCli(spec, log)).toBe("installed");

		expect(readFileSync(join(binDir, "dev3"), "utf8")).toBe("new-cli");
		expect(readBundleSidecarViewsDir(binDir, "new11111")).toBe(spec.viewsDir);
	});

	// Review of <pr:2505>: Windows refuses to replace a running dev3.exe. The old binary
	// stays, so a sidecar stamped with the new commit would make it reject its own UI.
	it("leaves the previous sidecar alone when the copy fails", () => {
		const { binDir, spec, log } = setup();
		mkdirSync(join(binDir, "dev3", "occupied"), { recursive: true });
		writeBundleSidecar(binDir, { viewsDir: "/old/views", commit: "old00000" });

		expect(installManagedCli(spec, log)).toBe("failed");

		expect(readBundleSidecarViewsDir(binDir, "old00000")).toBe("/old/views");
		expect(readBundleSidecarViewsDir(binDir, "new11111")).toBeNull();
		expect(log.warn).toHaveBeenCalledWith("dev3 setup failed (non-fatal)", expect.anything());
	});

	it("writes no sidecar when the bundle ships no CLI", () => {
		const { binDir, spec, log } = setup();

		expect(installManagedCli({ ...spec, sources: [join(binDir, "nowhere")] }, log)).toBe("missing");

		expect(existsSync(join(binDir, BUNDLE_SIDECAR_NAME))).toBe(false);
	});
});
