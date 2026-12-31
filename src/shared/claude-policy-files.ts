import { readdirSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

/** Machine, device manager and downloaded account policy. A permission wait needs a complete inventory. */
export function claudePolicyFiles(configDir: string, { strict = false } = {}): string[] {
	const { platform } = process;
	const managed = platform === "darwin" ? "/Library/Application Support/ClaudeCode" : platform === "win32" ? "C:\\Program Files\\ClaudeCode" : "/etc/claude-code";
	const dropIns = join(managed, "managed-settings.d");
	const files = [join(managed, "managed-settings.json"), join(configDir, "remote-settings.json")];
	try {
		files.push(...readdirSync(dropIns).map((name) => join(dropIns, name)));
	} catch (error) {
		if (strict && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	if (platform === "darwin") {
		const plist = "com.anthropic.claudecode.plist";
		files.push(join("/Library/Managed Preferences", plist), join("/Library/Managed Preferences", userInfo().username, plist));
	}
	return files;
}
