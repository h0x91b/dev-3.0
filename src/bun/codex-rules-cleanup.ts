import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "./logger";

const log = createLogger("codex-rules-cleanup");

const DEV3_RULES_HEADER = "# Managed by dev3 and rewritten on every start. Put your own rules in another file.";

/**
 * Delete the `rules/dev3.rules` file older dev3 versions wrote. Only a file that
 * starts with dev3's header is removed; `default.rules` and any other file stay.
 */
export function removeCodexDev3Rules(codexHome: string): void {
	const path = join(codexHome, "rules", "dev3.rules");
	try {
		if (!existsSync(path)) return;
		if (!readFileSync(path, "utf-8").startsWith(DEV3_RULES_HEADER)) return;
		unlinkSync(path);
		log.info("Removed the Codex dev3 rules file", { path });
	} catch (err) {
		log.warn("Failed to remove the Codex dev3 rules file (non-fatal)", { path, error: String(err) });
	}
}
