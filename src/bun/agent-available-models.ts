/**
 * Probe an agent CLI for the models the signed-in account may actually select,
 * so the launch picker can flag presets the account cannot use (e.g. an
 * enterprise ChatGPT plan that dev3 still offers `gpt-6-sol` for). The list is
 * per-account and drifts over time, so a static list in DEFAULT_AGENTS cannot
 * track it — only the CLI's own catalog can.
 * Claude Code has no such command; its login's cached model access stands in.
 *
 * How to list the models is a pure per-adapter descriptor (`modelListProbe`);
 * this module is the impure half that spawns the command and applies it, mirroring
 * codex-model-catalog.ts. Everything here is best-effort: a missing binary, a
 * logged-out CLI, a timeout or an unreadable dump all resolve to "unknown", which
 * makes the picker filter NOTHING — hiding a model the user can use is worse than
 * the dead entry this feature removes.
 *
 * The probe MUST ask the same binary, in the same account, the launch would:
 *  - binary: the user's custom path (`applyBinaryPathOverride`) and a preset's
 *    `baseCommandOverride`, exactly as resolveCommandForAgent resolves it;
 *  - account: the selected managed account's `CODEX_HOME` (getActiveCodexSessionEnv), or an agy
 *    account's HOME and markers (getActiveAgySessionEnv).
 * And it only trusts a Codex dump when that home is actually logged in — a
 * logged-out `codex debug models` exits 0 with its bundled catalog, which is not
 * the account's answer.
 */

import { join } from "path";
import { claudeLoginStateFile, getActiveAgySessionEnv, getActiveCodexSessionEnv, isClaudeBackendKey } from "./agent-accounts";
import { isAutoAccountDefault } from "./account-router";
import { ENV_UNSET, isAutoAccountId } from "../shared/agent-accounts";
import { applyBinaryPathOverride, getCodexVersionCached, isClaudeCommand } from "./agents";
import { claudeModelBaseId, readClaudeModelEntitlements } from "./claude-model-entitlements";
import { getProviderDefinition } from "../shared/llm-provider";
import { createLogger } from "./logger";
import { launchBinaryFor } from "./agent-launch-availability";
import { codexHomeSignedIn } from "./harness-readiness";
import { loadSettings } from "./settings";
import { agentKey, getAgentAdapter } from "../shared/agent-adapters/registry";
import type { ModelListProbeSpec } from "../shared/agent-adapters/types";
import { CODEX_MODEL_MIN_CLI_VERSION, evaluateCodexModelSupport } from "../shared/agent-model-cli-requirements";
import type { AgentConfiguration, AgentFamily, AgentModelAvailability, CliVersionGap, CodingAgent, GlobalSettings } from "../shared/types";
import { resolveUserHome } from "../shared/user-home";
import { spawn } from "./spawn";
import { enforcedCustomBinaryPaths } from "./executable";

/** The probe is a fast local-ish call (~300 ms for Codex), but a picker can open
 *  repeatedly; a short cache spares a spawn per open without going stale for long. */
const CACHE_TTL_MS = 60_000;

interface CacheEntry {
	at: number;
	slugs: string[] | null;
}

const cache = new Map<string, CacheEntry>();

const log = createLogger("agent-available-models");

/** The Codex account env the probe must read, resolved exactly as a launch
 *  resolves it: an explicit `CODEX_HOME` on the default preset wins (mirrors
 *  applyCodexAccountEnv's guard), otherwise the selected/active managed account's
 *  home. Empty for the system login. */
async function resolveCodexEnv(
	defaultConfig: AgentConfiguration | undefined,
	accountId: string | null | undefined,
): Promise<Record<string, string> | undefined> {
	const explicitHome = defaultConfig?.envVars?.CODEX_HOME;
	if (explicitHome) return { CODEX_HOME: explicitHome };
	const accountEnv = await getActiveCodexSessionEnv(accountId);
	for (const key of Object.keys(accountEnv)) {
		const presetValue = defaultConfig?.envVars?.[key];
		if (presetValue !== undefined) accountEnv[key] = presetValue;
	}
	return Object.keys(accountEnv).length > 0 ? accountEnv : undefined;
}

/** The agy account env the probe must run with: the launch's own (HOME, the file token store, the
 *  markers, the account's env vars). A preset that sets HOME pins it, as for a launch. Empty for the
 *  system login: unset markers are not an env value. */
async function resolveAgyEnv(
	defaultConfig: AgentConfiguration | undefined,
	accountId: string | null | undefined,
): Promise<Record<string, string> | undefined> {
	const explicitHome = defaultConfig?.envVars?.HOME;
	if (explicitHome) return { HOME: explicitHome };
	const accountEnv = Object.fromEntries(Object.entries(await getActiveAgySessionEnv(accountId)).filter(([, value]) => value !== ENV_UNSET));
	for (const key of Object.keys(accountEnv)) {
		const presetValue = defaultConfig?.envVars?.[key];
		if (presetValue !== undefined) accountEnv[key] = presetValue;
	}
	return Object.keys(accountEnv).length > 0 ? accountEnv : undefined;
}

