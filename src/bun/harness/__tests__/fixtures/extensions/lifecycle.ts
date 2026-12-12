import { appendFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Logs what an MCP-style extension sees: connect on session_start, close on session_shutdown.
export default function (pi: ExtensionAPI) {
	const log = (line: string) => appendFileSync(process.env.CONTRACT_LIFECYCLE_LOG ?? "/dev/null", `${line}\n`);
	pi.on("session_start", () => log("start"));
	pi.on("session_shutdown", () => log("shutdown"));
}
