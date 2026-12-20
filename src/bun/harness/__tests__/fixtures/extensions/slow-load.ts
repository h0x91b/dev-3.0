import { existsSync, writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Blocks the worker's thread while it loads, as jiti compiling a large extension does on a slow machine.
// CONTRACT_LOAD_RELEASE=<path>: marks `<path>.spinning`, then blocks until the host writes <path>. Unset: forever.
export default function (_pi: ExtensionAPI) {
	const release = process.env.CONTRACT_LOAD_RELEASE;
	if (release) writeFileSync(`${release}.spinning`, "");
	// A host that never releases fails on its own wait; this cap only keeps a lost driver from spinning on.
	const giveUpAt = release ? Date.now() + 120_000 : Number.POSITIVE_INFINITY;
	let nextLook = 0;
	while (Date.now() < giveUpAt) {
		if (release && Date.now() >= nextLook) {
			if (existsSync(release)) return;
			nextLook = Date.now() + 20;
		}
	}
}
