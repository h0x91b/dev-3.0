/**
 * Builds the P2P mesh sidecar into `dist/mesh/` (copied into the app as `mesh/`): the pinned Bare runtime for this
 * platform, one bundle with Hyperswarm in it, and the native addons beside it. Why a runtime of its own:
 * decisions/2026/12/27/mesh-sidecar-in-bare.md.
 *
 * A stable build gets an empty directory while the mesh is a closed beta, and so does a machine without the packages.
 */
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";

const ROOT = resolve(import.meta.dir, "..");
export const MESH_OUT_DIR = join(ROOT, "dist", "mesh");
const HOST = `${process.platform}-${process.arch}`;
const RUNTIME = join(ROOT, "node_modules", `bare-runtime-${HOST}`);
const BINARY = process.platform === "win32" ? "bare.exe" : "bare";

async function buildChannel(): Promise<string> {
	const info = join(ROOT, "src/shared/build-info.generated.ts");
	return existsSync(info) ? ((await import(info)).BUILD_CHANNEL as string) : "";
}

/** The licence of everything in the directory: the runtime, and each package Hyperswarm and the pipe bring along. */
function licences(): string {
	const packages = new Map<string, string>([[`bare-runtime-${HOST}`, RUNTIME]]);
	const add = (name: string) => {
		const dir = join(ROOT, "node_modules", name);
		if (packages.has(name) || !existsSync(join(dir, "package.json"))) return;
		packages.set(name, dir);
		for (const dependency of Object.keys(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).dependencies ?? {})) add(dependency);
	};
	for (const name of ["hyperswarm", "hyperdht", "bare-pipe", "bare-fs"]) add(name);
	return [...packages].map(([name, dir]) => {
		const { version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
		const texts = readdirSync(dir).filter((file) => /^(licen[cs]e|notice)/i.test(file)).map((file) => readFileSync(join(dir, file), "utf8").trim());
		return `${"=".repeat(80)}\n${name} ${version} (${license})\n${"=".repeat(80)}\n\n${texts.join("\n\n")}\n`;
	}).join("\n");
}

export async function buildMeshSidecar(): Promise<boolean> {
	rmSync(MESH_OUT_DIR, { recursive: true, force: true });
	mkdirSync(MESH_OUT_DIR, { recursive: true });
	const channel = await buildChannel();
	if (channel === "stable" || channel === "prod") {
		console.log("[build-mesh-sidecar] the mesh is a closed beta: not in a stable build");
		return false;
	}
	if (!existsSync(join(RUNTIME, "bin", BINARY))) {
		console.warn(`[build-mesh-sidecar] bare-runtime-${HOST} is not installed: this build has no mesh`);
		return false;
	}
	const runtime = join(MESH_OUT_DIR, BINARY);
	cpSync(join(RUNTIME, "bin", BINARY), runtime);
	if (process.platform !== "win32") chmodSync(runtime, 0o755);
	// In the repository, because bare-pack resolves the packages from where the entry lies.
	const entry = join(ROOT, "dist", "mesh-entry.js");
	await build({ entryPoints: [join(ROOT, "src/bun/mesh/sidecar/main.ts")], outfile: entry, bundle: true, packages: "external", platform: "node", format: "cjs", logLevel: "warning" });
	// In Bare itself: bare-pack loads native addons, and those crash Bun.
	const packed = Bun.spawnSync(
		[runtime, "node_modules/bare-pack/bin.js", "--host", HOST, "--base", ROOT, "--offload-addons", "--out", join(MESH_OUT_DIR, "mesh.bundle"), entry],
		{ cwd: ROOT, stdout: "inherit", stderr: "inherit" },
	);
	rmSync(entry, { force: true });
	if (packed.exitCode !== 0) throw new Error(`[build-mesh-sidecar] bare-pack failed (exit ${packed.exitCode})`);
	writeFileSync(join(MESH_OUT_DIR, "LICENSES.txt"), licences());
	console.log(`[build-mesh-sidecar] bare ${JSON.parse(readFileSync(join(RUNTIME, "package.json"), "utf8")).version} for ${HOST} → dist/mesh`);
	return true;
}

if (import.meta.main) await buildMeshSidecar();
