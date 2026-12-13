import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Where headless `dev3 remote` finds the UI it serves.
 *
 * Two layouts ship: the CLI tarball / brew formula puts a flat Vite `dist/` (with
 * `workers/` inside) next to the binary, while the desktop app keeps the Electrobun
 * layout — `views/mainview/index.html` with `workers/` beside `views/`. The desktop
 * app copies the CLI into `~/.dev3.0/bin/`, away from its bundle, so it leaves a
 * sidecar there naming its own `views/` folder. See
 * `decisions/2026/12/04/headless-views-bundle-sidecar.md`.
 */
export const BUNDLE_SIDECAR_NAME = "dev3-bundle.json";

interface BundleSidecar {
	viewsDir: string;
	commit: string;
}

/** Atomic (tmp + rename): a `dev3 remote` starting mid-write must never read half a file. */
export function writeBundleSidecar(binDir: string, sidecar: BundleSidecar): void {
	const dest = join(binDir, BUNDLE_SIDECAR_NAME);
	const tmp = `${dest}.tmp-${process.pid}`;
	writeFileSync(tmp, `${JSON.stringify(sidecar, null, 2)}\n`);
	renameSync(tmp, dest);
}

/** What `scripts/generate-build-info.ts` stamps outside git: every such build would "match". */
const UNIDENTIFIED_COMMIT = "unknown";

/**
 * The `views/` folder recorded next to the binary — only when it was written by the
 * build this binary came from, as checked at startup. An older app re-copying its CLI
 * leaves a newer app's sidecar behind, and pairing that server with a different
 * build's UI is worse than serving nothing.
 */
export function readBundleSidecarViewsDir(binDir: string, ownCommit: string): string | null {
	if (!ownCommit || ownCommit === UNIDENTIFIED_COMMIT) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(join(binDir, BUNDLE_SIDECAR_NAME), "utf8"));
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object") return null;
	const { viewsDir, commit } = parsed as Partial<BundleSidecar>;
	if (typeof viewsDir !== "string" || !viewsDir || commit !== ownCommit) return null;
	return viewsDir;
}

export interface HeadlessViewsInput {
	/** Directory of the real (symlink-resolved) executable, "" when unknown. */
	execDir: string;
	/** `views/` from a matching sidecar next to the executable, if any. */
	sidecarViewsDir: string | null;
	/** `import.meta.dir` of the headless entry — only real in a source run. */
	moduleDir: string;
	cwd: string;
}

/** Candidate views folders, most specific first. */
export function headlessViewsCandidates(input: HeadlessViewsInput): string[] {
	const { execDir, sidecarViewsDir, moduleDir, cwd } = input;
	return [
		execDir && resolve(execDir, "dist"),                           // tarball
		execDir && resolve(execDir, "..", "share", "dev-3.0", "dist"), // brew/FHS
		sidecarViewsDir ?? "",                                          // desktop app's copy of the CLI
		resolve(moduleDir, "..", "..", "dist"),                         // dev mode
		resolve(moduleDir, "..", "dist"),                               // older bundles
		resolve(cwd, "dist"),                                           // CWD fallback
	].filter(Boolean);
}

export interface HeadlessViews {
	viewsDir: string;
	workersDir: string;
}

/** Layout of one views folder, or null when it holds no UI at all. */
export function describeViewsDir(dir: string, exists: (path: string) => boolean = existsSync): HeadlessViews | null {
	if (exists(join(dir, "index.html"))) return { viewsDir: dir, workersDir: join(dir, "workers") };
	if (exists(join(dir, "mainview", "index.html"))) return { viewsDir: dir, workersDir: resolve(dir, "..", "workers") };
	return null;
}

export function resolveHeadlessViews(
	candidates: string[],
	exists: (path: string) => boolean = existsSync,
): HeadlessViews | null {
	for (const candidate of candidates) {
		const found = describeViewsDir(candidate, exists);
		if (found) return found;
	}
	return null;
}