/** Whether the Codex home the probe would read is logged in. A logged-out home
 *  makes `codex debug models` print its bundled catalog, which wrongly looks like
 *  "this account lacks these models" — so an unauthenticated home means unknown. */
function codexHomeIsAuthenticated(
	defaultConfig: AgentConfiguration | undefined,
	env: Record<string, string> | undefined,
): boolean {
	if (defaultConfig?.envVars?.OPENAI_API_KEY || process.env.OPENAI_API_KEY) return true;
	const home = env?.CODEX_HOME ?? process.env.CODEX_HOME ?? join(resolveUserHome(), ".codex");
	return codexHomeSignedIn(home);
}

async function runProbe(
	baseCommand: string,
	spec: ModelListProbeSpec,
	env: Record<string, string> | undefined,
): Promise<string[] | null> {
	const proc = spawn([baseCommand, ...spec.args], { stdout: "pipe", stderr: "ignore", env });
	let timer: ReturnType<typeof setTimeout> | undefined;
	// Race the read against the timer: kill(9) alone does not unblock
	// `Response(stdout).text()` if a grandchild still holds stdout (an npm-wrapped
	// `codex` is a node process around the native binary), so the read could hang
	// forever. The timeout resolves null and the dangling read is left unreferenced.
	const timeout = new Promise<null>((resolve) => {
		timer = setTimeout(() => {
			try {
				proc.kill(9);
			} catch {
				// Already gone; nothing to kill.
			}
			resolve(null);
		}, spec.timeoutMs);
	});
	const read: Promise<string[] | null> = (async () => {
		const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
		return code === 0 ? spec.parse(text) : null;
	})().catch(() => null);
	try {
		return await Promise.race([read, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

async function availableSlugs(
	baseCommand: string,
	family: AgentFamily | undefined,
	spec: ModelListProbeSpec,
	env: Record<string, string> | undefined,
	refresh: boolean,
): Promise<string[] | null> {
	// Key on the resolved binary + account home: two accounts have two catalogs, and
	// a custom binary has its own — a shared cache would cross the wires.
	const key = `${baseCommand}\u0000${family ?? ""}\u0000${env?.CODEX_HOME ?? env?.HOME ?? ""}`;
	const hit = cache.get(key);
	if (!refresh && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.slugs;
	const slugs = await runProbe(baseCommand, spec, env);
	cache.set(key, { at: Date.now(), slugs });
	return slugs;
}

/** Which flagged models a known CLI floor explains: those get an update hint
 *  instead of the neutral "not available". Asks the shared per-binary
 *  `--version` probe the launch gate uses, for the binary a launch would exec,
 *  and only when a flagged model has a floor at all. */
async function codexVersionGaps(
	unavailable: string[],
	agentId: string,
	launchCommand: string,
	settings: GlobalSettings,
): Promise<Record<string, CliVersionGap> | undefined> {
	if (!unavailable.some((model) => CODEX_MODEL_MIN_CLI_VERSION[model] != null)) return undefined;
	const versionText = await getCodexVersionCached(launchBinaryFor(agentId, launchCommand, settings));
	const gaps: Record<string, CliVersionGap> = {};
	for (const model of unavailable) {
		const support = evaluateCodexModelSupport(model, versionText);
		if (support.status === "too-old") gaps[model] = { installed: support.installed, required: support.required };
	}
	return Object.keys(gaps).length > 0 ? gaps : undefined;
}

/** For tests: forget every cached probe so a fresh spawn runs next time. */
export function clearAvailableModelsCache(): void {
	cache.clear();
}

/**
 * Claude has no model-list command: the login's cached model access stands in. A model is flagged only
 * when every preset carrying it is judged and denied, since the picker greys by model string. Unknown
 * when the login is not settled before launch (Auto) or the launch leaves it (a third-party backend).
 */
async function resolveClaudeModelAvailability(agent: CodingAgent, accountId: string | null | undefined): Promise<AgentModelAvailability> {
	if (isAutoAccountId(accountId) || getProviderDefinition(agent.llmProvider)) return { status: "unknown" };
	if (accountId === undefined && (await isAutoAccountDefault("claude"))) return { status: "unknown" };
	let file: string | null = null;
	try {
		file = claudeLoginStateFile(accountId);
	} catch {
		// The message names the account's label, which may be an email: log the id only.
		log.warn("Claude model access: account cannot launch, availability unknown", { accountId: accountId ?? null });
	}
	const denied = file ? await readClaudeModelEntitlements(file) : null;
	if (!denied) return { status: "unknown" };

	const flagged = new Set<string>();
	const usable = new Set<string>(); // allowed, or launched on a login or backend of its own
	for (const config of agent.configurations) {
		if (!config.model) continue;
		if (config.requiresPxpipeProxy || (config.modelRoles && Object.keys(config.modelRoles).length > 0)) continue;
		const env = config.envVars ?? {};
		const ownLogin = "CLAUDE_CONFIG_DIR" in env || Object.keys(env).some(isClaudeBackendKey);
		if (!ownLogin && denied.has(claudeModelBaseId(config.model))) flagged.add(config.model);
		else usable.add(config.model);
	}
	const unavailable = [...flagged].filter((model) => !usable.has(model));
	return { status: "resolved", unavailable, notEntitled: unavailable };
}

/**
 * Which of `agent`'s preset models the account cannot select. Returns `unknown`
 * (→ picker filters nothing) when the agent has no model-list command, the Codex
 * home is logged out, the probe fails, or it reports an empty catalog (an empty
 * list is never trusted to mean "you have no models"). Routed presets — bound to
 * model roles or the pxpipe proxy — are exempt: their model legitimately need not
 * appear in the account's native catalog. So are presets whose
 * `baseCommandOverride` launches a different binary than the probed one.
 * `accountId` selects the account to probe, matching the picker's per-launch
 * account selector; omitted (or Auto, for the probed CLIs) means the registry's
 * active account. Claude is answered from its access cache instead of a probe.
 */
export async function resolveModelAvailability(
	agent: CodingAgent,
	opts: { accountId?: string | null; refresh?: boolean } = {},
): Promise<AgentModelAvailability> {
	// Resolve the same binary a launch would: the user's custom path override,
	// then a preset's baseCommandOverride (resolveCommandForAgent, agents.ts).
	const settings = await loadSettings();
	let agentWithPath: CodingAgent;
	try {
		agentWithPath = applyBinaryPathOverride(agent, settings.agentBinaryPaths, enforcedCustomBinaryPaths(settings));
	} catch {
		return { status: "unknown" }; // broken custom executable: never probe the system binary instead
	}
	const defaultConfig =
		agentWithPath.configurations.find((c) => c.id === agentWithPath.defaultConfigId) ?? agentWithPath.configurations[0];
	const baseCommand = defaultConfig?.baseCommandOverride || agentWithPath.baseCommand;
	const family = agentWithPath.agentFamily;

	if (isClaudeCommand(baseCommand, family)) return resolveClaudeModelAvailability(agentWithPath, opts.accountId);
	// Auto is resolved at launch; the other harnesses' catalogs are read for the default account until then.
	const accountId = isAutoAccountId(opts.accountId) ? undefined : opts.accountId;

	const spec = getAgentAdapter(baseCommand, family).modelListProbe;
	if (!spec) return { status: "unknown" };

	const isCodex = agentKey(baseCommand, family) === "codex";
	const env = isCodex
		? await resolveCodexEnv(defaultConfig, accountId)
		: agentKey(baseCommand, family) === "agy" ? await resolveAgyEnv(defaultConfig, accountId) : undefined;
	if (isCodex && !codexHomeIsAuthenticated(defaultConfig, env)) return { status: "unknown" };

	const slugs = await availableSlugs(baseCommand, family, spec, env, opts.refresh ?? false);
	if (!slugs || slugs.length === 0) return { status: "unknown" };

	const normalize = spec.normalize ?? ((slug: string) => slug);
	const available = new Set(slugs.map(normalize));

	const unavailable: string[] = [];
	const seen = new Set<string>();
	for (const config of agentWithPath.configurations) {
		if (!config.model) continue;
		// The catalog belongs to the probed binary; a preset launching another
		// binary is not judged by it.
		if ((config.baseCommandOverride || agentWithPath.baseCommand) !== baseCommand) continue;
		if (config.requiresPxpipeProxy) continue;
		if (config.modelRoles && Object.keys(config.modelRoles).length > 0) continue;
		if (available.has(normalize(config.model))) continue;
		if (seen.has(config.model)) continue;
		seen.add(config.model);
		unavailable.push(config.model);
	}
	// The un-overridden command, as a launch resolves it: launchBinaryFor applies
	// the custom path itself, exactly as the launch gate does.
	const launchCommand = defaultConfig?.baseCommandOverride || agent.baseCommand;
	const cliTooOld = isCodex ? await codexVersionGaps(unavailable, agent.id, launchCommand, settings) : undefined;
	return cliTooOld ? { status: "resolved", unavailable, cliTooOld } : { status: "resolved", unavailable };
}
