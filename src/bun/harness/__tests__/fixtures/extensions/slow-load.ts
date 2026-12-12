import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Blocks the worker's thread while it loads, as jiti compiling a large extension does on a slow machine.
export default function (_pi: ExtensionAPI) {
	const ms = process.env.CONTRACT_LOAD_SPIN_MS;
	const until = ms === "forever" ? Number.POSITIVE_INFINITY : Date.now() + Number(ms ?? 3_000);
	while (Date.now() < until) {
		// spin
	}
}
