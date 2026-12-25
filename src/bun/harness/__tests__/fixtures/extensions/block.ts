import { existsSync, writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Blocks the worker's thread once, at its turn's first tool call, in a loop until WATCHDOG_RELEASE exists.
export default function (pi: ExtensionAPI) {
	let blocked = false;
	pi.on("tool_call", async () => {
		if (blocked) return undefined;
		blocked = true;
		const { WATCHDOG_RELEASE: release = "" } = process.env;
		writeFileSync(`${release}.blocking`, String(Date.now()));
		let nextLook = 0;
		for (;;) {
			if (Date.now() < nextLook) continue;
			if (existsSync(release)) break;
			nextLook = Date.now() + 20;
		}
		return undefined;
	});
}
