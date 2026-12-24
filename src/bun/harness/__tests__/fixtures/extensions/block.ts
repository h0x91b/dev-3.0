import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Blocks the worker's thread once, at its turn's first tool call, as WATCHDOG_BLOCK says: a number of ms, `flag` (a loop
// until WATCHDOG_RELEASE exists), `fifo` (a read that never returns to JS), or `sync` (a command run synchronously).
export default function (pi: ExtensionAPI) {
	let blocked = false;
	pi.on("tool_call", async () => {
		if (blocked) return undefined;
		blocked = true;
		const { WATCHDOG_BLOCK: how = "0", WATCHDOG_RELEASE: release = "" } = process.env;
		writeFileSync(`${release}.blocking`, String(Date.now()));
		if (how === "fifo") readFileSync(`${release}.fifo`);
		else if (how === "sync") {
			try {
				execSync(`sleep 600; echo late > ${JSON.stringify(`${release}.sync-late`)}`);
			} catch (error) {
				writeFileSync(`${release}.sync-error`, String((error as { code?: string }).code));
			}
		} else {
			const until = how === "flag" ? Number.POSITIVE_INFINITY : Date.now() + Number(how);
			let nextLook = 0;
			while (Date.now() < until) {
				if (how !== "flag" || Date.now() < nextLook) continue;
				if (existsSync(release)) break;
				nextLook = Date.now() + 20;
			}
		}
		return undefined;
	});
}
