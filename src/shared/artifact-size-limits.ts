import {
	MAX_SHARED_ARTIFACT_ASSET_BYTES,
	MAX_SHARED_ARTIFACT_ASSETS_TOTAL_BYTES,
	MAX_SHARED_ARTIFACT_HTML_BYTES,
	MAX_SHARED_ARTIFACT_MEDIA_BYTES,
	MAX_SHARED_ARTIFACT_MEDIA_TOTAL_BYTES,
} from "./types/shared-media";

/**
 * Every size cap a published artifact answers to, checked in one pass so a publish
 * names ALL offending files at once instead of failing on them one by one. The CLI
 * runs it before anything is sent; the app runs it again before anything is copied.
 */

/** Marks a size refusal in an app error so the CLI exits with its dedicated code. */
export const ARTIFACT_TOO_LARGE_PREFIX = "artifact-too-large: ";

export type ArtifactSizeScope = "page" | "asset" | "media" | "media-total" | "asset-total";

export interface ArtifactSizeProblem {
	scope: ArtifactSizeScope;
	/** The file as the author named it; empty for a combined total. */
	label: string;
	bytes: number;
	limit: number;
}

export interface ArtifactSizeInput {
	page: { label: string; bytes: number };
	assets: ReadonlyArray<{ label: string; bytes: number; media: boolean }>;
}

export function artifactSizeProblems({ page, assets }: ArtifactSizeInput): ArtifactSizeProblem[] {
	const problems: ArtifactSizeProblem[] = [];
	if (page.bytes > MAX_SHARED_ARTIFACT_HTML_BYTES) {
		problems.push({ scope: "page", label: page.label, bytes: page.bytes, limit: MAX_SHARED_ARTIFACT_HTML_BYTES });
	}
	let mediaBytes = 0;
	let assetBytes = 0;
	for (const asset of assets) {
		assetBytes += asset.bytes;
		if (asset.media) mediaBytes += asset.bytes;
		const limit = asset.media ? MAX_SHARED_ARTIFACT_MEDIA_BYTES : MAX_SHARED_ARTIFACT_ASSET_BYTES;
		if (asset.bytes > limit) problems.push({ scope: asset.media ? "media" : "asset", label: asset.label, bytes: asset.bytes, limit });
	}
	if (mediaBytes > MAX_SHARED_ARTIFACT_MEDIA_TOTAL_BYTES) {
		problems.push({ scope: "media-total", label: "", bytes: mediaBytes, limit: MAX_SHARED_ARTIFACT_MEDIA_TOTAL_BYTES });
	}
	if (assetBytes > MAX_SHARED_ARTIFACT_ASSETS_TOTAL_BYTES) {
		problems.push({ scope: "asset-total", label: "", bytes: assetBytes, limit: MAX_SHARED_ARTIFACT_ASSETS_TOTAL_BYTES });
	}
	return problems;
}

/** "16 MB" / "2.7 MB" — the unit a size error has to speak to be actionable. */
export function formatArtifactMegabytes(bytes: number): string {
	const value = bytes / 1024 / 1024;
	return `${value >= 10 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)} MB`;
}

/** A size just over its cap rounds to the cap itself; exact bytes keep "16 MB (max 16 MB)" from happening. */
function sizeOverLimit(bytes: number, limit: number): string {
	const rounded = formatArtifactMegabytes(bytes);
	return rounded === formatArtifactMegabytes(limit) ? `${bytes.toLocaleString("en-US")} bytes` : rounded;
}

function problemLine(problem: ArtifactSizeProblem): string {
	const size = sizeOverLimit(problem.bytes, problem.limit);
	const max = formatArtifactMegabytes(problem.limit);
	switch (problem.scope) {
		case "page": return `${problem.label} is ${size} (max ${max} for the page itself)`;
		case "asset": return `${problem.label} is ${size} (max ${max} per file)`;
		case "media": return `${problem.label} is ${size} (max ${max} per clip)`;
		case "media-total": return `video and audio total ${size} (max ${max} combined)`;
		case "asset-total": return `all bundled files total ${size} (max ${max} combined)`;
	}
}

const FIXES: Record<ArtifactSizeScope, string> = {
	page: "Move large inline data (base64 images, embedded JSON) out of the page into separate files.",
	asset: "Downscale or recompress the image (WebP or JPEG), or split the file.",
	media: "Shorten the clip, or re-encode it at a lower bitrate or resolution.",
	"media-total": "Publish fewer clips, or keep one format per clip instead of several.",
	"asset-total": "Bundle fewer or smaller files.",
};

/** One headline, one line per problem, then the fixes that apply — nothing was stored when this is shown. */
export function formatArtifactSizeProblems(problems: readonly ArtifactSizeProblem[]): { headline: string; lines: string[] } {
	const scopes = [...new Set(problems.map((problem) => problem.scope))];
	return {
		headline: "Artifact is over the size limit, so nothing was published:",
		lines: [...problems.map((problem) => `- ${problemLine(problem)}`), ...scopes.map((scope) => FIXES[scope])],
	};
}
