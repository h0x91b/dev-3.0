const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

/**
 * Spans of characters a path may contain. Every attachment path lies inside one
 * span, and each span holds at most one match, so the scanners below are linear.
 * A single regex cannot be: its greedy body backtracks once per `/` (#2476).
 */
const PATH_SPAN_RE = /[^\n"'<>]+/g;
const IMAGE_EXTENSION_AT_RE = /\.(?:png|jpe?g|gif|webp|bmp|svg)/iy;
const UPLOAD_MARKER_RE = /\/uploads\/upload-\d+-[0-9a-f]{4}-/gi;
const ALNUM_RE = /[A-Za-z0-9]/;
const MAX_UPLOAD_EXTENSION_LENGTH = 16;

function collectFromSpans(text: string, matchSpan: (span: string) => string | null): string[] {
	if (!text) return [];
	const results = new Set<string>();
	PATH_SPAN_RE.lastIndex = 0;
	let span: RegExpExecArray | null;
	while ((span = PATH_SPAN_RE.exec(text)) !== null) {
		const match = matchSpan(span[0]);
		if (match) results.add(match);
	}
	return [...results];
}

/**
 * An absolute path ending in an image extension, from the span's first `/` to
 * its last extension. Spaces are allowed ("/Users/foo/Screenshot 2026-03-04.png").
 */
function matchImagePath(span: string): string | null {
	const start = span.indexOf("/");
	if (start === -1) return null;
	for (let dot = span.lastIndexOf("."); dot >= start + 2; dot = span.lastIndexOf(".", dot - 1)) {
		IMAGE_EXTENSION_AT_RE.lastIndex = dot;
		if (IMAGE_EXTENSION_AT_RE.test(span)) return span.slice(start, IMAGE_EXTENSION_AT_RE.lastIndex);
	}
	return null;
}

/**
 * A path under the worktree uploads dir (`.../uploads/upload-<ts>-<hex>-<name>.<ext>`),
 * so plain paths mentioned in prose (e.g. `/Users/me/src/foo.ts`) don't render as chips.
 */
function matchUploadPath(span: string): string | null {
	const start = span.indexOf("/");
	if (start === -1) return null;
	UPLOAD_MARKER_RE.lastIndex = start + 1;
	const marker = UPLOAD_MARKER_RE.exec(span);
	if (!marker) return null;
	const nameStart = marker.index + marker[0].length;
	let dot = span.lastIndexOf(".");
	while (dot > nameStart && !ALNUM_RE.test(span[dot + 1] ?? "")) dot = span.lastIndexOf(".", dot - 1);
	if (dot <= nameStart) return null;
	let end = dot + 1;
	while (end < span.length && end - dot <= MAX_UPLOAD_EXTENSION_LENGTH && ALNUM_RE.test(span[end])) end++;
	return span.slice(start, end);
}

/**
 * Extract absolute image paths from text.
 * Returns a deduplicated array of paths.
 */
export function extractImagePaths(text: string): string[] {
	return collectFromSpans(text, matchImagePath);
}

/**
 * Extract non-image uploaded file paths (e.g. pasted-text.txt) from text.
 * Returns a deduplicated array of paths.
 */
export function extractFilePaths(text: string): string[] {
	return collectFromSpans(text, matchUploadPath).filter((path) => !isImagePath(path));
}

/** Remove an image path from text (handles both whole-line and inline). */
export function removeImagePath(text: string, pathToRemove: string): string {
	// First try removing as a whole line
	const lines = text.split("\n");
	const filtered = lines.filter((line) => line.trim() !== pathToRemove);
	if (filtered.length < lines.length) {
		return filtered.join("\n").replace(/\n{3,}/g, "\n\n");
	}
	// Otherwise remove inline occurrence
	return text.replaceAll(pathToRemove, "").replace(/  +/g, " ").replace(/\n{3,}/g, "\n\n");
}

/** Check if a file path ends with a known image extension. */
export function isImagePath(path: string): boolean {
	return IMAGE_EXTENSIONS.test(path);
}
