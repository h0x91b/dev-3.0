import {
	copyFileSync,
	existsSync,
	closeSync,
	linkSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	realpathSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { basename, dirname, extname, isAbsolute, posix, relative, resolve as resolvePath, sep } from "node:path";
import type { SharedArtifact, SharedArtifactAsset } from "../shared/types";
import { MAX_SHARED_ARTIFACT_ASSETS, SHARED_ARTIFACT_ASSET_EXTS, SHARED_MEDIA_EXTS } from "../shared/types";
import { ARTIFACT_TOO_LARGE_PREFIX, artifactSizeProblems, formatArtifactSizeProblems } from "../shared/artifact-size-limits";
import { unplayableMediaReferences } from "./artifact-media-references";
import { artifactGroupKey } from "../shared/artifact-versions";
import { DEV3_HOME } from "./paths";
import { createZip } from "./zip";
import { inlineHtmlSource } from "../shared/html-inline";
import { projectWorktreesRoot, storesInProject, type StorageProject } from "../shared/project-storage";
import { toPosixSeparators } from "../shared/project-storage-key";
import { TEXT_ARTIFACT_EXTS, textArtifactHtml } from "./text-artifact";
import type { FileLinkScope } from "./file-links";
import { FILE_LINK_PAGE_EXTS, fileLinkExt } from "../shared/file-link-types";

const ASSET_EXTS = new Set(SHARED_ARTIFACT_ASSET_EXTS);
const MEDIA_EXTS = new Set(SHARED_MEDIA_EXTS);
/** Below this an asset is copied without hashing: a link would save almost nothing. */
export const ARTIFACT_ASSET_REUSE_MIN_BYTES = 1024 * 1024;
const ARTIFACT_DIR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Distinct earlier copies hashed per asset, newest first: bounds the main-thread cost of a miss. */
const MAX_REUSE_CANDIDATES = 3;
const MIME_BY_EXT: Record<string, string> = {
	css: "text/css",
	js: "text/javascript",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	bmp: "image/bmp",
	mp4: "video/mp4",
	webm: "video/webm",
	mp3: "audio/mpeg",
	m4a: "audio/mp4",
	wav: "audio/wav",
	ogg: "audio/ogg",
};

// Every selector sits in :where() so it is a fallback only: it lands after the
// page's own <style>, and a free-form page's CSS must still win over it.
const ARTIFACT_THEME_CONTRACT = `<style data-dev3-artifact-shell>
:where(:root,[data-theme="light"]){color-scheme:light;--dev3-surface-base:240 242 250;--dev3-surface-raised:255 255 255;--dev3-surface-elevated:237 239 247;--dev3-text-primary:15 23 42;--dev3-text-secondary:71 85 105;--dev3-text-muted:148 163 184;--dev3-border:203 213 225;--dev3-accent:59 130 246;--dev3-success:22 163 74;--dev3-warning:202 138 4;--dev3-danger:220 38 38;--dev3-on-accent:255 255 255;--dev3-shadow:15 23 42}
:where([data-theme="dark"]){color-scheme:dark;--dev3-surface-base:6 9 21;--dev3-surface-raised:14 18 30;--dev3-surface-elevated:21 26 41;--dev3-text-primary:250 252 255;--dev3-text-secondary:170 187 212;--dev3-text-muted:82 98 121;--dev3-border:32 38 55;--dev3-accent:68 150 255;--dev3-success:74 222 128;--dev3-warning:250 204 21;--dev3-danger:255 130 130;--dev3-on-accent:255 255 255;--dev3-shadow:0 0 0}
@media(prefers-color-scheme:dark){:where(:root:not([data-theme])){color-scheme:dark;--dev3-surface-base:6 9 21;--dev3-surface-raised:14 18 30;--dev3-surface-elevated:21 26 41;--dev3-text-primary:250 252 255;--dev3-text-secondary:170 187 212;--dev3-text-muted:82 98 121;--dev3-border:32 38 55;--dev3-accent:68 150 255;--dev3-success:74 222 128;--dev3-warning:250 204 21;--dev3-danger:255 130 130;--dev3-on-accent:255 255 255;--dev3-shadow:0 0 0}}
:where(html){background:rgb(var(--dev3-surface-base));color:rgb(var(--dev3-text-primary));font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}:where(body){margin:0}:where(.dev3-card){background:rgb(var(--dev3-surface-raised));border:1px solid rgb(var(--dev3-border));border-radius:16px;padding:16px}:where(.dev3-grid){display:grid;gap:16px}:where(.dev3-muted){color:rgb(var(--dev3-text-secondary))}:where(.dev3-accent){color:rgb(var(--dev3-accent))}
</style><script data-dev3-artifact-shell>(function(){function setTheme(theme){if(theme==='light'||theme==='dark')document.documentElement.dataset.theme=theme}window.addEventListener('message',function(event){if(event.data&&event.data.type==='dev3-artifact-theme')setTheme(event.data.theme)});if(!document.documentElement.dataset.theme)setTheme('light')})();</script>`;

/** Validation failure surfaced verbatim by the CLI socket handler. */
export class SharedArtifactError extends Error {}

function artifactRoot(project: StorageProject): string {
	return `${projectWorktreesRoot(DEV3_HOME, project.path, storesInProject(project) ? "project" : undefined)}/shared-artifacts`;
}

function safeBasename(path: string): string {
	const name = basename(path).replace(/[\0-\x1f\x7f]/g, "").slice(0, 120);
	if (!name || name === "." || name === "..") throw new SharedArtifactError(`Invalid file name: ${path}`);
	return name;
}

function assetNameFor(htmlPath: string, assetPath: string): string {
	const fromHtml = relative(dirname(htmlPath), assetPath);
	if (fromHtml && !isAbsolute(fromHtml) && fromHtml !== ".." && !fromHtml.startsWith(`..${sep}`)) {
		const segments = fromHtml.split(sep).map((segment) => safeBasename(segment));
		return segments.join("/");
	}
	throw new SharedArtifactError(`Artifact asset must be inside the HTML directory: ${assetPath}`);
}

function assertSourceFile(path: string): Stats {
	if (!isAbsolute(path) || path.split(/[\\/]/).includes("..")) {
		throw new SharedArtifactError(`Path must be absolute and free of "..": ${path}`);
	}
	if (!existsSync(path)) throw new SharedArtifactError(`File not found: ${path}`);
	const stat = statSync(path) as Stats;
	if (!stat.isFile()) throw new SharedArtifactError(`Not a file: ${path}`);
	return stat;
}

function base64DataUrl(mime: string, data: Uint8Array): string {
	const charset = mime.startsWith("text/") ? ";charset=utf-8" : "";
	return `data:${mime}${charset};base64,${Buffer.from(data).toString("base64")}`;
}

export function injectArtifactThemeContract(source: string): string {
	// A real tag, not the text: a report that merely mentions the attribute still needs the theme.
	if (/<[a-z][^>]*\sdata-dev3-artifact-shell\b/i.test(source)) return source;
	const headEnd = source.search(/<\/head\s*>/i);
	if (headEnd >= 0) return `${source.slice(0, headEnd)}${ARTIFACT_THEME_CONTRACT}${source.slice(headEnd)}`;
	const bodyStart = source.search(/<body(?:\s|>)/i);
	if (bodyStart >= 0) return `${source.slice(0, bodyStart)}${ARTIFACT_THEME_CONTRACT}${source.slice(bodyStart)}`;
	return `${ARTIFACT_THEME_CONTRACT}${source}`;
}

export interface SaveSharedArtifactOptions {
	artifactId?: string;
	forceNew?: boolean;
	/**
	 * Stored assets of earlier versions this publish may share instead of copying
	 * again, asked for with the group key the publish lands under.
	 */
	reuseFrom?: (groupKey: string) => readonly SharedArtifactAsset[];
	/** Called once per asset stored as a link to an earlier version. */
	onReuse?: (asset: { name: string; bytes: number }) => void;
}

function sha256File(path: string): string {
	const hash = createHash("sha256");
	const chunk = Buffer.allocUnsafe(1024 * 1024);
	const fd = openSync(path, "r");
	try {
		for (let read = readSync(fd, chunk); read > 0; read = readSync(fd, chunk)) hash.update(chunk.subarray(0, read));
	} finally {
		closeSync(fd);
	}
	return hash.digest("hex");
}

/**
 * The real path of a file inside one artifact folder of THIS project's own stores
 * (`<root>/shared-artifacts/<uuid>/…`, home or in-project), else null. A folder that
 * merely has that name — inside a task worktree, say — never qualifies.
 */
function ownArtifactStoreFile(project: StorageProject, path: string): string | null {
	let real: string;
	try {
		real = realpathSync.native(path);
	} catch {
		return null;
	}
	for (const location of [undefined, "project"] as const) {
		let store: string;
		try {
			store = realpathSync.native(`${projectWorktreesRoot(DEV3_HOME, project.path, location)}/shared-artifacts`);
		} catch {
			continue;
		}
		const parts = relative(store, real).split(sep);
		if (parts.length >= 2 && ARTIFACT_DIR_ID.test(parts[0]) && !parts.includes("..")) return real;
	}
	return null;
}

/**
 * Store one asset: a hard link to an earlier version's identical copy when there
 * is one, else a fresh copy. The link keeps the file at its own path inside this
 * version's dir, so every reader — older app versions included — sees an ordinary
 * file, and deleting either version leaves the other intact.
 * decisions/2026/12/16/dedupe-artifact-assets-with-hard-links.md
 */
function storeArtifactAsset(
	project: StorageProject,
	source: string,
	target: string,
	bytes: number,
	candidates: readonly SharedArtifactAsset[],
): boolean {
	const prior = bytes >= ARTIFACT_ASSET_REUSE_MIN_BYTES ? identicalStoredAsset(project, source, bytes, candidates) : null;
	if (prior) {
		try {
			linkSync(prior, target);
			// One inode now: its age has to be this publish's, or a cleanup by age
			// would take the newest version's file as early as the oldest's.
			const now = new Date();
			utimesSync(target, now, now);
			return true;
		} catch {
			// A filesystem without hard links (EXDEV, FAT, a share), or the copy just went away.
			rmSync(target, { force: true });
		}
	}
	copyFileSync(source, target);
	return false;
}

/** An earlier version's stored copy with the same bytes as `source`, if any; each inode is hashed once. */
function identicalStoredAsset(project: StorageProject, source: string, bytes: number, candidates: readonly SharedArtifactAsset[]): string | null {
	let sourceHash: string | null = null;
	const tried = new Set<string>();
	for (const candidate of candidates) {
		if (tried.size >= MAX_REUSE_CANDIDATES) break;
		if (candidate.bytes !== bytes || !isAbsolute(candidate.storedPath)) continue;
		const prior = ownArtifactStoreFile(project, candidate.storedPath);
		if (!prior) continue;
		try {
			const stat = lstatSync(prior);
			const inode = `${stat.dev}:${stat.ino}`;
			if (!stat.isFile() || stat.size !== bytes || tried.has(inode)) continue;
			tried.add(inode);
			sourceHash ??= sha256File(source);
			if (sha256File(prior) === sourceHash) return prior;
		} catch {
			// Pruned or unreadable: try the next one.
		}
	}
	return null;
}

/**
 * Copy one HTML artifact plus optional local assets. The download ZIP is built on
 * demand (`loadSharedArtifactDownload`), never stored: it would repeat every asset.
 *
 * One publish = one `shared-artifacts/<uuid>/` dir, unchanged by versioning:
 * grouping happens in the task record, never by reshaping the directory. A large
 * asset identical to one an earlier version stored is hard-linked, not copied.
 */
export function saveSharedArtifact(
	project: StorageProject,
	htmlPath: string,
	assetPaths: string[],
	title?: string,
	options?: SaveSharedArtifactOptions,
): SharedArtifact {
	const htmlStat = assertSourceFile(htmlPath);
	const sourceExt = extname(htmlPath).toLowerCase();
	const isText = TEXT_ARTIFACT_EXTS.has(sourceExt);
	if (sourceExt !== ".html" && !isText) {
		throw new SharedArtifactError(`Artifact must be an .html, .md or .txt file: ${htmlPath}`);
	}
	if (isText && assetPaths.length > 0) {
		throw new SharedArtifactError("A Markdown or text artifact takes no --assets — publish an .html report to bundle files");
	}
	if (assetPaths.length > MAX_SHARED_ARTIFACT_ASSETS) {
		throw new SharedArtifactError(`Too many artifact assets (max ${MAX_SHARED_ARTIFACT_ASSETS})`);
	}
	const seenNames = new Set<string>();
	const validatedAssets = assetPaths.map((path) => {
		const stat = assertSourceFile(path);
		const name = assetNameFor(htmlPath, path);
		const ext = extname(name).replace(/^\./, "").toLowerCase();
		if (!ASSET_EXTS.has(ext)) throw new SharedArtifactError(`Unsupported artifact asset type "${ext || "(none)"}": ${path}`);
		if (seenNames.has(name)) throw new SharedArtifactError(`Duplicate artifact asset name: ${name}`);
		seenNames.add(name);
		return { path, name, ext, stat };
	});
	// Every cap over every file before a single byte is copied, all violations in one message.
	const problems = artifactSizeProblems({
		page: { label: htmlPath, bytes: htmlStat.size },
		assets: validatedAssets.map(({ path, ext, stat }) => ({ label: path, bytes: stat.size, media: MEDIA_EXTS.has(ext) })),
	});
	if (problems.length) {
		const { headline, lines } = formatArtifactSizeProblems(problems);
		throw new SharedArtifactError(`${ARTIFACT_TOO_LARGE_PREFIX}${headline}\n  ${lines.join("\n  ")}`);
	}

	const source = readFileSync(htmlPath, "utf8");
	if (!isText) {
		const unplayable = unplayableMediaReferences(source, seenNames);
		if (unplayable.length) {
			throw new SharedArtifactError(`The report references media that would not play in the artifact:\n  - ${unplayable.join("\n  - ")}`);
		}
	}

	const id = crypto.randomUUID();
	const dir = `${artifactRoot(project)}/${id}`;
	const sourceName = safeBasename(htmlPath);
	const htmlName = isText ? `${sourceName.slice(0, -sourceExt.length) || "artifact"}.html` : sourceName;
	const storedPath = `${dir}/${htmlName}`;
	const baseTitle = htmlName.replace(/\.html$/i, "");
	const resolvedTitle = title?.trim() || baseTitle;
	// `--new` mints a key nothing can ever match, so the publish stands alone
	// while later plain publishes of the same title still group with each other.
	const groupKey = options?.forceNew
		? `new:${id}`
		: artifactGroupKey({ artifactId: options?.artifactId, title: resolvedTitle });
	try {
		mkdirSync(dir, { recursive: true });
		const html = injectArtifactThemeContract(isText ? textArtifactHtml(source, sourceExt, resolvedTitle) : source);
		writeFileSync(storedPath, html, "utf8");
		const candidates = validatedAssets.length && options?.reuseFrom ? options.reuseFrom(groupKey) : [];
		const assets: SharedArtifactAsset[] = validatedAssets.map(({ path, name, ext, stat }) => {
			const assetPath = resolvePath(dir, name);
			mkdirSync(dirname(assetPath), { recursive: true });
			if (storeArtifactAsset(project, path, assetPath, stat.size, candidates)) options?.onReuse?.({ name, bytes: stat.size });
			return { name, storedPath: assetPath, originalPath: path, mime: MIME_BY_EXT[ext], bytes: stat.size };
		});
		const record: SharedArtifact = {
			id,
			groupKey,
			version: 1,
			isUnread: true,
			kind: "html",
			title: resolvedTitle,
			name: htmlName,
			storedPath,
			originalPath: htmlPath,
			bytes: Buffer.byteLength(html),
			createdAt: Date.now(),
			assets,
		};
		return record;
	} catch (error) {
		rmSync(dir, { recursive: true, force: true });
		if (error instanceof SharedArtifactError) throw error;
		throw new SharedArtifactError(error instanceof Error ? error.message : String(error));
	}
}

const IN_PROJECT_ARTIFACT_RE = /\/\.dev3\/worktrees\/shared-artifacts\/[^/]+(?:\/|$)/;

/** A stored path may sit under the home root or a project's in-project root, whichever created it. */
function inProjectArtifactPath(path: string): boolean {
	return IN_PROJECT_ARTIFACT_RE.test(toPosixSeparators(path));
}

/** A path inside one of dev3's own `shared-artifacts/` stores, home or in-project. */
function isStoredArtifactPath(path: string): boolean {
	if (!isAbsolute(path)) return false;
	const storedPath = resolvePath(path);
	const worktreesRoot = `${resolvePath(DEV3_HOME, "worktrees")}${sep}`;
	const homeStored = storedPath.startsWith(worktreesRoot) && storedPath.includes(`${sep}shared-artifacts${sep}`);
	return homeStored || inProjectArtifactPath(storedPath);
}

function assertStoredArtifactRecord(artifact: SharedArtifact): string {
	const storedPath = resolvePath(artifact.storedPath);
	if (!isStoredArtifactPath(artifact.storedPath)) throw new SharedArtifactError("Invalid stored artifact path");
	const dir = dirname(storedPath);
	const artifactRoot = `${dir}${sep}`;
	for (const asset of artifact.assets) {
		if (!resolvePath(asset.storedPath).startsWith(artifactRoot)) throw new SharedArtifactError("Artifact asset escaped its directory");
	}
	if (artifact.bundlePath && dirname(resolvePath(artifact.bundlePath)) !== dir) {
		throw new SharedArtifactError("Artifact bundle escaped its directory");
	}
	return dir;
}

/**
 * The stored HTML path, validated. Handing it to the OS browser keeps the
 * artifact's relative asset references working — no data-URL rewriting needed.
 */
export function sharedArtifactHtmlPath(artifact: SharedArtifact): string {
	assertStoredArtifactRecord(artifact);
	if (!existsSync(artifact.storedPath)) throw new SharedArtifactError("Artifact file is missing");
	return artifact.storedPath;
}

/**
 * The remote tab link's scope: the artifact's own stored folder, so the page's
 * relative assets resolve as they do when the desktop hands the file to the OS.
 */
export function sharedArtifactLinkScope(artifact: SharedArtifact): FileLinkScope {
	// The record comes from the renderer, so only a real `<slug>/shared-artifacts/<uuid>/` folder of dev3's own qualifies.
	const page = realpathSync.native(resolvePath(sharedArtifactHtmlPath(artifact)));
	const inProjectFolder = IN_PROJECT_ARTIFACT_RE.test(toPosixSeparators(dirname(page)) + "/") && ARTIFACT_DIR_ID.test(basename(dirname(page)));
	if (inProjectFolder && FILE_LINK_PAGE_EXTS.has(fileLinkExt(page))) return { kind: "dir", root: dirname(page), entry: basename(page) };
	const parts = relative(realpathSync.native(resolvePath(DEV3_HOME, "worktrees")), dirname(page)).split(sep);
	const ownFolder = parts.length === 3 && !parts[0].startsWith(".") && !isAbsolute(parts[0]) && parts[1] === "shared-artifacts" && ARTIFACT_DIR_ID.test(parts[2]);
	if (!ownFolder || !FILE_LINK_PAGE_EXTS.has(fileLinkExt(page))) throw new SharedArtifactError("Invalid stored artifact path");
	return { kind: "dir", root: dirname(page), entry: basename(page) };
}

/** Read HTML plus copied assets for the sandboxed renderer. */
export function loadSharedArtifactContent(artifact: SharedArtifact): {
	html: string;
	assets: Array<{ name: string; mime: string; dataUrl: string }>;
} {
	assertStoredArtifactRecord(artifact);
	const html = readFileSync(artifact.storedPath, "utf8");
	// The media cleanup deletes large clips after 60 days: the page still opens without them.
	const assets = artifact.assets
		.filter((asset) => existsSync(asset.storedPath))
		.map((asset) => ({ name: asset.name, mime: asset.mime, data: readFileSync(asset.storedPath) }));
	const assetsByName = new Map(assets.map((asset) => [asset.name, asset]));
	const renderedDataUrls = new Map<string, string>();
	const rendering = new Set<string>();

	const localAssetName = (ownerName: string, value: string): string | null => {
		if (/^(?:data:|blob:|https?:|\/\/|#)/i.test(value)) return null;
		const clean = value.split(/[?#]/, 1)[0];
		let decoded: string;
		try { decoded = decodeURIComponent(clean); } catch { decoded = clean; }
		return posix.normalize(posix.join(posix.dirname(ownerName), decoded));
	};

	const renderDataUrl = (name: string): string | undefined => {
		const cached = renderedDataUrls.get(name);
		if (cached) return cached;
		const asset = assetsByName.get(name);
		if (!asset) return undefined;
		if (asset.mime !== "text/css") {
			const dataUrl = base64DataUrl(asset.mime, asset.data);
			renderedDataUrls.set(name, dataUrl);
			return dataUrl;
		}
		if (rendering.has(name)) throw new SharedArtifactError(`Circular CSS @import: ${name}`);

		rendering.add(name);
		try {
			let css = asset.data.toString("utf8").replace(
				/@import\s+(["'])(.*?)\1/gi,
				(match, quote: string, value: string) => {
					const importedName = localAssetName(asset.name, value);
					const dataUrl = importedName ? renderDataUrl(importedName) : undefined;
					return dataUrl ? `@import ${quote}${dataUrl}${quote}` : match;
				},
			);
			css = css.replace(
				/url\(\s*(["']?)(.*?)\1\s*\)/gi,
				(match, quote: string, value: string) => {
					const referencedName = localAssetName(asset.name, value);
					const dataUrl = referencedName ? renderDataUrl(referencedName) : undefined;
					return dataUrl ? `url(${quote}${dataUrl}${quote})` : match;
				},
			);
			const dataUrl = base64DataUrl(asset.mime, Buffer.from(css));
			renderedDataUrls.set(name, dataUrl);
			return dataUrl;
		} finally {
			rendering.delete(name);
		}
	};

	return {
		html,
		assets: assets.map((asset) => ({
			name: asset.name,
			mime: asset.mime,
			dataUrl: renderDataUrl(asset.name)!,
		})),
	};
}

/** Strip control, separator and Windows-illegal characters so a title is a safe download stem. */
function sanitizeDownloadStem(raw: string): string {
	return (raw ?? "")
		.replace(/[\0-\x1f\x7f]/g, " ")
		.replace(/[<>:"/\\|?*]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^\.+/, "")
		.replace(/[.\s]+$/, "")
		.slice(0, 100)
		.trim();
}

export type SharedArtifactDownloadKind = "html" | "zip";

type DownloadPlan =
	| { kind: "html"; html: string }
	| { kind: "zip"; reason: string };

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * One self-contained HTML file whenever the page embeds every copied file; the
 * ZIP only for genuine attachments. The template's own CSS, JS and icon are
 * referenced from the page, so they fold in like any stylesheet or image.
 * The ZIP stays when a file is video or audio (data-URI playback is unreliable
 * in WebKit and unseekable), when the page never references it statically (a
 * download link, a path built at runtime), or when a reference survives folding.
 * decisions/2026/10/05/artifact-download-standalone-html.md
 */
function planSharedArtifactDownload(artifact: SharedArtifact): DownloadPlan {
	const dir = assertStoredArtifactRecord(artifact);
	const html = readFileSync(artifact.storedPath, "utf8");
	// The media cleanup may have deleted some assets: plan with the ones still on disk.
	const present = artifact.assets.filter((asset) => existsSync(asset.storedPath));
	if (present.length === 0) return { kind: "html", html };
	const media = present.find((asset) => /^(?:video|audio)\//.test(asset.mime));
	if (media) return { kind: "zip", reason: `${media.name} is video or audio` };

	const byPath = new Map(present.map((asset) => [resolvePath(asset.storedPath), asset]));
	const folded = inlineHtmlSource(html, dir, (path) => {
		const asset = byPath.get(resolvePath(path));
		return asset ? readFileSync(asset.storedPath) : null;
	});
	const embedded = new Set(folded.state.inlined.map((ref) => ref.resolved && resolvePath(ref.resolved)));
	for (const [path, asset] of byPath) {
		if (!embedded.has(path)) return { kind: "zip", reason: `${asset.name} is not embedded by the page` };
	}
	// A name right after a quote, `(` or `=` is a reference; prose and comments that
	// merely mention it are not. Base64 has no ".", so data URIs never match.
	for (const asset of present) {
		const leftover = new RegExp(`["'(=](?:\\.\\/)?${escapeRegExp(asset.name)}(?=["')?#\\s>])`);
		if (leftover.test(folded.html)) return { kind: "zip", reason: `${asset.name} is still referenced as a file` };
	}
	return { kind: "html", html: folded.html };
}

/** The page plus every asset still on disk, at its relative path — what the stored ZIP used to hold. */
function buildArtifactZip(artifact: SharedArtifact, html: string): Uint8Array {
	return createZip([
		{ name: artifact.name || basename(artifact.storedPath), data: new TextEncoder().encode(html) },
		...artifact.assets
			.filter((asset) => existsSync(asset.storedPath))
			.map((asset) => ({ name: asset.name, data: new Uint8Array(readFileSync(asset.storedPath)) })),
	]);
}

/** What the download button hands over — the viewer labels the button with it. */
export function sharedArtifactDownloadKind(artifact: SharedArtifact): SharedArtifactDownloadKind {
	return planSharedArtifactDownload(artifact).kind;
}

/** Human-friendly download name from the artifact title, not the stored HTML basename. */
export function sharedArtifactDownloadName(artifact: SharedArtifact, kind: SharedArtifactDownloadKind): string {
	const ext = kind === "zip" ? ".zip" : ".html";
	const fromTitle = sanitizeDownloadStem(artifact.title);
	const fallback = basename(artifact.name || artifact.storedPath).replace(/\.html$/i, "");
	return `${fromTitle || fallback || "artifact"}${ext}`;
}

/** Read the portable download: one standalone HTML, or the ZIP when attachments need it. */
export function loadSharedArtifactDownload(artifact: SharedArtifact): {
	fileName: string;
	mime: "application/zip" | "text/html";
	base64: string;
} {
	const plan = planSharedArtifactDownload(artifact);
	return {
		fileName: sharedArtifactDownloadName(artifact, plan.kind),
		mime: plan.kind === "zip" ? "application/zip" : "text/html",
		base64: plan.kind === "zip"
			? Buffer.from(buildArtifactZip(artifact, readFileSync(artifact.storedPath, "utf8"))).toString("base64")
			: Buffer.from(plan.html, "utf8").toString("base64"),
	};
}
