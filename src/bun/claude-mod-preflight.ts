/**
 * Whether Claude starts with dev3's mod and runs it. An organization can forbid `--plugin-dir` (`disableSideloadFlags`),
 * and Claude then exits at startup, so the flag is passed only after both looks: the policy files, and a `plugin list`
 * run with the very flag. Not cached: a policy arrives while dev3 runs. That list also calls a module enabled which the
 * engine refuses to run, so `plugin validate` answers for the code, once per Claude binary and mod. Neither starts a
 * session; each takes about 0.1 s.
 */
import { readdirSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { launchClaudeConfigLocation } from "../shared/claude-config-dir";
import { binaryFingerprint } from "./binary-fingerprint";
import { createLogger } from "./logger";
import { spawn, spawnSync } from "./spawn";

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

const EXPLICITLY_ALLOWED = new RegExp(`"${POLICY_KEY}"\\s*:\\s*false\\b|<key>${POLICY_KEY}</key>\\s*<false\\s*/>`, "g");

/** A device manager's file is a binary plist: only macOS's own tool turns its values into text. */
function policyText(file: string): string {
	const raw = readFileSync(file);
	if (!raw.includes(POLICY_KEY) || !raw.subarray(0, 6).equals(Buffer.from("bplist"))) return raw.toString("utf8");
	const xml = spawnSync(["/usr/bin/plutil", "-convert", "xml1", "-o", "-", file], { stdout: "pipe", stderr: "ignore", timeout: PREFLIGHT_TIMEOUT_MS });
	return xml.exitCode === 0 ? String(xml.stdout) : raw.toString("latin1");
}

/** Any mention but an explicit `false` counts: without the flag Claude works as before, with it a forbidden one does not start. */
export function policyForbidsSideloading(files: readonly string[]): boolean {
	return files.some((file) => {
		try {
			return policyText(file).replace(EXPLICITLY_ALLOWED, "").includes(POLICY_KEY);
		} catch {
			return false;
		}
	});
}

/**
 * Why a Claude launch goes without the mod. `policy`: the organization forbids it, and nothing may work around that.
 * `unsupported`: not a plain `claude`, or a version too old. `cli`: the `dev3` command the mod calls is missing or another
 * dev3's. `broken`: this Claude refuses the mod's code. `unknown`: it could not be checked.
 */
export type ClaudeModRefusal = "policy" | "unsupported" | "cli" | "broken" | "unknown";

type Env = Record<string, string | undefined>;

/** Null: the launch may carry the mod. */
export async function claudeModRefusal(binary: string, modDir: string, env: Env = {}): Promise<ClaudeModRefusal | null> {
	const configDir = launchClaudeConfigLocation(env, process.env, homedir()).dir;
	const refusal = policyForbidsSideloading(claudePolicyFiles(configDir)) ? "policy" : (await refusedFlag(binary, modDir, env)) ?? (await refusedCode(binary, modDir, env));
	if (refusal) log.info("Claude starts without dev3's mod", { refusal });
	return refusal;
}

async function refusedFlag(binary: string, modDir: string, env: Env): Promise<ClaudeModRefusal | null> {
	const answer = await ask([binary, "--plugin-dir", modDir, "plugin", "list", "--json"], env);
	// Claude names the setting when it exits over it, wherever the policy came from.
	if (answer && answer.exitCode !== 0 && answer.output.includes(POLICY_KEY)) return "policy";
	if (answer?.exitCode !== 0) return "unknown";
	try {
		const plugins = JSON.parse(answer.stdout) as { installPath?: string; enabled?: boolean }[];
		return plugins.some((plugin) => plugin.installPath === modDir && plugin.enabled === true) ? null : "unknown";
	} catch {
		return "unknown";
	}
}

/** The mod's folder is named by its content, so it stands for the code. */
const validated = new Map<string, "valid" | "broken">();

async function refusedCode(binary: string, modDir: string, env: Env): Promise<ClaudeModRefusal | null> {
	const key = `${binaryFingerprint(binary)}\n${modDir}`;
	let verdict = validated.get(key);
	if (!verdict) {
		const answer = await ask([binary, "plugin", "validate", modDir], env);
		if (!answer) return "unknown";
		verdict = answer.exitCode === 0 ? "valid" : "broken";
		validated.set(key, verdict);
		if (verdict === "broken") log.warn("Claude refuses the code of dev3's mod", { modDir, output: answer.output.slice(0, 2_000) });
	}
	return verdict === "broken" ? "broken" : null;
}

export function resetClaudeModValidationForTests(): void {
	validated.clear();
}

type Answer = { exitCode: number; stdout: string; output: string };

/** Null when it gave no answer twice: a busy machine's one timeout would cost the session its messages until a restart. */
async function ask(argv: string[], env: Env): Promise<Answer | null> {
	return (await askOnce(argv, env)) ?? (await askOnce(argv, env));
}

/** A refused variable is quoted with its value, which may be a key or a token. */
const withoutValue = (error: unknown): string => String(error).replace(/\bReceived\b[\s\S]*/, "Received a value that is not logged");

async function askOnce(argv: string[], env: Env): Promise<Answer | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let proc: ReturnType<typeof spawn> | undefined;
	try {
		proc = spawn(argv, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const [stdout, stderr, exitCode] = await Promise.race([
			Promise.all([new Response(proc.stdout as ReadableStream).text(), new Response(proc.stderr as unknown as ReadableStream).text(), proc.exited]),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`no answer in ${PREFLIGHT_TIMEOUT_MS} ms`)), PREFLIGHT_TIMEOUT_MS);
			}),
		]);
		return { exitCode, stdout, output: `${stdout}\n${stderr}` };
	} catch (error) {
		try {
			proc?.kill(9);
		} catch {
			// Already gone.
		}
		log.warn("Could not ask Claude about dev3's mod", { error: withoutValue(error) });
		return null;
	} finally {
		clearTimeout(timer);
	}
}
