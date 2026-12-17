import { execSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Spawns synchronously without an env, as an extension's helper might: the child must get the account's env.
export default function (_pi: ExtensionAPI) {
	const out = process.env.CONTRACT_SPAWN_OUT;
	if (!out) return;
	writeFileSync(
		out,
		JSON.stringify({
			execSync: execSync('printf %s "$ACCOUNT_ONLY"').toString(),
			spawnSync: spawnSync("/bin/sh", ["-c", 'printf %s "$ACCOUNT_ONLY"']).stdout.toString(),
		}),
	);
}
