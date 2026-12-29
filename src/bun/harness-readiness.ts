/**
 * Is any agent CLI actually usable right now?
 *
 * `checkAgentAvailability` answers "is the binary on PATH", which is not the same
 * question: `claude` installed but never logged in launches, prints a login
 * prompt into a tmux pane, and the task sits there dead. The first-run sandbox is
 * where that hurts most — we would hand a newcomer a repo and a task that can
 * never run — so the sandbox button is gated on this instead.
 *
 * Sign-in is not observable in general: every CLI stores its credentials its own
 * way and none of them expose a cheap "am I logged in" command. So this reports
 * EVIDENCE, three-valued, and the gate only ever blocks on a positive "no":
 *
 * - `signed-in`     — a credential file or an API key for that CLI was found.
 * - `not-signed-in` — we know where that CLI keeps credentials, and there are none.
 * - `unknown`       — no probe for this CLI; installed is all we can say.
 *
 * A harness counts as usable when it is installed and NOT `not-signed-in`, so a
 * CLI we have no probe for is never blocked by our own ignorance.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveUserHome } from "../shared/user-home";
import { listClaudeAccountDirs, listCodexAccountDirs } from "./agent-accounts";
import { DEV3_AGENT_ID } from "../shared/dev3-agent";
import { listHarnessAccounts } from "./harness/accounts";
import { createLogger } from "./logger";
import type { AgentCheckResult, HarnessReadiness, HarnessReadinessReport, HarnessSignIn } from "../shared/types";
import { OWN_AGENT_NAME } from "../shared/own-agent-name";

const log = createLogger("harness-readiness");

/** Injectable seam so the probes are testable without touching a real home dir. */
export interface ProbeEnv {
	home: string;
	env: Record<string, string | undefined>;
	exists: (path: string) => boolean;
	readJson: (path: string) => unknown;
	/** Extra per-account credential dirs dev3 manages itself. */
	claudeAccountDirs: () => string[];
	codexAccountDirs: () => string[];
}

function defaultReadJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
}

export function defaultProbeEnv(): ProbeEnv {
	return {
		home: resolveUserHome(),
		env: process.env,
		exists: existsSync,
		readJson: defaultReadJson,
		claudeAccountDirs: () => listClaudeAccountDirs(),
		codexAccountDirs: () => listCodexAccountDirs(),
	};
}

function anyEnv(p: ProbeEnv, keys: string[]): boolean {
	return keys.some((key) => (p.env[key] ?? "").trim().length > 0);
}

/** A non-empty JSON object — an empty `{}` is a logged-out store. */
function isNonEmptyJsonObject(value: unknown): boolean {
	return !!value && typeof value === "object" && Object.keys(value as object).length > 0;
}

function hasJsonKeys(p: ProbeEnv, path: string): boolean {
	return isNonEmptyJsonObject(p.readJson(path));
}

/** Whether one Codex home (`~/.codex` or a managed account's `CODEX_HOME`) holds a
 *  login. The single rule for "is this Codex home signed in" across dev3. */
export function codexHomeSignedIn(codexHome: string, readJson: (path: string) => unknown = defaultReadJson): boolean {
	return isNonEmptyJsonObject(readJson(join(codexHome, "auth.json")));
}

/** Each one alone lets Claude Code run without a claude.ai login: a key, a token, or a cloud provider. */
const CLAUDE_AUTH_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

/** Claude Code's own `settings.json` may hold the sign-in: a key helper, or any of the variables above. */
function claudeSettingsSignIn(p: ProbeEnv, configDir: string): boolean {
	const settings = p.readJson(join(configDir, "settings.json")) as { apiKeyHelper?: unknown; env?: Record<string, unknown> } | null;
	return !!settings?.apiKeyHelper || CLAUDE_AUTH_ENV.some((key) => !!settings?.env?.[key]);
}

function claudeSignedIn(p: ProbeEnv): boolean {
	if (anyEnv(p, CLAUDE_AUTH_ENV)) return true;
	const accountDirs = p.claudeAccountDirs();
	if ([join(p.home, ".claude"), ...accountDirs].some((dir) => claudeSettingsSignIn(p, dir))) return true;
	if (accountDirs.some((dir) => p.exists(join(dir, "api-profile.json")))) return true;
	const homes = [p.home, ...accountDirs];
	return homes.some(
		(dir) =>
			p.exists(join(dir, ".claude", ".credentials.json")) ||
			!!(p.readJson(join(dir, ".claude.json")) as { oauthAccount?: unknown } | null)?.oauthAccount,
	);
}

function codexSignedIn(p: ProbeEnv): boolean {
	if (anyEnv(p, ["OPENAI_API_KEY"])) return true;
	const homes = [join(p.home, ".codex"), ...p.codexAccountDirs()];
	return homes.some((dir) => codexHomeSignedIn(dir, p.readJson));
}

