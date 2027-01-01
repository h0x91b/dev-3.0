/** Shared by the pin, source bundle and notice scripts for the bundled PortableGit subset. */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawnSync } from "../../src/bun/spawn";

export const here = import.meta.dirname;

export interface Download {
	url: string;
	sha256: string;
}

export interface SourcePackage {
	/** `<pkgbase>-<version>`, the source package makepkg produced. */
	name: string;
	licenses: string[];
	/** Binary packages of this source that own shipped files. */
	packages: string[];
	source: Download;
}

export interface Pins {
	portableGit: Download & { version: string };
	/** Scripts that assemble PortableGit and alter its binaries (GPL: "scripts used to control compilation and installation"). */
	buildScripts: Download;
	sources: SourcePackage[];
	/** Code linked into a shipped binary that no source package carries. */
	extras: (Download & { name: string; reason: string })[];
}

/** Folder below the feed root. It is no release directory, so retention leaves it alone. */
export const SOURCE_DIR = "windows-git-sources";

/** Only the Git and corresponding source pins define the object, never a dev3 or ripgrep build. */
export function sourceBundleName(): string {
	const pins = JSON.parse(readFileSync(join(here, "pins.json"), "utf8")) as Pins;
	const hash = createHash("sha256").update(JSON.stringify(pins)).digest("hex");
	return `PortableGit-${pins.portableGit.version}-sources-${hash.slice(0, 16)}.tar`;
}

export async function sha256(path: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
	return hash.digest("hex");
}

/** Returns false for 404, so a caller can try the next mirror; anything else throws. */
export async function download(url: string, to: string): Promise<boolean> {
	if (existsSync(to)) return true;
	for (let attempt = 1; ; attempt++) {
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
			if (response.status === 404) return false;
			if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
			mkdirSync(dirname(to), { recursive: true });
			await pipeline(Readable.fromWeb(response.body as never), createWriteStream(`${to}.part`));
			renameSync(`${to}.part`, to);
			return true;
		} catch (error) {
			if (attempt === 4) throw new Error(`${url}: ${error instanceof Error ? error.message : error}`);
			await Bun.sleep(attempt * 2000);
		}
	}
}

export function run(cmd: string[], cwd: string): string {
	const result = spawnSync(cmd, { cwd, timeout: 600_000, maxBuffer: 256 * 1024 * 1024 });
	if (result.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${result.stderr}`);
	return result.stdout.toString();
}

/** Downloads a pinned file into the cache and refuses any other bytes. */
export async function fetchPinned(pin: Download, cache: string): Promise<string> {
	const path = join(cache, decodeURIComponent(pin.url.split("/").pop() as string));
	if (!(await download(pin.url, path))) throw new Error(`gone from upstream: ${pin.url}`);
	const actual = await sha256(path);
	if (actual !== pin.sha256) throw new Error(`checksum of ${pin.url} is ${actual}, pinned ${pin.sha256}`);
	return path;
}
