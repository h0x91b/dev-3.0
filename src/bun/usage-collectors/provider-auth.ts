import { readFileSync } from "node:fs";
import { parseProviderAuthTypes } from "../../shared/agent-billing";

/**
 * Provider → login kind from an OpenCode/pi `auth.json`; only `type` is read, never a credential.
 * A missing file means no stored login; an unreadable or broken one is `null`, no evidence.
 */
export function readProviderAuthTypes(path: string): Map<string, string> | null {
	let text: string;
	try { text = readFileSync(path, "utf8"); }
	catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? new Map() : null; }
	try { return parseProviderAuthTypes(JSON.parse(text)); }
	catch { return null; }
}