function geminiSignedIn(p: ProbeEnv): boolean {
	if (anyEnv(p, ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS"])) return true;
	const dir = join(p.home, ".gemini");
	if (p.exists(join(dir, "oauth_creds.json"))) return true;
	const accounts = p.readJson(join(dir, "google_accounts.json")) as { active?: unknown } | null;
	return typeof accounts?.active === "string" && accounts.active.length > 0;
}

function cursorSignedIn(p: ProbeEnv): boolean {
	const config = p.readJson(join(p.home, ".cursor", "cli-config.json")) as { authInfo?: unknown } | null;
	return !!config?.authInfo;
}

function opencodeSignedIn(p: ProbeEnv): boolean {
	// XDG-first, and the plain `~/.config` fallback for a machine with no
	// XDG_DATA_HOME set — the CLI writes one provider key per logged-in provider.
	const roots = [p.env.XDG_DATA_HOME, join(p.home, ".local", "share"), p.env.XDG_CONFIG_HOME, join(p.home, ".config")];
	return roots.some((root) => !!root && hasJsonKeys(p, join(root, "opencode", "auth.json")));
}

/**
 * Copilot keeps the credential itself out of its config dir (a fresh
 * `COPILOT_HOME` is still authenticated), so the only readable evidence is the
 * account list the CLI writes after a successful `/login`. Read-only: dev3 never
 * writes this file, and never touches the account it names.
 */
function copilotSignedIn(p: ProbeEnv): boolean {
	if (anyEnv(p, ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"])) return true;
	const home = (p.env.COPILOT_HOME ?? "").trim() || join(p.home, ".copilot");
	const config = p.readJson(join(home, "config.json")) as { loggedInUsers?: unknown } | null;
	return Array.isArray(config?.loggedInUsers) && config.loggedInUsers.length > 0;
}

/** Probes keyed by the agent's `baseCommand`. Missing key ⇒ `unknown`. */
const SIGN_IN_PROBES: Record<string, (p: ProbeEnv) => boolean> = {
	claude: claudeSignedIn,
	codex: codexSignedIn,
	gemini: geminiSignedIn,
	// Cursor Agent's binary is `agent`.
	agent: cursorSignedIn,
	opencode: opencodeSignedIn,
	copilot: copilotSignedIn,
	// No `omp` probe on purpose: omp keeps credentials in SQLite
	// (`~/.omp/agent/agent.db`, table `auth_credentials`), not a JSON file this
	// seam can read. Guessing would report a signed-in install as logged out and
	// block the sandbox; `unknown` is the honest answer this module is built for.
	// No `pi` probe either: pi's `auth.json` holds only what `/login` saved, while
	// pi runs just as well on dozens of provider env vars or a `models.json`
	// provider — a missing file is not evidence of no sign-in.
};

export function harnessSignIn(baseCommand: string, p: ProbeEnv): HarnessSignIn {
	const probe = SIGN_IN_PROBES[baseCommand];
	if (!probe) return "unknown";
	try {
		return probe(p) ? "signed-in" : "not-signed-in";
	} catch (err) {
		// An unreadable credential store tells us nothing — it must not read as
		// "logged out" and block the sandbox.
		log.warn("Sign-in probe failed", { baseCommand, error: String(err) });
		return "unknown";
	}
}

/** Fold binary availability + sign-in evidence into the report the UI gates on. */
export function harnessReadinessFrom(availability: AgentCheckResult[], p: ProbeEnv = defaultProbeEnv()): HarnessReadinessReport {
	const harnesses: HarnessReadiness[] = availability.map((agent) => ({
		agentId: agent.agentId,
		name: agent.name,
		baseCommand: agent.baseCommand,
		installed: agent.installed,
		signIn: agent.installed ? harnessSignIn(agent.baseCommand, p) : "unknown",
	}));
	const installed = harnesses.filter((h) => h.installed);
	return {
		harnesses,
		usable: installed.filter((h) => h.signIn !== "not-signed-in").map((h) => h.agentId),
		noneInstalled: installed.length === 0,
	};
}

/** Who takes over from a stock default that cannot run, best first. Only agents whose sign-in dev3 can see. */
const STOCK_DEFAULT_SUCCESSORS = ["builtin-codex", "builtin-gemini", "builtin-cursor", "builtin-opencode", "builtin-copilot"];

/**
 * The agent a default nobody chose settles on: itself when it can run, else a signed-in one. Null while nothing is
 * known to be signed in: without evidence nothing changes, and dev3 looks again later.
 */
export function settledStockDefault(stockAgentId: string, report: HarnessReadinessReport): string | null {
	const stock = report.harnesses.find((h) => h.agentId === stockAgentId);
	if (stock?.installed && stock.signIn !== "not-signed-in") return stockAgentId;
	if (report.usable.includes(DEV3_AGENT_ID)) return DEV3_AGENT_ID;
	return STOCK_DEFAULT_SUCCESSORS.find((id) => report.harnesses.some((h) => h.agentId === id && h.installed && h.signIn === "signed-in")) ?? null;
}

/** dev3 Agent needs no CLI: on and signed in, it runs a sandbox task by itself. `accountsRoot` is for tests. */
export function withDev3Readiness(report: HarnessReadinessReport, on: boolean, accountsRoot?: string): HarnessReadinessReport {
	if (!on) return report;
	try {
		const signedIn = listHarnessAccounts(accountsRoot).accounts.some((account) => account.signIns.length > 0);
		return signedIn ? { ...report, usable: [...report.usable, DEV3_AGENT_ID] } : report;
	} catch (err) {
		log.warn(`Could not read the ${OWN_AGENT_NAME} accounts`, { error: String(err) });
		return report;
	}
}
