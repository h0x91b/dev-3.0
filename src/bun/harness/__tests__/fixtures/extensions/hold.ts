import { appendFileSync, existsSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Holds one setup stage open (CONTRACT_HOLD_STAGE) so a test can cancel inside it.
export default function (pi: ExtensionAPI) {
	const stage = process.env.CONTRACT_HOLD_STAGE;
	const hold = async (name: string) => {
		if (name !== stage) return;
		// With CONTRACT_HOLD_FLAG set, hold only once that file exists: a warm turn loads the extension first.
		const flag = process.env.CONTRACT_HOLD_FLAG;
		if (flag && !existsSync(flag)) return;
		appendFileSync(process.env.CONTRACT_HOLD_MARKER ?? "/dev/null", `${name}\n`);
		// "forever": a handler that never settles.
		if (process.env.CONTRACT_HOLD_MS === "forever") await new Promise(() => {});
		// CONTRACT_HOLD_RELEASE=<path>: held until the test writes that file, not for a time.
		const release = process.env.CONTRACT_HOLD_RELEASE;
		if (release) {
			while (!existsSync(release)) await new Promise((resolve) => setTimeout(resolve, 10));
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, Number(process.env.CONTRACT_HOLD_MS ?? 1_500)));
	};
	pi.on("session_start", () => hold("session_start"));
	pi.on("input", async () => {
		await hold("input");
		return { action: "continue" as const };
	});
	pi.on("before_agent_start", async () => {
		await hold("before_agent_start");
		return undefined;
	});
}
