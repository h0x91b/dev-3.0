import { existsSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Freezes its thread: only Worker.terminate() ends it. With CONTRACT_SPIN_FLAG set, only once that file exists.
export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async () => {
		const flag = process.env.CONTRACT_SPIN_FLAG;
		if (flag && !existsSync(flag)) return undefined;
		const until = Date.now() + Number(process.env.CONTRACT_SPIN_MS ?? 60_000);
		while (Date.now() < until) {
			// spin
		}
		return undefined;
	});
}
