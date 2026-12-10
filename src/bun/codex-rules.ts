import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cliCommandSpecs } from "../cli/help";
import { buildCodexDev3Rules, CODEX_DEV3_RULES_FILE, CODEX_DEV3_RULES_HEADER } from "../shared/codex-exec-policy";
import { POSIX_DEV3_CLI, resolveDev3CliPath, WINDOWS_DEV3_CLI_BASENAME } from "../shared/dev3-cli-path";
import { createLogger } from "./logger";

const log = createLogger("codex-rules");

/** Every way an agent may name the dev3 CLI as the first word of a command. */
export function dev3CliSpellings(userHome: string, platform: NodeJS.Platform = process.platform): string[] {
	if (platform === "win32") return ["dev3", WINDOWS_DEV3_CLI_BASENAME, resolveDev3CliPath({ platform })];
	return ["dev3", POSIX_DEV3_CLI, POSIX_DEV3_CLI.replace(/^~/, userHome)];
}

export function codexDev3RulesContent(userHome: string, platform: NodeJS.Platform = process.platform): string {
	return buildCodexDev3Rules(cliCommandSpecs(), dev3CliSpellings(userHome, platform));
}

/**
 * Write `<codexHome>/rules/dev3.rules`. The file is dev3's alone: Codex saves the
 * user's own approvals into `default.rules`, which this never reads or touches.
 */
export function ensureCodexDev3Rules(codexHome: string, userHome: string, platform: NodeJS.Platform = process.platform): void {
	const path = join(codexHome, "rules", CODEX_DEV3_RULES_FILE);
	const wanted = codexDev3RulesContent(userHome, platform);
	try {
		let existing: string | null = null;
		try {
			existing = readFileSync(path, "utf-8");
		} catch (err) {
			// Only a missing file is ours to write; an unreadable one may be the user's.
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
				log.info("Codex dev3.rules is unreadable, left untouched", { path });
				return;
			}
		}
		if (existing === wanted) return;
		if (existing !== null && !existing.startsWith(CODEX_DEV3_RULES_HEADER)) {
			log.info("Codex dev3.rules is not dev3's, left untouched", { path });
			return;
		}
		mkdirSync(join(codexHome, "rules"), { recursive: true });
		writeFileSync(path, wanted, "utf-8");
		log.info("Codex dev3 rules written", { path });
	} catch (err) {
		log.warn("Failed to write the Codex dev3 rules (non-fatal)", { path, error: String(err) });
	}
}

/** Delete the file only when it starts with dev3's header; any other file is the user's. */
export function removeCodexDev3Rules(codexHome: string): void {
	const path = join(codexHome, "rules", CODEX_DEV3_RULES_FILE);
	try {
		if (!existsSync(path)) return;
		if (!readFileSync(path, "utf-8").startsWith(CODEX_DEV3_RULES_HEADER)) return;
		unlinkSync(path);
		log.info("Codex dev3 rules removed", { path });
	} catch (err) {
		log.warn("Failed to remove the Codex dev3 rules (non-fatal)", { path, error: String(err) });
	}
}

/**
 * macOS: the dev3 CLI guards on CODEX_SANDBOX, which only Codex's macOS sandbox sets, so the
 * rules would prompt in Bypass too and go. Linux and Windows have no such signal and keep them.
 */
export function syncCodexDev3Rules(codexHome: string, userHome: string, platform: NodeJS.Platform = process.platform): void {
	if (platform === "darwin") removeCodexDev3Rules(codexHome);
	else ensureCodexDev3Rules(codexHome, userHome, platform);
}
