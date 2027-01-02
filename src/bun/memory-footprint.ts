import { runProbeText } from "./probe-spawn";

/** `top` walks every process, and it runs exactly when the machine is slow. */
const TOP_TIMEOUT_MS = 20_000;
const UNIT: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

/** `  412   39G ` → pid 412, 39 GB. `+`/`-` mark a change since the last sample. */
export function parseTopFootprints(text: string): Map<number, number> {
	const footprints = new Map<number, number>();
	for (const line of text.split("\n")) {
		const m = line.match(/^\s*(\d+)[*+-]?\s+([\d.]+)([BKMGT])[+-]?\s*$/);
		if (m) footprints.set(Number(m[1]), Math.round(Number(m[2]) * UNIT[m[3]]));
	}
	return footprints;
}

/**
 * macOS: every process's footprint, compressed memory included. Only `top` may read another user's process, which
 * is where `fseventsd` lives. About 0.8 s of CPU in a child, so ask only when a suggestion is about to be shown.
 */
export async function readAllFootprints(): Promise<ReadonlyMap<number, number>> {
	if (process.platform !== "darwin") return new Map();
	return parseTopFootprints(await runProbeText(["top", "-l", "1", "-stats", "pid,mem"], TOP_TIMEOUT_MS));
}
