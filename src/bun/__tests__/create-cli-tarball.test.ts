import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../../scripts/create-cli-tarball.sh", import.meta.url));
const publicDir = fileURLToPath(new URL("../../mainview/public", import.meta.url));
const fixtures: string[] = [];

afterEach(() => {
	for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "dev3-cli-tarball-"));
	fixtures.push(dir);
	for (const path of ["dist/workers", "dist/harness", "dist/bifrost", "src/assets/artifact-template", "src/mainview", "scratch"]) {
		mkdirSync(join(dir, path), { recursive: true });
	}
	cpSync(publicDir, join(dir, "src/mainview/public"), { recursive: true });
	mkdirSync(join(dir, "src/mainview/public/future assets"));
	writeFileSync(join(dir, "src/mainview/public/future assets/nested.js"), "nested fixture");
	cpSync(join(dir, "src/mainview/public"), join(dir, "dist"), { recursive: true });
	writeFileSync(join(dir, "dist/dev3"), "cli fixture");
	writeFileSync(join(dir, "dist/index.html"), "<!doctype html><title>App</title>");
	writeFileSync(join(dir, "dist/workers/worktree-cleanup-worker.js"), "worker fixture");
	for (const path of ["dist/harness/pi-sdk.js", "dist/harness/quickjs.wasm", "dist/bifrost/bifrost-http"]) writeFileSync(join(dir, path), "runtime fixture");
	return dir;
}

function pack(dir: string) {
	return spawnSync("bash", [script, "linux", "x64"], {
		cwd: dir,
		encoding: "utf8",
		env: { ...process.env, TMPDIR: join(dir, "scratch") },
	});
}

describe.skipIf(process.platform === "win32")("CLI release archive", () => {
	it("ships the real public assets, the worker bundles, the agent engine and the model proxy", () => {
		const dir = fixture();
		const result = pack(dir);
		expect(result.status, result.stdout + result.stderr).toBe(0);
		const extracted = join(dir, "extracted");
		mkdirSync(extracted);
		const untar = spawnSync("tar", ["xzf", join(dir, "artifacts-linux-x64/dev3-cli-linux-x64.tar.gz"), "-C", extracted]);
		expect(untar.status).toBe(0);
		for (const asset of ["sw.js", "manifest.webmanifest", "favicon.png", "future assets/nested.js"]) {
			expect(readFileSync(join(extracted, "dist", asset))).toEqual(readFileSync(join(dir, "src/mainview/public", asset)));
		}
		for (const part of ["dist/workers/worktree-cleanup-worker.js", "dist/harness/pi-sdk.js", "bifrost/bifrost-http"]) {
			expect(existsSync(join(extracted, part)), part).toBe(true);
		}
	}, 30_000);

	// The last two: a green build without pi or the pinned proxy leaves their folders empty, and dev3 Agent could not start.
	it.each(["dist/sw.js", "dist/harness/pi-sdk.js", "dist/bifrost/bifrost-http"])("refuses to publish without %s", (missing) => {
		const dir = fixture();
		rmSync(join(dir, missing));
		const result = pack(dir);
		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain(`${missing} missing`);
	});
});
