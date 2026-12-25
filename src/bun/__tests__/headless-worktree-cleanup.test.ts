import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const TARBALL_SCRIPT = fileURLToPath(new URL("../../../scripts/create-cli-tarball.sh", import.meta.url));

describe.skipIf(process.platform === "win32")("create-cli-tarball.sh", () => {
	let root: string | null = null;
	afterEach(() => {
		if (root) rmSync(root, { recursive: true, force: true });
		root = null;
	});

	function stage(withWorkers: boolean): string {
		root = mkdtempSync(join(tmpdir(), "dev3-cli-tarball-"));
		mkdirSync(join(root, "dist", "assets"), { recursive: true });
		mkdirSync(join(root, "src", "assets", "artifact-template"), { recursive: true });
		mkdirSync(join(root, "src", "mainview", "public"), { recursive: true });
		writeFileSync(join(root, "src", "mainview", "public", "sw.js"), "// worker");
		writeFileSync(join(root, "dist", "sw.js"), "// worker");
		writeFileSync(join(root, "dist", "dev3"), "#!/bin/sh\n");
		writeFileSync(join(root, "dist", "index.html"), "<html></html>");
		writeFileSync(join(root, "src", "assets", "artifact-template", "AUTHORING.md"), "x");
		if (withWorkers) {
			mkdirSync(join(root, "dist", "workers"), { recursive: true });
			writeFileSync(join(root, "dist", "workers", "worktree-cleanup-worker.js"), "//");
			writeFileSync(join(root, "dist", "workers", "conversation-handoff-worker.js"), "//");
		}
		return root;
	}

	/** Real `bash` and `tar`: half a second on a quiet machine, over the default 5 s on one other agents swamp. */
	const PACK_LIMIT_MS = 30_000;
	const pack = (cwd: string) => spawnSync("bash", [TARBALL_SCRIPT, "linux", "x64"], { cwd, encoding: "utf-8" });

	it("ships the worker bundles the headless server loads from dist/workers", () => {
		const cwd = stage(true);
		const result = pack(cwd);
		expect(result.status, result.stderr + result.stdout).toBe(0);
		const listing = spawnSync("tar", ["-tzf", join(cwd, "artifacts-linux-x64", "dev3-cli-linux-x64.tar.gz")], { encoding: "utf-8" }).stdout;
		expect(listing).toContain("./dist/workers/worktree-cleanup-worker.js");
		expect(listing).toContain("./dist/workers/conversation-handoff-worker.js");
	}, PACK_LIMIT_MS);
});
