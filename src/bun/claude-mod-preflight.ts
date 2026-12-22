/**
 * Whether Claude starts with dev3's mod. An organization can forbid `--plugin-dir` (`disableSideloadFlags`), and Claude
 * then exits at startup, so the flag is passed only after both looks: the policy files, and a `plugin list` run with
 * the very flag, which starts no session and takes about 0.1 s. Not cached: a policy arrives while dev3 runs.
 */
import { readdirSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { createLogger } from "./logger";
import { spawn } from "./spawn";

const log = createLogger("claude-mod");
const PREFLIGHT_TIMEOUT_MS = 3_000;
const POLICY_KEY = "disableSideloadFlags";

function managedFolder(platform: NodeJS.Platform): string {
	if (platform === "darwin") return "/Library/Application Support/ClaudeCode";
	return platform === "win32" ? "C:\\Program Files\\ClaudeCode" : "/etc/claude-code";
}

/** Policy files that can carry the key: the machine's, the device manager's and the account's downloaded one. */
export function claudePolicyFiles(configDir: string, platform: NodeJS.Platform = process.platform, managed = managedFolder(platform)): string[] {
	const dropIns = join(managed, "managed-settings.d");
	const files = [join(managed, "managed-settings.json"), join(configDir, "remote-settings.json")];
	try {
		files.push(...readdirSync(dropIns).map((name) => join(dropIns, name)));
	} catch {
		// No drop-ins.
	}
	if (platform === "darwin") {
		const plist = "com.anthropic.claudecode.plist";
		files.push(join("/Library/Managed Preferences", plist), join("/Library/Managed Preferences", userInfo().username, plist));
	}
	return files;
}

/** Any mention counts: without the flag Claude works as before, with it a forbidden one does not start. */
export function policyMentionsSideloading(files: readonly string[]): boolean {
	return files.some((file) => {
		try {
			return readFileSync(file).includes(POLICY_KEY);
		} catch {
			return false;
		}
	});
}

export async function claudeAcceptsMod(binary: string, modDir: string, env: Record<string, string | undefined> = {}): Promise<boolean> {
	const configDir = env.CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
	if (policyMentionsSideloading(claudePolicyFiles(configDir))) {
		log.info("The organization's Claude policy names sideloaded plugins; dev3's mod is not used");
		return false;
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	let proc: ReturnType<typeof spawn> | undefined;
	try {
		proc = spawn([binary, "--plugin-dir", modDir, "plugin", "list", "--json"], { env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
		const [output, exitCode] = await Promise.race([
			Promise.all([new Response(proc.stdout as ReadableStream).text(), proc.exited]),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`no answer in ${PREFLIGHT_TIMEOUT_MS} ms`)), PREFLIGHT_TIMEOUT_MS);
			}),
		]);
		const plugins = exitCode === 0 ? (JSON.parse(output) as { installPath?: string; enabled?: boolean }[]) : [];
		const accepted = plugins.some((plugin) => plugin.installPath === modDir && plugin.enabled === true);
		if (!accepted) log.info("Claude does not load dev3's mod", { exitCode });
		return accepted;
	} catch (error) {
		try {
			proc?.kill(9);
		} catch {
			// Already gone.
		}
		log.warn("Could not check whether Claude loads dev3's mod; it is not used", { error: String(error) });
		return false;
	} finally {
		clearTimeout(timer);
	}
}
