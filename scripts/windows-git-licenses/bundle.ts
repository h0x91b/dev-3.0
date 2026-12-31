/**
 * Builds the one archive of corresponding source that goes out beside the Windows release:
 *
 *   bun scripts/windows-git-licenses/bundle.ts <output dir> [cache dir]
 *
 * Fails when a pinned file is gone or differs, or when a source package lacks something its own
 * .SRCINFO lists. Needs `tar` with zstd and about 2 GB of free space.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fetchPinned, here, type Pins, run, sha256, sourceBundleName } from "./lib";
import { sourceEntries } from "./srcinfo";

/** Every entry of `source=()` is in the archive, with the bytes its checksum names. */
export async function checkSourcePackage(archive: string): Promise<string[]> {
	const dir = mkdtempSync(join(tmpdir(), "dev3-src-"));
	try {
		run(["tar", "-xf", archive, "-C", dir], dir);
		const root = join(dir, run(["tar", "-tf", archive], dir).split("/")[0]);
		const problems: string[] = [];
		const entries = sourceEntries(readFileSync(join(root, ".SRCINFO"), "utf8"));
		for (const { file, ref, checksum } of entries) {
			const path = join(root, file);
			if (!existsSync(path)) problems.push(`${file} is missing`);
			// A repository has no checksum worth comparing; the revision the build used must be in it.
			else if (ref && statSync(path).isDirectory()) run(["git", `--git-dir=${path}`, "cat-file", "-e", `${ref}^{commit}`], dir);
			else if (checksum && statSync(path).isFile() && createHash(checksum.algorithm).update(readFileSync(path)).digest("hex") !== checksum.hex) {
				problems.push(`${file} does not match its ${checksum.algorithm}`);
			}
		}
		if (!existsSync(join(root, "PKGBUILD"))) problems.push("PKGBUILD is missing");
		return problems;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export async function buildSourceBundle(outDir: string, cache: string): Promise<string> {
	const pins = JSON.parse(readFileSync(join(here, "pins.json"), "utf8")) as Pins;
	const staging = mkdtempSync(join(tmpdir(), "dev3-bundle-"));
	const root = join(staging, sourceBundleName().replace(/\.tar$/, ""));
	try {
		for (const sub of ["sources", "extras", "packaging"]) mkdirSync(join(root, sub), { recursive: true });
		const manifest: string[] = [];
		const add = async (from: string, to: string, origin: string) => {
			copyFileSync(from, join(root, to));
			manifest.push(`${await sha256(from)}  ${to}  ${origin}`);
		};
		const problems: string[] = [];
		for (const source of pins.sources) {
			const path = await fetchPinned(source.source, cache);
			problems.push(...(await checkSourcePackage(path)).map((problem) => `${source.name}: ${problem}`));
			await add(path, `sources/${source.source.url.split("/").pop()}`, source.source.url);
		}
		if (problems.length) throw new Error(`incomplete source packages:\n${problems.join("\n")}`);
		for (const extra of pins.extras) await add(await fetchPinned(extra, cache), `extras/${extra.url.split("/").pop()}`, extra.url);
		await add(await fetchPinned(pins.buildScripts, cache), "packaging/git-for-windows-build-extra.tar.gz", pins.buildScripts.url);
		await add(join(here, "..", "windows-git.ts"), "packaging/dev3-windows-git.ts", "dev3");
		for (const file of ["pins.json", "ownership.txt", "NOTICES.txt"]) await add(join(here, file), file, "dev3");
		writeFileSync(join(root, "MANIFEST.txt"), `Source for the files of PortableGit ${pins.portableGit.version} shipped with dev3 for Windows.\nownership.txt maps each shipped file to its package.\n\n${manifest.join("\n")}\n`);
		mkdirSync(outDir, { recursive: true });
		const out = join(outDir, sourceBundleName());
		run(["tar", "-cf", `${out}.part`, "-C", staging, "."], staging);
		renameSync(`${out}.part`, out);
		console.log(`${out}: ${pins.sources.length} source packages, ${(statSync(out).size / 1e6).toFixed(0)} MB`);
		return out;
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const [outDir, cache] = process.argv.slice(2);
	if (!outDir) throw new Error("usage: bundle.ts <output dir> [cache dir]");
	const downloads = cache ? resolve(cache) : mkdtempSync(join(tmpdir(), "dev3-git-sources-"));
	try {
		await buildSourceBundle(resolve(outDir), downloads);
	} finally {
		if (!cache) rmSync(downloads, { recursive: true, force: true });
	}
}
