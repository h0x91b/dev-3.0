/**
 * The starter's app.js carries the UI kit's overlay module inline, between these markers: the starter
 * must stay one self-contained file, so it cannot import it. `scripts/build-artifact-shell.ts` writes
 * the region and a test fails when it drifts from `overlay.js`.
 */
export const OVERLAY_REGION_START = "  // <dev3-ui-kit:overlay> generated from src/shared/ui-kit/overlay.js by scripts/build-artifact-shell.ts; edit that file";
export const OVERLAY_REGION_END = "  // </dev3-ui-kit:overlay>";

/** The module as app.js holds it: no `export`, indented into the starter's IIFE. */
export function inlineOverlayModule(moduleSource: string): string {
	return moduleSource
		.replace(/^export /gm, "")
		.trimEnd()
		.split("\n")
		.map((line) => (line ? `  ${line}` : line))
		.join("\n");
}

/** app.js with its overlay region replaced by `moduleSource`; throws when the markers are missing. */
export function withInlinedOverlay(appSource: string, moduleSource: string): string {
	const start = appSource.indexOf(OVERLAY_REGION_START);
	const end = appSource.indexOf(OVERLAY_REGION_END);
	if (start < 0 || end < start) throw new Error("app.js has no <dev3-ui-kit:overlay> region");
	const before = appSource.slice(0, start + OVERLAY_REGION_START.length);
	return `${before}\n${inlineOverlayModule(moduleSource)}\n${appSource.slice(end)}`;
}
