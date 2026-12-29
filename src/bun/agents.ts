import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { claudeTranscriptDir } from "../shared/conversation-search-core";
import { withAbsolutePaths } from "./path-refs-agent";
import { LAUNCH_ANNOTATION_MAX_ADDED_CHARS } from "../shared/path-refs";
import { claudeConfigDirHasSession } from "./agent-transcripts";
import type { AgentConfiguration, AgentFamily, CodingAgent, LlmProvider, Project, ProtocolMode } from "../shared/types";
import { DEFAULT_AGENTS, remapRetiredConfigId } from "../shared/types";
import { isUneditedPreset } from "../shared/shipped-preset";
import { DEV3_AGENT_ID, withDev3Agent } from "../shared/dev3-agent";
import { isOwnHarnessEnabled } from "./harness-visibility";
export { skillInvocationPrefix } from "../shared/types";
import { agentAwsProvider, bedrockProfileEnv, bedrockProfilesFor, buildProviderEnv, getProviderDefinition, presetModelSlotEnv, providerOmitsModelFlag, providerPinnedModel, resolveBedrockProfile, withBedrockGeo } from "../shared/llm-provider";
import { createLogger } from "./logger";
import { backupUnparsableCodexConfig, joinLike as joinLikeHome, detectCodexProfileLaunchFlag, detectCodexVersion, resetCodexVersionProbe, resetCodexHelpProbe, ensureCodexConfig, ensureCodexProfileFiles, getCodexSyntaxForVersion, resolveCodexInstallRoots, type CodexProfileLaunchFlag } from "./codex-config";
import { syncCodexDev3Rules } from "./codex-rules";
import { agentBinaryPathOverride, brokenCustomPath, customExecutableMessage, enforcedCustomBinaryPaths } from "./executable";
import { DEV3_HOME } from "./paths";
import { atomicWriteFile } from "./atomic-write";
import { withFileLock } from "./file-lock";
import { backupCorruptFile, readJsonFallback, readJsonGuarded } from "./json-store-guard";
import { getPushMessage } from "./rpc-handlers/shared-pure";
import type { AgentsStoreNotice } from "../shared/types/rpc-schema";
import { assertQaScopeAgent } from "../shared/qa-scope";
import { resolveAccountHome } from "../shared/user-home";
import { notifyStaleCustomPath } from "./stale-agent-path";
// Writer and pruner share one path constant: whatever registers an entry must
// agree with whatever removes it.
import { GEMINI_TRUSTED_FOLDERS } from "./worktree-trust";
import {
	ensureCopilotCommandApproval,
	ensureCopilotTrustedFolder,
	isDev3OwnedFolder,
	updateCopilotConfig,
	updateCopilotPermissions,
} from "../shared/agent-hooks";
import { resolveCopilotHome } from "./copilot-config";
import { loadSettings, saveSettings } from "./settings";
import { getCodexProfileForCurrentUiTheme, getCodexThemeForCurrentUiTheme } from "./theme-state";
import { ensureClaudeStatusLineSettings } from "./rate-limit-monitor";
import { ensureAgentSystemPromptFile, profilePromptFileName } from "./agent-system-prompt-file";
import { loadProfileSection } from "./user-profile-store";
import { WINDOWS_COMMAND_LINE_LIMIT } from "../shared/agent-command-line-budget";
import { skillBodyFor, withArtifactsOffNotice, withSharedFolderNotice, type SkillFamily } from "../shared/agent-skill-content";
import { codexArtifactsOffArgs, GEMINI_ARTIFACTS_OFF_DEFAULTS, OPENCODE_ARTIFACTS_OFF_PERMISSION } from "../shared/artifacts-switch";
import { claudeAccountDir, claudeAccountForConfigDir, claudeAccountRegistered, claudeAccountSignedIntoDir, effectiveAccountId, claudeTranscriptConfigDir, getActiveClaudeConfigDir, getActiveClaudeSessionEnv, getClaudeAccountUserEnv, getActiveAgentDirSessionEnv, getActiveAgySessionEnv, getActiveCodexSessionEnv, isClaudeBackendKey, listClaudeAccountDirs, isLinkedClaudeSlot, otherAccountsEnvCleanup } from "./agent-accounts";
import { AGY_ACCOUNT_ENV_KEYS, ENV_UNSET, claudeModelFamily, isAutoAccountId, isRoutableAccountKind, type AgentAccountKind } from "../shared/agent-accounts";
import { isAutoAccountDefault, pickAutoAccount, type AutoAccountPick, type AutoRoutingContext } from "./account-router";
import { hasOmpFlag } from "../shared/agent-adapters/omp-flags";
import { findAgentConfig } from "../shared/agent-live-models";
import { ompDefaultsArgs } from "./omp-launch-defaults";
export { claudeModelFamily } from "../shared/agent-accounts";
import { codexModelCatalogArgs, modelRolesForAgent, orphanedRoleBindings, resolveModelRoleLaunch, roleUnsetEnv } from "../shared/model-catalog";
import { writeCodexModelCatalog } from "./codex-model-catalog";
import { loadModelCatalog } from "./model-catalog-store";
import { ensureModelSidecar, preflightModelRoles } from "./model-sidecar";
import { isAgyWorkspaceTrusted } from "./agy-workspace-trust";
import { CLAUDE_SKILL_NAMES } from "../shared/dev3-skill-names";
import { CLAUDE_SKILL_BODY, CODEX_SKILL_BODY, GENERIC_SKILL_BODY, installClaudeConfigDir } from "./agent-skills";
import { claudeLoginGitState, excludeClaudeRuntimeState, excludeDev3CreatedClaudeSettings, isGitTracked, noticeClaudeFolderFallback, type ClaudeFolderFallbackTarget } from "./claude-config-git";
import { launchClaudeConfigLocation, pinnedClaudeConfigDir } from "../shared/claude-config-dir";
import { rememberPinnedClaudeConfigDir } from "./claude-config-dirs";
import { updateClaudeJson } from "./claude-json-update";
import { getAgentAdapter, agentKey } from "../shared/agent-adapters/registry";
import { autoAgentFamily, isKnownAgentCommand } from "../shared/agent-adapters/families";
import type { AdapterLaunchOptions, CodexLaunchRuntime } from "../shared/agent-adapters/types";
import type { TemplateContext } from "../shared/agent-adapters/template";
import { buildOpenCodeLaunchSpec, type OpenCodeLaunchSpec } from "../shared/agent-adapters/opencode";

// Re-exported for backward compat: these pure helpers now live in the shared
// adapter layer (src/shared must not import src/bun), but many callers/tests
// still import them from here.
export { shellEscape, quoteIfUnsafe } from "../shared/agent-adapters/shell";
import { commandToken } from "../shared/agent-adapters/shell";
import { symlinkOnWritePath } from "../shared/symlink-write-guard";
export { interpolateTemplate } from "../shared/agent-adapters/template";
export type { TemplateContext } from "../shared/agent-adapters/template";

const log = createLogger("agents");

const AGENTS_FILE = `${DEV3_HOME}/agents.json`;

// ---- Storage ----

/** Old default config IDs that were removed or renamed. These are filtered out
 *  during merge so they don't linger as phantom "user" configs. */
const DEPRECATED_CONFIG_IDS = new Set([
	"claude-plan-then-bypass-opus",
	"claude-plan-then-bypass-sonnet",
	"claude-approvals-opus",
	"claude-bypass-opus",
	// Removed when Opus 4.8's plain Auto/Bypass were replaced by explicit
	// Medium/X-High effort tiers, "Don't Ask" presets were dropped, the
	// generic "Sonnet" alias block was replaced by the pinned Sonnet 5
	// block, and Opus 4.7 was trimmed to a cold Auto/Bypass fallback.
	"claude-auto-opus48",
	"claude-bypass-opus48",
	"claude-dontask-opus48",
	"claude-auto-sonnet",
	"claude-bypass-sonnet",
	"claude-default-sonnet",
	"claude-plan-sonnet",
	"claude-approvals-sonnet",
	"claude-dontask-sonnet",
	"claude-dontask",
	"claude-default-opus47",
	"claude-plan-opus47",
	"claude-approvals-opus47",
	"claude-dontask-opus47",
	"claude-auto-sonnet5",
	"claude-bypass-sonnet5",
	"claude-dontask-sonnet5",
	// Removed when Fable 5's plain Auto/Bypass were replaced by explicit
	// Medium/X-High effort tiers, mirroring Opus 4.8.
	"claude-auto",
	"claude-bypass",
	// Removed when the single "Fable 5 (cost trick)" preset was split into
	// Bypass/Default effort tiers (Fable 5 does not behave under --permission-mode
	// auto, so the experiment offers Bypass + Default, each Medium/High/X-High).
	"claude-fable5-cost-trick",
	// Interim auto-mode cost-trick ids that never shipped (replaced by the explicit
	// bypass/default variants above) — filtered so any in-development build's stored
	// copy doesn't linger as a phantom user config.
	"claude-fable5-cost-trick-medium",
	"claude-fable5-cost-trick-high",
	"claude-fable5-cost-trick-xhigh",
	// Removed when the gpt-5.3-codex Codex presets were dropped: the model returns
	// HTTP 400 on ChatGPT-account auth ("not supported"), and OpenAI's new lineup
	// has no codex-specialized model to replace it. Codex now leads with the
	// gpt-5.6-sol frontier tier, keeping gpt-5.5 as a legacy tier below.
	"codex-5.3-heavy-bypass",
	"codex-5.3-heavy",
	"codex-5.3-medium-bypass",
	"codex-5.3-medium",
	// Interim GPT-5.6 Sol ids from the pre-release QA build. The complete lineup
	// uses model-qualified ids and real Codex effort names instead of "Heavy".
	"codex-5.6-heavy-bypass",
	"codex-5.6-heavy",
	"codex-5.6-medium-bypass",
	"codex-5.6-medium",
	// Superseded by the compact Bypass-first preset matrix. Keep prerelease
	// installs from retaining removed rows as if they were user-created.
	"codex-5.6-terra-xhigh",
	// Luna now starts at Medium; Low did not provide a useful trade-off.
	"codex-5.6-luna-low-bypass",
	"codex-5.6-luna-low",
	// Duplicate of `codex-default` since GPT-6.3 Astra Bypass Medium became the default.
	"codex-6.3-astra-medium-bypass",
]);

/** A model slug dev3 once shipped on a built-in Cursor preset, which the Cursor
 *  CLI has since retired — a launch on one dies with `Cannot use this model`.
 *
 *  A version bump is the blunt instrument for this and it throws away whatever
 *  the user chose themselves, so Cursor presets carry no version. Instead a
 *  stored value is replaced only when it still equals, byte for byte, the value
 *  dev3 put there. `name` is matched separately from `model`: a preset the user
 *  renamed keeps its name even while its dead model is refreshed. */
interface RetiredPresetDefault {
	agentId: string;
	configId: string;
	model: string;
	name: string;
}

const RETIRED_CURSOR_PRESET_DEFAULTS: RetiredPresetDefault[] = [
	{ agentId: "builtin-cursor", configId: "cursor-default", model: "opus-4.6-thinking", name: "Default (Opus 4.6)" },
	{ agentId: "builtin-cursor", configId: "cursor-plan", model: "opus-4.6-thinking", name: "Plan (Opus 4.6)" },
	{ agentId: "builtin-cursor", configId: "cursor-plan-then-bypass", model: "opus-4.6-thinking", name: "Plan then Bypass (Opus 4.6)" },
	{ agentId: "builtin-cursor", configId: "cursor-yolo", model: "opus-4.6-thinking", name: "YOLO (Opus 4.6)" },
	{ agentId: "builtin-cursor", configId: "cursor-gpt", model: "gpt-5.3-codex-high", name: "GPT-5.3 Codex High" },
	{ agentId: "builtin-cursor", configId: "cursor-yolo-gpt", model: "gpt-5.3-codex-high", name: "YOLO GPT-5.3 Codex" },
	{ agentId: "builtin-cursor", configId: "cursor-gemini", model: "gemini-3.1-pro", name: "Gemini 3.1 Pro" },
];

const retiredByKey = new Map(
	RETIRED_CURSOR_PRESET_DEFAULTS.map((r) => [`${r.agentId}::${r.configId}`, r]),
);

/** The retired default for this exact agent + preset pair, or undefined. A
 *  user-created configuration never matches: its id is absent from the map. */
function retiredDefaultFor(agentId: string, configId: string): RetiredPresetDefault | undefined {
	return retiredByKey.get(`${agentId}::${configId}`);
}

/** What dev3 shipped on a preset before moving it to another model without a version bump, which would reset the
 *  user's edits too. Only a stored row that still matches this in full follows the new default. */
const RETIRED_SHIPPED_PRESETS: Record<string, Pick<AgentConfiguration, "model" | "groupLabel" | "name">> = {
	"codex-plan": { model: "gpt-6-sol", groupLabel: "GPT-6 Sol", name: "GPT-6 Sol Plan [High]" },
	"codex-plan-then-bypass": { model: "gpt-6-sol", groupLabel: "GPT-6 Sol", name: "GPT-6 Sol Plan → Bypass [High]" },
};

/** Codex presets shipped `--no-alt-screen` until 2026-12-28. A stored row whose args are still exactly what dev3
 *  shipped follows the new default; a version bump would also reset the args a user wrote. */
function withoutShippedScrollbackFlag(stored: AgentConfiguration, shipped: AgentConfiguration): AgentConfiguration {
	const rest = stored.additionalArgs?.filter((arg) => arg !== "--no-alt-screen");
	if (!rest || rest.length === stored.additionalArgs?.length) return stored;
	return JSON.stringify(rest) === JSON.stringify(shipped.additionalArgs) ? { ...stored, additionalArgs: rest } : stored;
}

/** Merge stored agents with defaults. Missing defaults are added; stored versions win.
 *  Stored order is preserved (user can drag-reorder agents and configs).
 *  Newly added defaults (agents or configs) are appended at the end so they
 *  surface to the user without disturbing their chosen order. */
export function mergeWithDefaults(stored: CodingAgent[]): CodingAgent[] {
	const defAgentById = new Map(DEFAULT_AGENTS.map((a) => [a.id, a]));
	const storedAgentById = new Map(stored.map((a) => [a.id, a]));
	const result: CodingAgent[] = [];

	// 1. Walk stored agents first to preserve user-defined order.
	for (const existing of stored) {
		const def = defAgentById.get(existing.id);
		if (def) {
			result.push(mergeAgentWithDefault(existing, def));
		} else {
			// User-created agent: kept as is, but for new presets of the built-in it follows.
			const followed = existing.presetsFrom ? defAgentById.get(existing.presetsFrom) : undefined;
			result.push(followed ? { ...mergeAgentWithDefault(existing, followed), isDefault: false } : existing);
		}
	}

	// 2. Append default agents that aren't in stored at all (newly added defaults
	//    or first-run install).
	for (const def of DEFAULT_AGENTS) {
		if (!storedAgentById.has(def.id)) {
			result.push({ ...def });
		}
	}

	return result;
}

function mergeAgentWithDefault(
	existing: CodingAgent,
	def: CodingAgent,
): CodingAgent {
	const defConfigById = new Map(def.configurations.map((c) => [c.id, c]));
	const storedConfigById = new Map<string, AgentConfiguration>();
	for (const storedCfg of existing.configurations) {
		if (DEPRECATED_CONFIG_IDS.has(storedCfg.id)) continue;
		storedConfigById.set(storedCfg.id, storedCfg);
	}

	function mergeConfig(storedRow: AgentConfiguration): AgentConfiguration {
		const defCfg = defConfigById.get(storedRow.id);
		if (!defCfg) return storedRow; // user-created config, keep as-is
		const storedCfg = withoutShippedScrollbackFlag(storedRow, defCfg);

		const retiredPreset = RETIRED_SHIPPED_PRESETS[storedCfg.id];
		if (retiredPreset && isUneditedPreset(storedCfg, { ...defCfg, ...retiredPreset })) return defCfg;

		const storedVersion = storedCfg.version ?? 0;
		const defVersion = defCfg.version ?? 0;
		const presetUpdated = defVersion > storedVersion;

		const userOverrides = stripUndefined(storedCfg);
		if (presetUpdated) {
			delete userOverrides.additionalArgs;
			delete userOverrides.groupLabel;
			delete userOverrides.model;
			delete userOverrides.modeLabel;
			delete userOverrides.name;
			delete userOverrides.version;
		} else {
			// Drop a retired shipped value so the refreshed default shows through.
			// Anything the user typed themselves fails the equality check and stays.
			const retired = retiredDefaultFor(def.id, storedCfg.id);
			if (retired) {
				if (storedCfg.model === retired.model) delete userOverrides.model;
				if (storedCfg.name === retired.name) delete userOverrides.name;
			}
		}

		return { ...defCfg, ...userOverrides };
	}

	// 1. Walk stored configs first to preserve user-defined order
	//    (covers default configs reordered AND user-created configs interleaved).
	const ordered: AgentConfiguration[] = [];
	for (const storedCfg of existing.configurations) {
		if (DEPRECATED_CONFIG_IDS.has(storedCfg.id)) continue;
		ordered.push(mergeConfig(storedCfg));
	}

	// 2. Append default configs that aren't in stored (newly added presets).
	for (const defCfg of def.configurations) {
		if (!storedConfigById.has(defCfg.id)) {
			ordered.push(defCfg);
		}
	}

	return {
		...existing,
		isDefault: true,
		configurations: ordered,
	};
}

/** Bumped whenever DEFAULT_AGENTS' preset *order* changes meaningfully enough
 *  to warrant a one-time resync of already-onboarded users' stored order
 *  (mergeWithDefaults otherwise preserves stored order forever). See
 *  decisions/ for the write-up. */
export const AGENTS_LAYOUT_REVISION = 18;

/** One-time reorder of each built-in agent's configurations to match the
 *  current DEFAULT_AGENTS declared order. Custom (non-default) configs are
 *  left in place, appended after the reordered built-ins, in their existing
 *  relative order. Pure function — callers decide when/whether to persist
 *  the result and bump `agentsLayoutRevision`. */
export function applyLayoutResync(agents: CodingAgent[]): CodingAgent[] {
	const defAgentById = new Map(DEFAULT_AGENTS.map((a) => [a.id, a]));
	return agents.map((agent) => {
		const def = defAgentById.get(agent.id);
		if (!def) return agent; // fully custom agent — nothing to resync against

		const defOrderIds = def.configurations.map((c) => c.id);
		const byId = new Map(agent.configurations.map((c) => [c.id, c]));
		const reordered: AgentConfiguration[] = [];
		for (const id of defOrderIds) {
			const cfg = byId.get(id);
			if (cfg) {
				reordered.push(cfg);
				byId.delete(id);
			}
		}
		// Anything left over (user-created configs) keeps its existing relative order, appended at the end.
		for (const cfg of agent.configurations) {
			if (byId.has(cfg.id)) reordered.push(cfg);
		}

		return { ...agent, configurations: reordered };
	});
}

/** Agent defaults dev3 once shipped and has since replaced. `defaultConfigId`
 *  survives every merge, so the new default reaches an existing install only
 *  through this, run once with the layout resync: an install still on the old
 *  shipped value moves, and a later pick of it by the user is never undone. */
const RETIRED_AGENT_DEFAULT_CONFIG: Record<string, readonly string[]> = {
	// omp's default became Bypass (auto-approve) on 2026-10-16.
	"builtin-omp": ["omp-default"],
	// Claude's default moved from Opus 5.5 to Opus 5.6 (Auto, Medium) on 2026-12-21.
	"builtin-claude": ["claude-auto-opus55-medium"],
};

/** The default an agent on a retired shipped value moves to, or null to leave it. An agent
 *  routed through a third-party backend stays: that backend may not serve the new model. */
function successorDefault(agent: CodingAgent | undefined, configId: string | undefined): string | null {
	const def = agent && DEFAULT_AGENTS.find((a) => a.id === agent.id);
	const retired = agent && RETIRED_AGENT_DEFAULT_CONFIG[agent.id];
	if (!def?.defaultConfigId || !retired || !configId || !retired.includes(configId) || agent.llmProvider) return null;
	return def.defaultConfigId;
}

export function migrateRetiredAgentDefaults(agents: CodingAgent[]): CodingAgent[] {
	return agents.map((agent) => {
		const next = successorDefault(agent, agent.defaultConfigId);
		return next ? { ...agent, defaultConfigId: next } : agent;
	});
}

/** The same one-time move for the global launch default (`settings.defaultConfigId`). */
export function migrateRetiredSettingsDefault<T extends { defaultAgentId: string; defaultConfigId: string }>(settings: T, agents: CodingAgent[]): T {
	const next = successorDefault(agents.find((a) => a.id === settings.defaultAgentId), settings.defaultConfigId);
	return next ? { ...settings, defaultConfigId: next } : settings;
}

/** Remove keys with undefined values so they don't shadow defaults in spread. */
function stripUndefined<T extends Record<string, any>>(obj: T): Partial<T> {
	const result: any = {};
	for (const [key, value] of Object.entries(obj)) {
		if (value !== undefined) {
			result[key] = value;
		}
	}
	return result;
}

/** Detect and migrate old flat format (kind-based agents) to new model. */
export function migrateOldFormat(data: any[]): CodingAgent[] {
	if (!Array.isArray(data) || data.length === 0) return [];

	// Check if this is the old format (has `kind` field)
	if (data[0] && "kind" in data[0]) {
		log.info("Migrating old agent format to new model");
		return data
			.filter((a: any) => a.kind === "custom")
			.map((a: any) => ({
				id: a.id,
				name: a.name,
				baseCommand: a.command || "bash",
				configurations: [{ id: `${a.id}-default`, name: "Default" }],
				defaultConfigId: `${a.id}-default`,
			}));
	}

	return data.map(migrateHooksIntegrationField) as CodingAgent[];
}

/** `hooksIntegration` declared a wrapper's HOOK family only. It is now
 *  `agentFamily` and governs the whole adapter, so a declared wrapper resumes
 *  and gets the dev3 protocol too. Same three values, same meaning, wider reach —
 *  carried over in place. An older app reading this file finds no
 *  `hooksIntegration` and falls back to the command-name guess, i.e. exactly the
 *  behaviour it had before the user ever declared anything. */
function migrateHooksIntegrationField(agent: any): any {
	if (!agent || typeof agent !== "object" || !("hooksIntegration" in agent)) return agent;
	const { hooksIntegration, ...rest } = agent;
	return { ...rest, ...(rest.agentFamily ? {} : { agentFamily: hooksIntegration }) };
}

const AGENTS_LAST_KNOWN_GOOD_FILE = `${DEV3_HOME}/agents-last-known-good.json`;

interface StoredAgentsLoad {
	agents: CodingAgent[];
	/** False when agents.json exists but cannot be read: it must not be overwritten. */
	writable: boolean;
	/** The agents came from the last-known-good copy, so agents.json needs rewriting. */
	recovered: boolean;
}

function isAgentArray(data: unknown): data is any[] {
	return Array.isArray(data);
}

/** The last storage problem worth telling the user about, kept for a renderer that mounts after it happened. */
let agentsStoreNotice: AgentsStoreNotice | null = null;

/** A recovery is reported to the first renderer that asks; an unreadable file stays reported until it is fixed. */
export function getAgentsStoreNotice(): AgentsStoreNotice | null {
	const notice = agentsStoreNotice;
	if (notice?.kind === "recovered") agentsStoreNotice = null;
	return notice;
}

function raiseAgentsStoreNotice(notice: AgentsStoreNotice): void {
	// getAllAgents re-reads under its lock, so the same problem is seen twice per call.
	if (agentsStoreNotice?.kind === notice.kind && agentsStoreNotice.backupFile === notice.backupFile) return;
	agentsStoreNotice = notice;
	getPushMessage()?.("agentsStoreNotice", notice);
}

/** An unreadable file's verdict, keyed by its stat, so the retry + backup + toast run once per file state. */
let unreadableVerdict: { key: string; load: StoredAgentsLoad } | null = null;

export function resetAgentsStoreStateForTests(): void {
	agentsStoreNotice = null;
	unreadableVerdict = null;
}

async function statKey(file: string): Promise<string | null> {
	try {
		const st = await stat(file);
		return `${st.ino}:${st.size}:${st.mtimeMs}`;
	} catch {
		return null;
	}
}

/**
 * Never report an unreadable agents.json as "no agents": the caller would merge
 * defaults into nothing and save that over the user's presets (#2434). Unreadable
 * bytes are copied aside first; only once that copy exists may the file be
 * rewritten from the last-known-good snapshot. Otherwise defaults are served from
 * memory and nothing is written on dev3's own initiative. The user is told, once.
 */
async function loadStoredAgents(): Promise<StoredAgentsLoad> {
	if (unreadableVerdict && unreadableVerdict.key === (await statKey(AGENTS_FILE))) return unreadableVerdict.load;

	const read = await readJsonGuarded(AGENTS_FILE, isAgentArray);
	if (read.kind !== "corrupt") {
		unreadableVerdict = null;
		if (agentsStoreNotice?.kind === "unreadable") agentsStoreNotice = null;
		if (read.kind === "missing") return { agents: [], writable: true, recovered: false };
		return { agents: migrateOldFormat(read.data), writable: true, recovered: false };
	}

	const backup = await backupCorruptFile(AGENTS_FILE, read.bytes);
	const backupFile = backup ? basename(backup) : null;
	const lastKnownGood = backup ? await readJsonFallback(AGENTS_LAST_KNOWN_GOOD_FILE, isAgentArray) : null;
	if (lastKnownGood && lastKnownGood.length > 0) {
		log.error("agents.json is unreadable; restoring it from the last-known-good copy", { error: read.error, bytes: read.bytes.length, backup });
		raiseAgentsStoreNotice({ kind: "recovered", backupFile });
		return { agents: migrateOldFormat(lastKnownGood), writable: true, recovered: true };
	}

	log.error("agents.json is unreadable; serving defaults without overwriting it", { error: read.error, bytes: read.bytes.length, backup });
	const load: StoredAgentsLoad = { agents: [], writable: false, recovered: false };
	const key = await statKey(AGENTS_FILE);
	// Cache only when the stat still describes the bytes we judged; a file mid-change gets re-read next time.
	if (key && key.split(":")[1] === String(read.bytes.length)) unreadableVerdict = { key, load };
	raiseAgentsStoreNotice({ kind: "unreadable", backupFile });
	return load;
}

/**
 * A user save may replace an unreadable agents.json only once its bytes are
 * copied aside — otherwise that save would destroy the only copy. Runs under the
 * agents lock, so the file cannot change between this check and the write.
 */
async function ensureUnreadableFileBackedUp(): Promise<void> {
	const read = await readJsonGuarded(AGENTS_FILE, isAgentArray, []);
	if (read.kind !== "corrupt") return;
	if (await backupCorruptFile(AGENTS_FILE, read.bytes)) return;
	throw new Error("agents.json is unreadable and dev3 could not back it up, so it was not overwritten. Fix or remove the file, then save again.");
}

/** dev3's own harness is a launch variant, not a stored agent: it never lands in agents.json. */
async function saveAgents(all: CodingAgent[]): Promise<void> {
	const agents = all.filter((agent) => agent.id !== DEV3_AGENT_ID);
	await atomicWriteFile(AGENTS_FILE, JSON.stringify(agents, null, 2));
	log.info(`Saved ${agents.length} agent(s)`);
}

/** Run `fn` holding the cross-process agents.json lock (its parent dir must exist first). */
async function withAgentsFileLock<T>(fn: () => Promise<T>): Promise<T> {
	await mkdir(DEV3_HOME, { recursive: true });
	return withFileLock(AGENTS_FILE, fn);
}

async function resolveAgents() {
	const stored = await loadStoredAgents();
	const merged = mergeWithDefaults(stored.agents);
	const mergedChanged = JSON.stringify(merged) !== JSON.stringify(stored.agents);
	const settings = await loadSettings();
	// One-time resync: existing installs otherwise keep whatever stale order
	// their configs happened to have from whenever they first ran, forever.
	const layoutDue = (settings.agentsLayoutRevision ?? 0) < AGENTS_LAYOUT_REVISION;
	const agents = layoutDue ? migrateRetiredAgentDefaults(applyLayoutResync(merged)) : merged;
	// Merge is also the migration path for removed presets and versioned built-in
	// updates. Persist it even when no layout resync is due so an older parallel
	// app instance reads the canonical current data from disk.
	const persist = stored.writable && (layoutDue || mergedChanged || stored.recovered);
	return { agents, persist, layoutDue, settings, storeUnreadable: !stored.writable };
}

export async function getAllAgents(): Promise<CodingAgent[]> {
	return (await getAllAgentsWithStoreState()).agents;
}

/**
 * The list the renderer and `dev3 agent list` are served: the stored agents, plus dev3's own harness while Own harness is on. Launch paths on
 * this side keep `getAllAgents`, which never holds dev3: they branch on `isDev3Variant` before resolving a command.
 */
export async function getRendererAgents(): Promise<CodingAgent[]> {
	const all = await getAllAgents();
	return isOwnHarnessEnabled() ? withDev3Agent(all) : all;
}

/** The agent list and whether agents.json was unreadable for that very read, so it holds only the builtins. */
export async function getAllAgentsWithStoreState(): Promise<{ agents: CodingAgent[]; storeUnreadable: boolean }> {
	const first = await resolveAgents();
	if (!first.persist) return { agents: first.agents, storeUnreadable: first.storeUnreadable };
	// Read-merge-write must not interleave with another writer: re-resolve under
	// the lock so the save is computed from what is on disk right now.
	return withAgentsFileLock(async () => {
		const fresh = await resolveAgents();
		if (fresh.persist) await saveAgents(fresh.agents);
		if (fresh.persist && fresh.layoutDue) {
			await saveSettings({ ...migrateRetiredSettingsDefault(fresh.settings, fresh.agents), agentsLayoutRevision: AGENTS_LAYOUT_REVISION });
		}
		return { agents: fresh.agents, storeUnreadable: fresh.storeUnreadable };
	});
}

export async function saveAllAgents(agents: CodingAgent[]): Promise<void> {
	await withAgentsFileLock(async () => {
		await ensureUnreadableFileBackedUp();
		await saveAgents(agents);
	});
}

/** Changes one stored agent on what the file holds right now, so two writers at once both land. Undefined from `change` saves nothing. */
export async function updateStoredAgent(agentId: string, change: (agent: CodingAgent) => CodingAgent | undefined): Promise<void> {
	await withAgentsFileLock(async () => {
		const { agents } = await resolveAgents();
		const agent = agents.find((a) => a.id === agentId);
		const updated = agent && change(agent);
		if (!updated) return;
		await ensureUnreadableFileBackedUp();
		await saveAgents(agents.map((a) => (a.id === agentId ? updated : a)));
	});
}

// ---- Command Resolution ----

/**
 * System-prompt content injected via --append-system-prompt for all
 * Claude-based agents. Since the working directory is guaranteed to be inside
 * a dev-3.0 managed worktree, we inline the full skill body directly into the
 * system prompt instead of asking the agent to invoke `/dev3` first. The skill
 * file in `<claude config dir>/skills/dev3/SKILL.md` remains for manual `/dev3` use, but
 * is no longer required for the rules to take effect.
 */
export const DEV3_SYSTEM_PROMPT = CLAUDE_SKILL_BODY;

/**
 * Generic skill body for agents without automatic hooks (OpenCode,
 * Cursor Agent, etc.). Includes manual status-management instructions.
 */
export const DEV3_SYSTEM_PROMPT_GENERIC = GENERIC_SKILL_BODY;

/**
 * Codex skill body. Uses hook-aware status section and includes the Codex
 * shell note (`shell="/bin/bash"`, `login=false`). Delivered out-of-band as a
 * developer-role message via `-c developer_instructions=...` (additive — it
 * supplements Codex's base instructions, unlike `model_instructions_file`
 * which would REPLACE them).
 */
export const DEV3_SYSTEM_PROMPT_CODEX = CODEX_SKILL_BODY;

/** Returns true when the agent is the Claude CLI — by its declared family when
 *  it has one, otherwise by the command name. A renamed binary that declares
 *  `claude` must reach every one of these paths, or it silently loses managed
 *  accounts, default env and the model override while still launching fine.
 *  Retained for the Claude-only *feature* code that is orthogonal to the
 *  per-agent launch/trust/hooks seam (managed accounts, statusLine, provider/
 *  Bedrock, default env, MCP pre-approval). The codex/gemini/cursor/opencode
 *  predicates were removed — their logic lives in the agent adapters
 *  (src/shared/agent-adapters), selected via getAgentAdapter. */
export function isClaudeCommand(baseCmd: string, family?: AgentFamily): boolean {
	return agentKey(baseCmd, family) === "claude";
}

let codexProfileLaunchFlagOverride: CodexProfileLaunchFlag | null = null;
let cachedCodexProfileLaunchFlag: Promise<CodexProfileLaunchFlag> | undefined;

/**
 * Test-only override for codex profile launch-flag detection.
 * `true` forces `--profile-v2`, `false` forces `--profile`, `null` clears.
 */
export function __setCodexProfileV2Override(value: boolean | null): void {
	codexProfileLaunchFlagOverride = value === null ? null : value ? "--profile-v2" : "--profile";
	cachedCodexProfileLaunchFlag = undefined;
	resetCodexHelpProbe();
}

/**
 * The flag the installed Codex accepts to select a dev3 profile. `--profile-v2`
 * existed only in a short transition window before it was renamed to
 * `--profile`/`-p` (same file-based semantics); newer codex rejects it outright.
 * Feature-detected from `codex --help` and cached for the process lifetime —
 * version numbers do not map reliably to the rename. See issue #611.
 */
async function getCodexProfileLaunchFlag(): Promise<CodexProfileLaunchFlag> {
	if (codexProfileLaunchFlagOverride !== null) return codexProfileLaunchFlagOverride;
	if (cachedCodexProfileLaunchFlag === undefined) {
		cachedCodexProfileLaunchFlag = detectCodexProfileLaunchFlag();
	}
	return cachedCodexProfileLaunchFlag;
}

/** Startup and task restoration share one bounded, asynchronous version probe. */
export function getCodexVersionCached(binary?: string, opts?: { fresh?: boolean }): Promise<string | null> {
	return detectCodexVersion(binary, opts);
}

/** Reset the shared probe for test isolation. */
export function __resetCodexVersionCache(): void {
	resetCodexVersionProbe();
}

/** Resolve the impure Codex launch runtime (active UI theme → profile/theme,
 *  and the feature-detected profile launch flag) into pure data the CodexAdapter
 *  consumes. Only called for Codex launches so non-Codex agents never trigger the
 *  `codex --help` probe. */
async function codexLaunchRuntime(): Promise<CodexLaunchRuntime> {
	return {
		themedProfile: getCodexProfileForCurrentUiTheme(),
		theme: getCodexThemeForCurrentUiTheme(),
		profileLaunchFlag: await getCodexProfileLaunchFlag(),
		keepScrollback: (await loadSettings()).codexFullScreen === false,
	};
}

export interface CommandOptions {
	/** When true, resume the previous session instead of starting a new one.
	 *  Supported agents: Claude (--continue), Codex (resume <id>; never --last),
	 *  Gemini (--resume latest), Cursor Agent (--continue). */
	resume?: boolean;
	/** Specific session ID to resume or pre-assign. When resuming, agents that
	 *  support targeted resume (e.g. Claude --resume <id>) use this instead of
	 *  --continue. For fresh launches, Claude uses --session-id <id>. */
	sessionId?: string;
	/** When true, skip injecting the dev3 protocol out-of-band (Claude:
	 *  --append-system-prompt; Codex: `-c developer_instructions=...`).
	 *  Used for review agents that rely on hooks instead of system-prompt instructions. */
	skipSystemPrompt?: boolean;
	/** The user profile block (`loadProfileSection`), "" when it is off. Set by the async launch path. */
	userProfile?: string;
	/** Global `agentRateLimitTracking` setting; agy's statusLine hook reads quota only while it is on. */
	rateLimitTracking?: boolean;
	/** The task stands on someone else's branch (see ensureAgentTrust). */
	foreignCode?: boolean;
	/** Setup can still change workspace files before the agent starts. */
	setupPending?: boolean;
	/** Reattachment discards the generated command, so skip workspace probes. */
	reconnect?: boolean;
	/** Path to the generated settings file that routes the Claude statusLine
	 *  through `dev3 statusline` (rate-limit capture + delegation to the user's
	 *  original statusLine). Injected as `--settings <path>` for Claude-based
	 *  agents. Set automatically by resolveCommandForAgent/resolveCommandForProject
	 *  when rate-limit tracking is enabled. */
	statuslineSettingsFile?: string;
	/** The LLM backend selected for this agent. The provider registry decides how
	 *  the pinned model is delivered: via injected env (Claude on Bedrock —
	 *  ANTHROPIC_MODEL, --model omitted) or via a rewritten --model value plus
	 *  routing args (Codex on Bedrock — `-c model_provider="amazon-bedrock-runtime"`). */
	llmProvider?: LlmProvider;
	/** Per-launch managed account selection (agent account switcher). `undefined`
	 *  → use the registry default (the preselect); `null` → force the system
	 *  login (~/.claude / ~/.codex); a string → that specific managed account.
	 *  Threaded into the account env resolution so each spawned session locks to
	 *  its chosen account instead of a single global active one. */
	accountId?: string | null;
	/** Per-launch AWS profile pick for a Bedrock agent (`ProviderSettings.profiles`):
	 *  `undefined` → the agent's default profile; `null` → none; a name → that entry. */
	bedrockProfile?: string | null;
	/** `accountId` was read from stored task/pane state, not picked for this launch: a Claude
	 *  account removed since then falls back to the default instead of failing the launch. */
	accountFromStore?: boolean;
	/** The project env the launch runs under. A CLAUDE_CONFIG_DIR it pins beats the
	 *  default account, and then the account env does not clear the project's own keys. */
	projectEnv?: Record<string, string>;
	/** A resumed pane that launched on the project folder's own login (`PaneSessionEntry.projectLogin`). */
	projectLogin?: boolean;
	/** Fresh-launch routing context. Present → an `"auto"` account (or a default
	 *  set to Auto) is resolved by the usage-balanced router. Resume paths never
	 *  pass it, so a resumed conversation is never re-routed. */
	autoRouting?: AutoRoutingContext;
	/** Raw CLI args contributed by the preset's model roles (Codex's `-c` config
	 *  overrides). Appended after the provider's own routing args; the adapter
	 *  shell-escapes them. */
	modelRoleArgs?: string[];
	/** Where the task runs, which picks the protocol variant. Absent → the worktree one. */
	protocolMode?: ProtocolMode;
	/** The project has dev3 artifacts turned off: the protocol does not teach them and their skills are hidden. */
	artifactsOff?: boolean;
}

/**
 * Build a minimal resume command for a given agent command name and session ID.
 * Used for resuming sessions after tmux death / app restart. Delegated to the
 * agent adapter (single source of truth for resume syntax + capability).
 */
export function buildResumeCommand(agentCmd: string, sessionId?: string, family?: AgentFamily): string | null {
	// Same boundary rule as resolveAgentCommand: this string is re-parsed by a
	// wrapper script, so the binary is spelled as a command for that dialect.
	return getAgentAdapter(agentCmd, family).buildResumeCommand(commandToken(agentCmd), sessionId);
}

/** Returns true when the agent CLI supports session resumption. */
export function supportsResume(baseCmd: string, family?: AgentFamily): boolean {
	return getAgentAdapter(baseCmd, family).supportsResume;
}

/** Returns true when the agent supports pre-assigned session IDs at launch time
 *  (accept a UUID on first launch and resume it later by ID). See each adapter
 *  for the per-agent details (e.g. Codex/OpenCode cannot pre-assign). */
export function supportsPreAssignedSessionId(baseCmd: string, family?: AgentFamily): boolean {
	return getAgentAdapter(baseCmd, family).supportsPreAssignedSessionId;
}

/**
 * Assemble the full launch command for an agent. All per-agent flag/quote/order
 * logic lives in the selected AgentAdapter (decision 124); this resolves the
 * impure inputs the pure adapter needs — the third-party-provider skip-model
 * rule and the Codex theme/profile runtime — and threads them in.
 */
export async function resolveAgentCommand(
	agent: CodingAgent,
	config: AgentConfiguration | undefined,
	ctx: TemplateContext,
	options?: CommandOptions,
): Promise<string> {
	return (await resolveAgentCommandDetails(agent, config, ctx, options)).command;
}

export async function resolveAgentCommandDetails(
	agent: CodingAgent,
	config: AgentConfiguration | undefined,
	ctx: TemplateContext,
	options?: CommandOptions,
): Promise<{ command: string; openCodeLaunch?: OpenCodeLaunchSpec }> {
	const baseCmd = config?.baseCommandOverride || agent.baseCommand;
	assertQaScopeAgent(baseCmd);
	const adapter = getAgentAdapter(baseCmd, agent.agentFamily);

	const profile = options?.skipSystemPrompt ? "" : options?.userProfile ?? "";
	const bareProtocol = options?.skipSystemPrompt ? undefined : launchProtocol(adapter, options?.protocolMode ?? "worktree", options?.artifactsOff === true);
	const protocol = bareProtocol && profile
		? { body: `${bareProtocol.body}\n\n${profile}`, fileName: profilePromptFileName(bareProtocol.fileName, options?.foreignCode === true) }
		: bareProtocol;
	// The launch prompt is the first place an agent reads its description: tokens carry their path.
	const described = { ...ctx, taskDescription: await withAbsolutePaths(ctx.taskDescription, LAUNCH_ANNOTATION_MAX_ADDED_CHARS) };
	const foldered = !options?.skipSystemPrompt && !adapter.skillFamily && options?.protocolMode === "shared-folder"
		? { ...described, taskDescription: withSharedFolderNotice(described.taskDescription) }
		: described;
	const noticed = options?.artifactsOff && !options.skipSystemPrompt && !adapter.skillFamily && !PROFILE_FROM_HOOK_COMMANDS.has(adapter.command)
		? { ...foldered, taskDescription: withArtifactsOffNotice(foldered.taskDescription) }
		: foldered;
	// No protocol channel and no SessionStart hook: the brief is the only way in, and an empty one stays empty.
	const launchCtx = profile && !adapter.skillFamily && !PROFILE_FROM_HOOK_COMMANDS.has(adapter.command) && noticed.taskDescription.trim()
		? { ...noticed, taskDescription: `${noticed.taskDescription}\n\n${profile}` }
		: noticed;
	const workspaceTrusted = adapter.command === "agy" && options?.foreignCode && !options.setupPending && !options.reconnect
		? await isAgyWorkspaceTrusted(ctx.worktreePath)
		: false;
	const adapterOptions: AdapterLaunchOptions = {
		opencodeProtocol: agent.opencodeProtocol,
		resume: options?.resume,
		sessionId: options?.sessionId,
		skipSystemPrompt: options?.skipSystemPrompt,
		statuslineSettingsFile: options?.statuslineSettingsFile,
		// Under an env-delivering backend (e.g. Bedrock for Claude) the model comes
		// from injected env (ANTHROPIC_MODEL), so the adapter omits --model.
		skipModelForProvider: providerOmitsModelFlag(options?.llmProvider),
		// Backend routing args (e.g. Codex on Bedrock) plus the preset's model-role
		// overrides, shell-escaped by the adapter.
		providerArgs: launchExtraArgs(options, options?.artifactsOff && adapter.command === "codex" ? codexArtifactsOffArgs(await getCodexVersionCached(baseCmd)) : []),
		// Codex-only: resolve the theme/profile runtime (impure) here so the pure
		// adapter stays pure. Non-Codex agents skip it (avoids the codex --help probe).
		codex: adapter.command === "codex" ? await codexLaunchRuntime() : undefined,
		// agy trusts a workspace by its resolved path only, and resolving one touches the disk.
		agy: adapter.command === "agy"
			? {
				worktreeRealPath: await realWorktreePath(ctx.worktreePath),
				accountHome: resolveAccountHome(),
				trackRateLimits: options?.rateLimitTracking,
				requireTrustPrompt: options?.foreignCode && !workspaceTrusted,
			}
			: undefined,
		// The protocol reaches Claude as a file on every platform: Windows cannot
		// carry it on the command line, and POSIX argv is what `pkill -f` matches
		// against. Resolved here because writing one is impure and adapters are not.
		systemPromptFile: protocol && SYSTEM_PROMPT_FILE_COMMANDS.has(adapter.command)
			? ensureAgentSystemPromptFile(protocol.fileName, protocol.body)
			: undefined,
		protocolBody: protocol?.body,
	};

	// The adapter returns argv with the binary first; only the boundary knows the
	// command line is about to be re-parsed by a wrapper script, so the binary is
	// spelled as a command here rather than in six adapters.
	const [binary, ...args] = adapter.launchArgs(baseCmd, config, launchCtx, adapterOptions);
	const command = [commandToken(binary ?? baseCmd), ...args].join(" ");
	// A long brief outranks the profile: past the Windows ceiling the agent would not start at all.
	if (profile && process.platform === "win32" && command.length > WINDOWS_COMMAND_LINE_LIMIT - PROFILE_LINE_MARGIN) {
		log.warn("User profile left out: the launch command is too long for Windows", { chars: command.length });
		return resolveAgentCommandDetails(agent, config, ctx, { ...options, userProfile: "" });
	}
	return adapter.command === "opencode" && agent.opencodeProtocol === "v2"
		? { command, openCodeLaunch: buildOpenCodeLaunchSpec(config, launchCtx, adapterOptions) }
		: { command };
}

/** The worktree's realpath (`/tmp` → `/private/tmp`), or undefined when it cannot be resolved. */
async function realWorktreePath(worktreePath: string): Promise<string | undefined> {
	if (!worktreePath) return undefined;
	try {
		return await realpath(worktreePath);
	} catch {
		return undefined;
	}
}

/**
 * The file this adapter's protocol body was written to, or undefined when the
 * adapter has no flag that takes one.
 *
 * The file is used on every platform, not only where the command line is too
 * short to carry the body. Inline, the ~29 KB of protocol prose sits in the
 * agent's argv, where `pkill -f` / `pgrep -f` and `ps` see it: any pattern that
 * appears as an ordinary word in that prose matches every running agent, so one
 * agent's routine cleanup SIGTERMed all of its siblings (#1734).
 *
 * Claude (`--append-system-prompt-file`), omp and pi (`--append-system-prompt`,
 * which both read a file when the value names one) have such a flag. Codex delivers
 * the body through `-c developer_instructions=…` and the rest concatenate it
 * onto the prompt, so on Windows those launches are still over the ceiling — a
 * separate per-agent channel, not something this function can paper over.
 *
 * A failed write throws rather than falling back to the inline body: that
 * fallback is the argv exposure being closed.
 */
const SYSTEM_PROMPT_FILE_COMMANDS = new Set(["claude", "omp", "pi"]);

/** Agents whose SessionStart hook hands them the protocol and the user profile (`dev3 agy-hook`, `dev3 copilot-hook`). */
const PROFILE_FROM_HOOK_COMMANDS = new Set(["agy", "copilot"]);

/** Room left on a Windows line for what the wrapper adds, before the user profile is dropped. */
const PROFILE_LINE_MARGIN = 500;

/** The protocol this launch injects and its own file name (`claude`, `claude-shared-folder`, …),
 *  or undefined for an adapter that injects none. */
function launchProtocol(
	adapter: { command: string; skillFamily?: SkillFamily },
	mode: ProtocolMode,
	artifactsOff: boolean,
): { body: string; fileName: string } | undefined {
	if (!adapter.skillFamily) return undefined;
	const fileName = `${adapter.command}${mode === "worktree" ? "" : `-${mode}`}${artifactsOff ? "-no-artifacts" : ""}`;
	return { body: skillBodyFor(adapter.skillFamily, mode, artifactsOff), fileName };
}

/** Every raw arg a launch adds beyond the preset's own: the selected backend's
 *  routing args, the preset's model-role overrides, then `more`. Undefined when
 *  there are none, so nothing changes for an ordinary launch. */
function launchExtraArgs(options: CommandOptions | undefined, more: string[]): string[] | undefined {
	const args = [
		...(getProviderDefinition(options?.llmProvider)?.enableArgs ?? []),
		...(options?.modelRoleArgs ?? []),
		...more,
	];
	return args.length > 0 ? args : undefined;
}

/**
 * Route this launch through the model catalog when its preset binds roles: start
 * the sidecar, inject the agent's own role delivery, pin the launch model. An
 * explicit `envVars` entry still wins. Throws rather than launching unrouted,
 * which would silently hit the agent's native API under the wrong model.
 */
export async function applyModelRoleLaunch(
	baseCmd: string,
	config: AgentConfiguration | undefined,
	extraEnv: Record<string, string>,
	options: CommandOptions,
	family?: AgentFamily,
): Promise<{ config: AgentConfiguration | undefined; options: CommandOptions; pinnedModel: boolean }> {
	const bindings = config?.modelRoles;
	if (!bindings || Object.keys(bindings).length === 0) return { config, options, pinnedModel: false };
	// Which CLI this is, not what the binary is called: a declared wrapper routes
	// through the slots of the agent it actually is.
	const cli = agentKey(baseCmd, family);
	if (modelRolesForAgent(cli).length === 0) return { config, options, pinnedModel: false };

	const catalog = loadModelCatalog();
	// A role pointing at a deleted model would otherwise launch unrouted, on the
	// agent's native API — the exact silent wrong-model case this feature exists
	// to prevent. Name the roles instead.
	const orphans = orphanedRoleBindings(bindings, catalog);
	if (orphans.length > 0) {
		throw new Error(
			`These model roles point at catalog models that no longer exist: ${orphans.join(", ")}. Fix the preset in Settings.`,
		);
	}

	const runtime = await ensureModelSidecar();
	const verdict = await preflightModelRoles(cli, bindings, catalog);
	if (!verdict.ok) {
		const detail = verdict.problems
			.map((p) => (p.roleId ? `${p.roleId}: ${p.code}${p.detail ? ` (${p.detail})` : ""}` : p.detail ?? p.code))
			.join("; ");
		throw new Error(`The model proxy cannot serve this preset's roles — ${detail}`);
	}

	const plan = resolveModelRoleLaunch(cli, bindings, catalog, runtime, config?.model);
	if (!plan) {
		// Roles are bound but nothing could be built from them — Codex without its
		// main model is the only way here. Launching would quietly use the agent's
		// own model instead of the one the preset promises.
		throw new Error("This preset binds model roles but not the model the agent actually launches with. Fix the preset in Settings.");
	}

	for (const [key, value] of Object.entries({ ...plan.env, ...roleUnsetEnv(plan) })) {
		if (config?.envVars && key in config.envVars) continue;
		extraEnv[key] = value;
	}

	// Metadata for a model Codex has never heard of. Best-effort by design:
	// without it the session still runs, on Codex's placeholder numbers.
	const args = [...plan.args];
	if (cli === "codex") {
		const catalogPath = await writeCodexModelCatalog(baseCmd, catalog);
		if (catalogPath) args.push(...codexModelCatalogArgs(catalogPath));
	}

	const pinnedModel = Boolean(plan.modelFlag && config);
	return {
		config: pinnedModel ? { ...(config as AgentConfiguration), model: plan.modelFlag } : config,
		options: args.length > 0 ? { ...options, modelRoleArgs: args } : options,
		pinnedModel,
	};
}

export function findConfig(
	agent: CodingAgent,
	configId: string | null | undefined,
): AgentConfiguration | undefined {
	// Fall back to the agent's defaultConfigId, then the first config
	const fallback = () =>
		agent.configurations.find((c) => c.id === agent.defaultConfigId) ||
		agent.configurations[0];
	if (!configId) return fallback();
	const exact = findAgentConfig(agent, configId);
	if (exact) return exact;
	// A removed preset id (e.g. "claude-bypass-sonnet") must land on its documented
	// successor, never on whatever happens to sit first in the list.
	const remapped = remapRetiredConfigId(configId);
	return (remapped && findAgentConfig(agent, remapped)) || fallback();
}

/** Default env vars injected for Claude-based agents. */
export const CLAUDE_DEFAULT_ENV: Record<string, string> = {
	CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "1",
	CLAUDE_CODE_NO_FLICKER: "1",
};

/**
 * Claude's defaults, plus the sandbox declaration a root box needs: Claude Code
 * exits(1) under uid 0 the moment bypass mode is merely reachable, and dev3
 * passes --allow-dangerously-skip-permissions on every launch.
 * See decisions/2026/08/27/claude-bypass-mode-under-root.md.
 */
export function claudeDefaultEnv(
	uid = process.getuid?.(),
	platform: string = process.platform,
): Record<string, string> {
	const sandbox: Record<string, string> = platform !== "win32" && uid === 0 ? { IS_SANDBOX: "1" } : {};
	return { ...CLAUDE_DEFAULT_ENV, ...sandbox };
}

/**
 * omp rings a terminal bell when a turn completes (`completion.notify`, on by
 * default). This env is omp's own kill switch for all terminal notifications;
 * dev3 ignores BEL for agents with status hooks, so it only keeps the pane quiet.
 */
export const OMP_DEFAULT_ENV: Record<string, string> = {
	PI_NOTIFICATIONS: "off",
};

/** Build default env vars for an agent based on which CLI it is. */
export function getDefaultEnvForAgent(agent: CodingAgent, config?: AgentConfiguration): Record<string, string> {
	const baseCmd = config?.baseCommandOverride || agent.baseCommand;
	if (isClaudeCommand(baseCmd, agent.agentFamily)) {
		return claudeDefaultEnv();
	}
	if (agentKey(baseCmd, agent.agentFamily) === "omp") {
		return { ...OMP_DEFAULT_ENV };
	}
	return {};
}

/** Attach the dev3-managed Claude settings file to CommandOptions. The file
 *  always suppresses the one-time bypass-permission confirmation
 *  (skipDangerousModePermissionPrompt), so it is injected regardless of
 *  rate-limit tracking; the statusLine wrapper is included only when tracking is
 *  on. Only Claude's adapter reads the option — other agents ignore it. */
function applyStatusLineOption(
	options: CommandOptions | undefined,
	settings: { agentRateLimitTracking?: boolean; statusLineShowAccount?: boolean; statusLineHideUsage?: boolean },
	bedrockProfile: { resolvedBedrockProfile?: string | null; bedrockProfileMissing?: string },
	launchEnv: Record<string, string>,
	worktreePath: string | undefined,
): CommandOptions | undefined {
	const includeStatusLine = settings.agentRateLimitTracking !== false;
	// Only a profile dev3 injected gets dev3's SSO refresh, and never over the user's own
	// awsAuthRefresh: flag settings outrank every settings file, so ours would shadow it.
	const awsSsoRefresh = !!bedrockProfile.resolvedBedrockProfile && !bedrockProfile.bedrockProfileMissing
		&& !claudeSettingsSetAwsAuthRefresh(launchEnv, worktreePath);
	const segment = settings.statusLineHideUsage ? "hidden" : settings.statusLineShowAccount ? "account" : "usage";
	const settingsFile = ensureClaudeStatusLineSettings(includeStatusLine, awsSsoRefresh, segment, options?.artifactsOff === true);
	if (!settingsFile) return options;
	return { ...options, statuslineSettingsFile: settingsFile };
}

/** Whether the launch's Claude user settings, or the worktree's project settings, already set `awsAuthRefresh`. */
export function claudeSettingsSetAwsAuthRefresh(launchEnv: Record<string, string>, worktreePath: string | undefined): boolean {
	const configDir = launchEnv.CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
	const files = [join(configDir, "settings.json")];
	if (worktreePath) files.push(join(worktreePath, ".claude", "settings.json"), join(worktreePath, ".claude", "settings.local.json"));
	return files.some((file) => {
		try {
			return typeof JSON.parse(readFileSync(file, "utf-8"))?.awsAuthRefresh === "string";
		} catch {
			return false;
		}
	});
}

function newestWorktreeTranscript(configDir: string, worktreePath: string): number | null {
	const store = claudeTranscriptDir(configDir, worktreePath);
	let newest: number | null = null;
	try {
		for (const name of readdirSync(store)) {
			if (!name.endsWith(".jsonl")) continue;
			const mtime = statSync(join(store, name)).mtimeMs;
			if (newest === null || mtime > newest) newest = mtime;
		}
	} catch {
		return newest;
	}
	return newest;
}

export interface ProjectFolderLaunch {
	projectEnv: Record<string, string>;
	projectPath: string;
	worktreePath: string;
	resume?: boolean;
	sessionId?: string;
}

/** Whether a Claude launch on `accountId` keeps the project's pinned folder: that folder is signed in
 *  to this account and, on a resume, holds the conversation (`--continue`: this worktree's newest).
 *  The launch and the resume account guard share it, so the two never disagree. */
export function claudeLaunchKeepsProjectFolder(accountId: string, launch: ProjectFolderLaunch): boolean {
	const pinnedDir = pinnedClaudeConfigDir(launch.projectEnv.CLAUDE_CONFIG_DIR, homedir(), launch.projectPath);
	if (!pinnedDir || !claudeAccountSignedIntoDir(accountId, pinnedDir)) return false;
	if (!launch.resume) return true;
	if (launch.sessionId) return claudeConfigDirHasSession(pinnedDir, launch.sessionId);
	const inProject = newestWorktreeTranscript(pinnedDir, launch.worktreePath);
	const inAccount = newestWorktreeTranscript(claudeAccountDir(accountId), launch.worktreePath);
	return inProject !== null && (inAccount === null || inProject > inAccount);
}

interface LaunchAccount {
	accountId: string | null | undefined;
	resolvedAccountId: string | null | undefined;
	pick?: AutoAccountPick;
	staleAccountDropped?: true;
	keepsProjectClaudeConfig?: true;
	projectLoginKept?: true;
	/** The account whose own env vars apply while the project's folder stays: the folder is signed in to it. */
	envAccountId?: string;
	/** The task names a login: an explicit pick, the router's pick, or the project folder's own login. */
	namesLogin?: true;
}

/** Whether a resume on this account finds its conversation: the saved id, or with none (`--continue`) any
 *  transcript of this worktree. An account that cannot be resolved sees nothing. Accounts sharing one projects
 *  store give one answer, so `scanned` (keyed by the store's real path) holds it for the rest of the routing call. */
function claudeAccountSeesConversation(accountId: string | null, sessionId: string | undefined, worktreePath: string, scanned: Map<string, boolean>): boolean {
	try {
		const configDir = claudeTranscriptConfigDir(accountId);
		const store = join(configDir, "projects");
		let storeKey = store;
		try {
			storeKey = realpathSync(store);
		} catch {
			// A missing store has nothing to share: the unresolved path keys it.
		}
		const known = scanned.get(storeKey);
		if (known !== undefined) return known;
		const sees = sessionId ? claudeConfigDirHasSession(configDir, sessionId) : newestWorktreeTranscript(configDir, worktreePath) !== null;
		scanned.set(storeKey, sees);
		return sees;
	} catch {
		return false;
	}
}

/** Which account a launch uses, before any env is built. `"auto"` (or a
 *  default set to Auto, with no account named) goes to the usage-balanced router;
 *  a resume of a conversation routes only Claude, onto an account that sees the
 *  conversation (`--continue`: one holding a transcript of this worktree).
 *  Everything explicit passes through untouched. A preset that pins its own
 *  config dir/home bypasses accounts entirely, so it is never routed. Auto with
 *  a project-pinned Claude folder, or no pick at all, keeps that folder: only an
 *  explicit account (or the system login) overrides a project pin, and a fresh
 *  launch on the account that folder is already signed in to keeps it too. */
async function resolveLaunchAccount(
	baseCmd: string,
	family: AgentFamily | undefined,
	extraEnv: Record<string, string>,
	options: CommandOptions | undefined,
	projectPath: string,
	worktreePath: string,
	/** False for a picker's question: no session starts, so the log names no launch. */
	logsLaunch = true,
	/** The preset's model: Auto picks the agy limit windows by it. */
	model?: string,
	/** AWS pays: a subscription's limits must neither pick nor refuse this launch. */
	paidByAws = false,
): Promise<LaunchAccount> {
	const kind: AgentAccountKind | null = isClaudeCommand(baseCmd, family)
		? "claude"
		: agentKey(baseCmd, family) === "codex"
			? "codex"
			: agentKey(baseCmd, family) === "omp"
				? "omp"
				: agentKey(baseCmd, family) === "agy"
					? "agy"
					: null;
	const requested = options?.accountId;
	let explicit = isAutoAccountId(requested) ? undefined : requested;
	const bypassed = kind === "claude" ? !!extraEnv.CLAUDE_CONFIG_DIR : kind === "codex" ? !!extraEnv.CODEX_HOME : kind === "omp" ? !!extraEnv.PI_CODING_AGENT_DIR : kind === "agy" ? !!extraEnv.HOME : true;
	if (!kind || bypassed) return { accountId: explicit, resolvedAccountId: undefined };
	let staleAccountDropped: true | undefined;
	if (kind === "claude" && options?.accountFromStore && typeof explicit === "string" && !claudeAccountRegistered(explicit)) {
		log.warn("Stored Claude account was removed — launching on the default account", { accountId: explicit });
		explicit = undefined;
		staleAccountDropped = true;
	}
	const pinnedDir = kind === "claude" && options?.projectEnv ? pinnedClaudeConfigDir(options.projectEnv.CLAUDE_CONFIG_DIR, homedir(), projectPath) : null;
	if (kind === "claude" && explicit === undefined && (options?.autoRouting?.claudeConfigPinned || pinnedDir != null)) {
		// The account the folder is signed in to keeps its own env vars: the folder stands in for its login.
		const folderAccount = pinnedDir ? claudeAccountForConfigDir(pinnedDir) : null;
		const envAccount = folderAccount ? { envAccountId: folderAccount } : {};
		// A resumed pane that ran on the folder's own login has no account to re-check it with.
		if (options?.projectLogin && !staleAccountDropped) return { accountId: undefined, resolvedAccountId: undefined, keepsProjectClaudeConfig: true, projectLoginKept: true, namesLogin: true, ...envAccount };
		return { accountId: undefined, resolvedAccountId: undefined, keepsProjectClaudeConfig: true, ...envAccount, ...(staleAccountDropped ? { staleAccountDropped } : {}) };
	}
	if (pinnedDir && options?.projectEnv && typeof explicit === "string" && claudeLaunchKeepsProjectFolder(explicit, { projectEnv: options.projectEnv, projectPath, worktreePath, resume: options.resume, sessionId: options.sessionId })) {
		if (logsLaunch) log.info("Picked Claude account is the project folder's own login — keeping the project folder", { accountId: explicit.slice(0, 8) });
		return { accountId: undefined, resolvedAccountId: undefined, keepsProjectClaudeConfig: true, projectLoginKept: true, namesLogin: true, envAccountId: explicit };
	}
	const settle = (accountId: string | null | undefined): LaunchAccount => {
		const resolvedAccountId = effectiveAccountId(kind, accountId);
		return {
			accountId,
			resolvedAccountId,
			...(staleAccountDropped ? { staleAccountDropped } : {}),
			...(accountId !== undefined && resolvedAccountId !== undefined ? { namesLogin: true as const } : {}),
		};
	};
	const routing = options?.autoRouting;
	if (paidByAws || !routing || !isRoutableAccountKind(kind) || (options?.resume && kind !== "claude")) return settle(explicit);
	const wantsAuto = isAutoAccountId(requested) || ((requested === undefined || staleAccountDropped) && (await isAutoAccountDefault(kind)));
	if (!wantsAuto) return settle(explicit);
	// A Claude resume routes only onto an account whose folder holds its conversation (`--continue`: this worktree's).
	const resumes = kind === "claude" && !!options?.resume;
	const scanned = new Map<string, boolean>();
	const pick = await pickAutoAccount({
		kind,
		exclusions: routing.exclusions,
		reservationKey: routing.reservationKey,
		model,
		...(resumes ? { canUse: (accountId: string | null) => claudeAccountSeesConversation(accountId, options?.sessionId, worktreePath, scanned) } : {}),
	});
	return { accountId: pick.accountId, resolvedAccountId: pick.accountId, pick, namesLogin: true, ...(staleAccountDropped ? { staleAccountDropped } : {}) };
}

/** What a launch picker's choice does to a Claude session, read off the launcher's own resolver so
 *  the picker and the launch never disagree. `accountId` is the pick: undefined is no pick, null the
 *  system login. The project's pinned folder either holds the session or not, and the project env's
 *  backend keys reach it only when the launch names no login. */
export async function resolveClaudePickLaunch(accountId: string | null | undefined, launch: ProjectFolderLaunch): Promise<{ projectFolder: boolean; keepsProjectBackend: boolean }> {
	const options = { accountId, projectEnv: launch.projectEnv, resume: launch.resume, sessionId: launch.sessionId };
	const account = await resolveLaunchAccount("claude", undefined, {}, options, launch.projectPath, launch.worktreePath, false);
	return { projectFolder: account.keepsProjectClaudeConfig === true, keepsProjectBackend: account.namesLogin !== true };
}

/** Inject the active managed account's env into Claude-based commands (agent
 *  account switcher): CLAUDE_CONFIG_DIR for OAuth accounts, plus ANTHROPIC_*
 *  and extra vars for API profiles. An explicit CLAUDE_CONFIG_DIR in the
 *  config's envVars disables the injection entirely, and per-key values set by
 *  the config always win. Affects new sessions only; running agents keep their
 *  in-memory credentials. Throws when the selected account cannot launch. */
async function applyClaudeAccountEnv(
	baseCmd: string,
	extraEnv: Record<string, string>,
	accountId?: string | null,
	family?: AgentFamily,
	keepsProjectClaudeConfig?: boolean,
	projectEnv?: Record<string, string>,
	envAccountId?: string,
): Promise<void> {
	if (!isClaudeCommand(baseCmd, family) || extraEnv.CLAUDE_CONFIG_DIR) return;
	// Not caught: an account that cannot launch must fail the launch, not fall back to the system login.
	const accountEnv = await getActiveClaudeSessionEnv(keepsProjectClaudeConfig ? null : accountId);
	// Clear a previous API profile's leftovers, but let the project env's folder through.
	if (keepsProjectClaudeConfig) delete accountEnv.CLAUDE_CONFIG_DIR;
	if (envAccountId) Object.assign(accountEnv, getClaudeAccountUserEnv(envAccountId));
	fillAccountEnv(extraEnv, accountEnv, projectEnv, (key) => key === "CLAUDE_CONFIG_DIR" || isClaudeBackendKey(key));
}

/** Fill the keys `extraEnv` lacks from the account env. An unset marker never erases a key the
 *  project env sets, except the keys `unsetsOwn` names: the kind's own variable and credentials. */
function fillAccountEnv(
	extraEnv: Record<string, string>,
	accountEnv: Record<string, string>,
	projectEnv: Record<string, string> | undefined,
	unsetsOwn?: (key: string) => boolean,
): void {
	for (const [key, value] of Object.entries(accountEnv)) {
		if (key in extraEnv) continue;
		if (value === ENV_UNSET && projectEnv && key in projectEnv && !unsetsOwn?.(key)) continue;
		extraEnv[key] = value;
	}
}

/** Clear the other accounts' env keys a tmux session may still hold, on a launch of an account-aware
 *  agent. A key the launch or the project env sets is left alone. Runs after the launch config is
 *  resolved: a restored shell value must not read as an explicit override (e.g. `ANTHROPIC_MODEL`). */
function fillOtherAccountsEnv(baseCmd: string, family: AgentFamily | undefined, extraEnv: Record<string, string>, projectEnv: Record<string, string> | undefined): void {
	const kind = agentKey(baseCmd, family);
	if (!isClaudeCommand(baseCmd, family) && kind !== "codex" && kind !== "omp" && kind !== "pi" && kind !== "agy") return;
	for (const [key, value] of Object.entries(otherAccountsEnvCleanup())) {
		if (!(key in extraEnv) && !(projectEnv && key in projectEnv)) extraEnv[key] = value;
	}
}

/** Where Gemini looks for system defaults when no variable names a file. */
const GEMINI_SYSTEM_DIR = process.platform === "darwin" ? "/Library/Application Support/GeminiCli" : process.platform === "win32" ? "C:\\ProgramData\\gemini-cli" : "/etc/gemini-cli";

/** Hide the artifact skills from OpenCode and Gemini for this launch. A value the user already has is never replaced. */
export async function applyArtifactsOffEnv(baseCmd: string, family: AgentFamily | undefined, extraEnv: Record<string, string>, options: CommandOptions | undefined): Promise<void> {
	if (!options?.artifactsOff) return;
	const isSet = (key: string): boolean => [extraEnv, options.projectEnv, process.env].some((env) => env?.[key]);
	const kind = agentKey(baseCmd, family);
	if (kind === "opencode" && !isSet("OPENCODE_PERMISSION")) extraEnv.OPENCODE_PERMISSION = OPENCODE_ARTIFACTS_OFF_PERMISSION;
	if (kind !== "gemini" || isSet("GEMINI_CLI_SYSTEM_DEFAULTS_PATH") || isSet("GEMINI_CLI_SYSTEM_SETTINGS_PATH")) return;
	if (existsSync(join(GEMINI_SYSTEM_DIR, "system-defaults.json"))) return;
	const path = join(DEV3_HOME, "data", "gemini-no-artifacts.json");
	try {
		await atomicWriteFile(path, GEMINI_ARTIFACTS_OFF_DEFAULTS);
		extraEnv.GEMINI_CLI_SYSTEM_DEFAULTS_PATH = path;
	} catch (error) {
		log.warn("Could not hide the artifact skills from Gemini", { error: String(error) });
	}
}

/** Unset the project's backend env under a picked login, unless the agent itself set the key. */
function dropProjectClaudeBackendEnv(extraEnv: Record<string, string>, projectEnv: Record<string, string>): void {
	for (const key of Object.keys(projectEnv)) {
		if (isClaudeBackendKey(key) && !(key in extraEnv)) extraEnv[key] = ENV_UNSET;
	}
}

/** The project env a Claude launch keeps: all of it in the project's own folder, none of
 *  its backend keys under a named login. */
function applyProjectClaudeEnv(baseCmd: string, family: AgentFamily | undefined, extraEnv: Record<string, string>, account: LaunchAccount, projectEnv?: Record<string, string>): void {
	if (!projectEnv) return;
	if (account.keepsProjectClaudeConfig) keepProjectClaudeEnv(extraEnv, projectEnv);
	if (account.namesLogin && isClaudeCommand(baseCmd, family)) dropProjectClaudeBackendEnv(extraEnv, projectEnv);
}

/** A launch that kept the project's Claude folder runs on the project's env: drop the
 *  account env's ENV_UNSET for keys the project sets (they reach the session through the
 *  project env, never the `--model` rewrite), and name the folder for panes that export only
 *  this env. An explicit pick keeps every sentinel, so no project credential joins its login. */
export function keepProjectClaudeEnv(extraEnv: Record<string, string>, projectEnv: Record<string, string>): void {
	for (const key of Object.keys(projectEnv)) {
		if (extraEnv[key] === ENV_UNSET) delete extraEnv[key];
	}
	if (projectEnv.CLAUDE_CONFIG_DIR && !("CLAUDE_CONFIG_DIR" in extraEnv)) extraEnv.CLAUDE_CONFIG_DIR = projectEnv.CLAUDE_CONFIG_DIR;
}

/** Inject the selected Codex account's CODEX_HOME into a Codex launch. Mirrors
 *  applyClaudeAccountEnv: an explicit CODEX_HOME in the config's envVars disables
 *  the injection, and `accountId` selects a specific account for THIS session
 *  (per-launch selector). Affects new sessions only. */
async function applyCodexAccountEnv(
	baseCmd: string,
	extraEnv: Record<string, string>,
	accountId?: string | null,
	family?: AgentFamily,
	launchDir?: string,
	projectEnv?: Record<string, string>,
): Promise<void> {
	// Codex account switcher is an orthogonal feature (kept in front of the
	// adapter seam), but it still keys on which CLI this is, not on the file name.
	if (agentKey(baseCmd, family) !== "codex") return;
	// Codex resolves a relative CODEX_HOME from the launch dir, not from this process.
	const syncHome = (home: string) => syncCodexDev3Rules(launchDir ? resolvePath(launchDir, home) : home, homedir());
	if (extraEnv.CODEX_HOME) {
		if (extraEnv.CODEX_HOME !== ENV_UNSET) syncHome(extraEnv.CODEX_HOME);
		return;
	}
	try {
		fillAccountEnv(extraEnv, await getActiveCodexSessionEnv(accountId), projectEnv);
	} catch (err) {
		log.warn("Failed to resolve active Codex account env", { error: String(err) });
	}
	// Launch env order: project env, then these extras, so an account home above wins over it.
	if (!extraEnv.CODEX_HOME && projectEnv?.CODEX_HOME && projectEnv.CODEX_HOME !== ENV_UNSET) syncHome(projectEnv.CODEX_HOME);
}

/** Inject the selected agy account's HOME and markers into an agy launch, whatever binary the preset
 *  runs. Only new sessions are affected; the system login unsets the markers and keeps its HOME. */
async function applyAgyAccountEnv(
	baseCmd: string,
	extraEnv: Record<string, string>,
	accountId?: string | null,
	family?: AgentFamily,
	projectEnv?: Record<string, string>,
): Promise<void> {
	// A preset that sets its own HOME pins its home, as a preset's CODEX_HOME does.
	if (agentKey(baseCmd, family) !== "agy" || extraEnv.HOME) return;
	// Not caught: a home that cannot be built must fail the launch, not run agy on the system login.
	fillAccountEnv(extraEnv, await getActiveAgySessionEnv(accountId), projectEnv, (key) => AGY_ACCOUNT_ENV_KEYS.includes(key));
}

/** Inject the selected omp or pi account's PI_CODING_AGENT_DIR (its own
 *  credentials and sessions). Same rules as Codex: an explicit value in the
 *  config's envVars wins, and only new sessions are affected. */
async function applyAgentDirAccountEnv(
	baseCmd: string,
	extraEnv: Record<string, string>,
	accountId?: string | null,
	family?: AgentFamily,
	projectEnv?: Record<string, string>,
): Promise<void> {
	const kind = agentKey(baseCmd, family);
	if ((kind !== "omp" && kind !== "pi") || extraEnv.PI_CODING_AGENT_DIR) return;
	try {
		fillAccountEnv(extraEnv, await getActiveAgentDirSessionEnv(kind, accountId), projectEnv, (key) => key === "PI_CODING_AGENT_DIR");
	} catch (err) {
		log.warn("Failed to resolve active agent-dir account env", { kind, error: String(err) });
	}
}

/** Prepend omp's dev3 defaults (`--config` overlay, see omp-launch-defaults.ts)
 *  for whatever the user's own omp config leaves unset. Never fails a launch. */
function withOmpLaunchDefaults(
	config: AgentConfiguration | undefined,
	baseCmd: string,
	extraEnv: Record<string, string>,
	worktreePath: string,
	family?: AgentFamily,
): AgentConfiguration | undefined {
	if (agentKey(baseCmd, family) !== "omp" || hasOmpFlag(config?.additionalArgs, "--config")) return config;
	try {
		const agentDir = extraEnv.PI_CODING_AGENT_DIR === ENV_UNSET ? undefined : extraEnv.PI_CODING_AGENT_DIR;
		const args = ompDefaultsArgs({ agentDir, worktreePath });
		if (args.length === 0) return config;
		return { ...(config ?? { id: "", name: "" }), additionalArgs: [...args, ...(config?.additionalArgs ?? [])] };
	} catch (err) {
		log.warn("Failed to apply omp launch defaults", { error: String(err) });
		return config;
	}
}

/** Rewrite a Claude preset's `--model` flag to the active API profile's override.
 *  Claude Code gives the CLI flag precedence over env, and dev3 presets pass
 *  concrete model ids — so without rewriting the flag, an API profile's per-slot
 *  (`ANTHROPIC_DEFAULT_<FAMILY>_MODEL`) or master model would silently never
 *  apply. Preference order: the preset id's family slot, then a bare
 *  ANTHROPIC_MODEL escape hatch (e.g. a manual config env var). Claude only. */
export function applyModelOverride(
	config: AgentConfiguration | undefined,
	baseCmd: string,
	extraEnv: Record<string, string>,
	agentFamily?: AgentFamily,
): AgentConfiguration | undefined {
	// No config → no --model flag is emitted, so any env var wins on its own.
	if (!config?.model || !isClaudeCommand(baseCmd, agentFamily)) return config;
	// ENV_UNSET sentinels (cleared vars after an account switch) are "not set".
	const pick = (v: string | undefined) => (v && v !== ENV_UNSET ? v : undefined);
	const family = claudeModelFamily(config.model);
	const familyOverride = family ? pick(extraEnv[`ANTHROPIC_DEFAULT_${family.toUpperCase()}_MODEL`]) : undefined;
	const override = familyOverride ?? pick(extraEnv.ANTHROPIC_MODEL);
	if (!override) return config;
	return { ...config, model: override };
}

/** Apply the binary path override. A user-chosen path is strict: when the file
 *  is missing or not executable the launch fails, because falling back to the
 *  system binary would run a different program than the one the user chose. An
 *  auto-cached path applies only while it still exists and still names the
 *  binary the agent's base command does — an edited base command must win over
 *  a stale cache.
 *
 *  Swapping in the path REPLACES the base command, so the agent's identity would
 *  otherwise be re-guessed from the new file name: pointing built-in Claude at
 *  `~/bin/my-claude` turned it into an unknown CLI and killed resume, hooks and
 *  the dev3 protocol, even though the user only said where the binary lives.
 *  Pin the family the original command resolved to (an explicit declaration
 *  still wins) so a path override changes only how the agent is spawned. */
export function applyBinaryPathOverride(
	agent: CodingAgent,
	cachedPaths: Record<string, string> | undefined,
	customPaths?: Record<string, string>,
): CodingAgent {
	const broken = brokenCustomPath(agent.id, customPaths);
	if (broken) throw new Error(customExecutableMessage(agent.name, broken));
	const path = agentBinaryPathOverride(agent.id, agent.baseCommand, cachedPaths, customPaths);
	if (!path || !existsSync(path)) return agent;
	// Only pin a family the ORIGINAL command actually resolved to. When it was
	// unrecognized too, leave the field alone so the path's own name still gets
	// its chance — pinning "none" there would be strictly worse than today.
	const pinned = isKnownAgentCommand(agent.baseCommand) ? autoAgentFamily(agent.baseCommand) : undefined;
	const agentFamily = agent.agentFamily ?? pinned;
	return { ...agent, baseCommand: path, ...(agentFamily ? { agentFamily } : {}) };
}

/** A resolved launch: the command line, the records it came from, the env to
 *  inject, and — separately from the agent record — which CLI this launch IS.
 *  The family is what every downstream step (resume, trust, hooks, skill prefix)
 *  must key on; deriving it again from the command name would re-open the very
 *  hole that made a renamed Claude binary unresumable. */
export interface ResolvedAgentCommand<A extends CodingAgent | null = CodingAgent> {
	command: string;
	agent: A;
	config: AgentConfiguration | undefined;
	extraEnv: Record<string, string>;
	agentFamily: AgentFamily | undefined;
	/** The model id this launch actually carries, after provider pinning and API
	 *  profile overrides — what a CLI-capability gate must be judged on, not the
	 *  preset's own `model`. Undefined when a third-party backend delivers the
	 *  model via env, since then the request never reaches the vendor endpoint
	 *  whose version floor the gate knows about. */
	launchModel: string | undefined;
	openCodeLaunch?: OpenCodeLaunchSpec;
	/** The account the launch really uses (default applied): a managed id, null
	 *  for the system login, undefined when this harness has no account registry
	 *  or the preset pins its own config dir. What a pane should record. */
	resolvedAccountId?: string | null;
	/** Set when the usage-balanced router chose `resolvedAccountId`. */
	accountPick?: AutoAccountPick;
	/** The stored Claude account no longer exists; the default was used instead. */
	staleAccountDropped?: true;
	/** The picked Claude account is the one the project's own folder is signed in to, so the
	 *  launch kept that folder. A pane records no account, and resume then finds it there. */
	projectLoginKept?: true;
	/** The AWS profile entry this launch injected (null = none). Absent when the
	 *  agent takes no AWS profile. What a pane records so resume reuses it. */
	resolvedBedrockProfile?: string | null;
	/** The picked AWS profile is no longer listed on the agent: nothing was injected,
	 *  and `resolvedBedrockProfile` keeps the name so restoring it switches back. */
	bedrockProfileMissing?: string;
}

export async function resolveCommandForAgent(
	agentId: string,
	configId: string | null,
	ctx: TemplateContext,
	options?: CommandOptions,
): Promise<ResolvedAgentCommand> {
	const allAgents = await getAllAgents();
	const agent = allAgents.find((a) => a.id === agentId);
	if (!agent) {
		throw new Error(`Agent not found: ${agentId}`);
	}
	const config = findConfig(agent, configId);

	const settings = await loadSettings();
	const agentWithPath = withBedrockGeo(applyBinaryPathOverride(agent, settings.agentBinaryPaths, enforcedCustomBinaryPaths(settings)), config?.bedrockGeo);
	notifyStaleCustomPath(agent, settings);

	// Resolve the session env BEFORE building the command: an active API
	// profile's model override must rewrite the preset's --model flag.
	const baseCmd = config?.baseCommandOverride || agentWithPath.baseCommand;
	// Order: agent-type defaults → provider env (Bedrock) → config envVars
	// (wins last, so an explicit envVars override still applies) → managed
	// account env (fills only keys not already set, so all of the above win).
	const extraEnv: Record<string, string> = {
		...getDefaultEnvForAgent(agent, config),
		...providerEnvForAgent(agentWithPath, config),
	};
	if (config?.envVars) {
		Object.assign(extraEnv, config.envVars, presetModelSlotEnv(agentProvider(agentWithPath, config), config.model, config.envVars));
	}
	const bedrockProfile = applyBedrockProfileEnv(agentWithPath, config, extraEnv, options);
	const account = await resolveLaunchAccount(baseCmd, agentWithPath.agentFamily, extraEnv, options, ctx.projectPath, ctx.worktreePath, true, config?.model, !!agentAwsProvider(agentWithPath, config?.baseCommandOverride));
	await applyClaudeAccountEnv(baseCmd, extraEnv, account.accountId, agentWithPath.agentFamily, account.keepsProjectClaudeConfig, options?.projectEnv, account.envAccountId);
	applyProjectClaudeEnv(baseCmd, agentWithPath.agentFamily, extraEnv, account, options?.projectEnv);
	await applyCodexAccountEnv(baseCmd, extraEnv, account.accountId, agentWithPath.agentFamily, ctx.worktreePath, options?.projectEnv);
	await applyAgentDirAccountEnv(baseCmd, extraEnv, account.accountId, agentWithPath.agentFamily, options?.projectEnv);
	await applyAgyAccountEnv(baseCmd, extraEnv, account.accountId, agentWithPath.agentFamily, options?.projectEnv);
	// After the account env: its CLAUDE_CONFIG_DIR names the user settings to check.
	const providerOpts = withProviderOptions(applyStatusLineOption(options, settings, bedrockProfile, extraEnv, ctx.worktreePath), agentWithPath, config);
	const routed = await applyModelRoleLaunch(baseCmd, config, extraEnv, providerOpts, agentWithPath.agentFamily);
	const launchConfig = withOmpLaunchDefaults(
		resolveLaunchConfig(routed.config, agentWithPath, baseCmd, extraEnv, routed.pinnedModel),
		baseCmd, extraEnv, ctx.worktreePath, agentWithPath.agentFamily,
	);
	fillOtherAccountsEnv(baseCmd, agentWithPath.agentFamily, extraEnv, options?.projectEnv);
	await applyArtifactsOffEnv(baseCmd, agentWithPath.agentFamily, extraEnv, options);
	const commandResolution = await resolveAgentCommandDetails(agentWithPath, launchConfig, ctx, {
		...routed.options,
		userProfile: await loadProfileSection(options?.foreignCode === true),
		rateLimitTracking: settings.agentRateLimitTracking !== false,
	});
	// `agent` stays the stored record — callers derive the base command from it,
	// and swapping in the override path there would change what they persist.
	// The family rides alongside instead: a path override can pin one the stored
	// record does not carry, and every caller needs the same answer to resume,
	// trust and hook this launch exactly the way it was built.
	return {
		command: commandResolution.command,
		agent,
		config,
		extraEnv,
		agentFamily: agentWithPath.agentFamily,
		launchModel: nativeLaunchModel(launchConfig, providerOpts, routed.pinnedModel),
		...(commandResolution.openCodeLaunch ? { openCodeLaunch: commandResolution.openCodeLaunch } : {}),
		resolvedAccountId: account.resolvedAccountId,
		...(account.pick ? { accountPick: account.pick } : {}),
		...(account.staleAccountDropped ? { staleAccountDropped: true as const } : {}),
		...(account.projectLoginKept ? { projectLoginKept: true as const } : {}),
		...bedrockProfile,
	};
}

/** The model a CLI-capability gate may judge, or undefined when this launch does
 *  not talk to the agent vendor's own endpoint (a third-party backend or a
 *  routed/proxied model), where the vendor's version floor says nothing. */
function nativeLaunchModel(
	config: AgentConfiguration | undefined,
	options: CommandOptions,
	pinnedModel: boolean,
): string | undefined {
	if (options.llmProvider || pinnedModel) return undefined;
	return config?.model;
}

/** The launch-time model pipeline shared by both resolveCommand* entry points:
 *  rewrite the alias to the pinned provider id (flag-delivering backends), then
 *  apply session-env model overrides (API profiles). One seam, so neither
 *  application can be silently dropped from a call site. */
export function resolveLaunchConfig(
	config: AgentConfiguration | undefined,
	agent: CodingAgent,
	baseCmd: string,
	extraEnv: Record<string, string>,
	modelAlreadyPinned = false,
): AgentConfiguration | undefined {
	// A routed launch already names the catalog model the proxy will serve. Both
	// rewrites below match on the model STRING, so a catalog model whose name
	// happens to carry an alias word ("sonnet-cheap") would be swapped for another
	// role's model — the silent wrong-model case routing exists to prevent.
	if (modelAlreadyPinned) return config;
	return applyModelOverride(applyProviderModel(config, agent), baseCmd, extraEnv, agent.agentFamily);
}

/** The provider selected on this agent, but only if it's a backend actually
 *  registered for this agent's command (defends against a stale/mismatched id). */
function agentProvider(agent: CodingAgent, config: AgentConfiguration | undefined): LlmProvider | undefined {
	const def = getProviderDefinition(agent.llmProvider);
	if (!def) return undefined;
	const key = agentKey(config?.baseCommandOverride || agent.baseCommand, agent.agentFamily);
	return def.agentCommand === key ? agent.llmProvider : undefined;
}

/** For backends that deliver the model via the --model flag (no `modelEnv`,
 *  e.g. Codex on Bedrock), rewrite the config's model alias to the pinned
 *  provider-native id. No-op for env-delivering backends and the native default. */
export function applyProviderModel(
	config: AgentConfiguration | undefined,
	agent: CodingAgent,
): AgentConfiguration | undefined {
	const provider = agentProvider(agent, config);
	const def = getProviderDefinition(provider);
	if (!def || def.modelEnv || !config?.model) return config;
	const pinned = providerPinnedModel(provider, agent.providerConfig, config.model);
	return pinned ? { ...config, model: pinned } : config;
}

/** Provider env to inject for this agent's launch under its selected backend.
 *  Empty for the native (default) provider or an agent with no backend. */
function providerEnvForAgent(
	agent: CodingAgent,
	config: AgentConfiguration | undefined,
): Record<string, string> {
	return buildProviderEnv(agentProvider(agent, config), agent.providerConfig, config?.model);
}

/** Inject the picked AWS profile's env over the preset envVars (and so over the
 *  project env, which launches merge underneath). Returns the resolved entry name
 *  to persist, or nothing when this agent takes no AWS profile. */
export function applyBedrockProfileEnv(
	agent: CodingAgent,
	config: AgentConfiguration | undefined,
	extraEnv: Record<string, string>,
	options: CommandOptions | undefined,
): { resolvedBedrockProfile?: string | null; bedrockProfileMissing?: string } {
	const provider = agentProvider(agent, config);
	const { profile, missing } = resolveBedrockProfile(provider, agent.providerConfig, options?.bedrockProfile);
	if (!missing && bedrockProfilesFor(provider, agent.providerConfig).length === 0) return {};
	if (missing) {
		// Keep the name: persisting null would pin the task to the project env's
		// account for good, even after the profile is renamed back.
		log.warn("AWS profile no longer configured on the agent; using the project env", { agentId: agent.id, profile: missing });
		return { resolvedBedrockProfile: missing, bedrockProfileMissing: missing };
	}
	Object.assign(extraEnv, bedrockProfileEnv(profile));
	return { resolvedBedrockProfile: profile?.name ?? null };
}

/** Attach the agent's selected provider to CommandOptions, so
 *  resolveAgentCommand omits the --model alias under a third-party backend. */
function withProviderOptions(
	options: CommandOptions | undefined,
	agent: CodingAgent,
	config: AgentConfiguration | undefined,
): CommandOptions {
	const provider = agentProvider(agent, config);
	if (!provider) return options ?? {};
	return { ...options, llmProvider: provider };
}

export async function resolveCommandForProject(
	project: Project,
	taskTitle: string,
	taskDescription: string,
	worktreePath: string,
	configId?: string | null,
	options?: CommandOptions,
): Promise<ResolvedAgentCommand<CodingAgent | null>> {
	const ctx: TemplateContext = {
		taskTitle,
		taskDescription,
		projectName: project.name,
		projectPath: project.path,
		worktreePath,
	};

	const settings = await loadSettings();
	const allAgents = await getAllAgents();
	const agent = allAgents.find((a) => a.id === settings.defaultAgentId);

	if (agent) {
		const config = findConfig(agent, configId ?? settings.defaultConfigId);
		const agentWithPath = withBedrockGeo(applyBinaryPathOverride(agent, settings.agentBinaryPaths, enforcedCustomBinaryPaths(settings)), config?.bedrockGeo);
		notifyStaleCustomPath(agent, settings);
		// Env before command — see resolveCommandForAgent (API profile model override).
		const baseCmd = config?.baseCommandOverride || agentWithPath.baseCommand;
		// Order: agent-type defaults → provider env (Bedrock) → config envVars
		// (via buildTaskEnv, wins last) → managed account env (fills only keys
		// not already set, so all of the above win).
		const agentDefaults = getDefaultEnvForAgent(agent, config);
		const extraEnv = {
			...agentDefaults,
			...providerEnvForAgent(agentWithPath, config),
			...buildTaskEnv(project, taskTitle, "", worktreePath, config),
			...presetModelSlotEnv(agentProvider(agentWithPath, config), config?.model, config?.envVars),
		};
		const bedrockProfile = applyBedrockProfileEnv(agentWithPath, config, extraEnv, options);
		const account = await resolveLaunchAccount(baseCmd, agentWithPath.agentFamily, extraEnv, options, project.path, worktreePath, true, config?.model, !!agentAwsProvider(agentWithPath, config?.baseCommandOverride));
		await applyClaudeAccountEnv(baseCmd, extraEnv, account.accountId, agentWithPath.agentFamily, account.keepsProjectClaudeConfig, options?.projectEnv, account.envAccountId);
		applyProjectClaudeEnv(baseCmd, agentWithPath.agentFamily, extraEnv, account, options?.projectEnv);
		await applyCodexAccountEnv(baseCmd, extraEnv, account.accountId, agentWithPath.agentFamily, ctx.worktreePath, options?.projectEnv);
		await applyAgentDirAccountEnv(baseCmd, extraEnv, account.accountId, agentWithPath.agentFamily, options?.projectEnv);
		await applyAgyAccountEnv(baseCmd, extraEnv, account.accountId, agentWithPath.agentFamily, options?.projectEnv);
		const providerOpts = withProviderOptions(applyStatusLineOption(options, settings, bedrockProfile, extraEnv, ctx.worktreePath), agentWithPath, config);
		const routed = await applyModelRoleLaunch(baseCmd, config, extraEnv, providerOpts, agentWithPath.agentFamily);
		const launchConfig = withOmpLaunchDefaults(
			resolveLaunchConfig(routed.config, agentWithPath, baseCmd, extraEnv, routed.pinnedModel),
			baseCmd, extraEnv, ctx.worktreePath, agentWithPath.agentFamily,
		);
		fillOtherAccountsEnv(baseCmd, agentWithPath.agentFamily, extraEnv, options?.projectEnv);
		await applyArtifactsOffEnv(baseCmd, agentWithPath.agentFamily, extraEnv, options);
		const commandResolution = await resolveAgentCommandDetails(agentWithPath, launchConfig, ctx, {
		...routed.options,
		userProfile: await loadProfileSection(options?.foreignCode === true),
		rateLimitTracking: settings.agentRateLimitTracking !== false,
	});
		return {
			command: commandResolution.command,
			agent,
			config,
			extraEnv,
			agentFamily: agentWithPath.agentFamily,
			launchModel: nativeLaunchModel(launchConfig, providerOpts, routed.pinnedModel),
			...(commandResolution.openCodeLaunch ? { openCodeLaunch: commandResolution.openCodeLaunch } : {}),
			resolvedAccountId: account.resolvedAccountId,
			...(account.pick ? { accountPick: account.pick } : {}),
			...(account.staleAccountDropped ? { staleAccountDropped: true as const } : {}),
			...(account.projectLoginKept ? { projectLoginKept: true as const } : {}),
			...bedrockProfile,
		};
	}

	log.warn("Default agent not found, falling back to bash", {
		agentId: settings.defaultAgentId,
	});

	return {
		command: "bash",
		agent: null,
		config: undefined,
		extraEnv: buildTaskEnv(project, taskTitle, "", worktreePath),
		agentFamily: undefined,
		launchModel: undefined,
	};
}

export function buildTaskEnv(
	project: Project,
	taskTitle: string,
	taskId: string,
	worktreePath: string,
	config?: AgentConfiguration,
): Record<string, string> {
	const env: Record<string, string> = {
		DEV3_TASK_TITLE: taskTitle,
		DEV3_TASK_ID: taskId,
		DEV3_PROJECT_NAME: project.name,
		DEV3_PROJECT_PATH: project.path,
		DEV3_WORKTREE_PATH: worktreePath,
	};

	// Merge config-level env vars
	if (config?.envVars) {
		Object.assign(env, config.envVars);
	}

	return env;
}

// ---- Copilot Trust ----

/**
 * Ensure a worktree is listed in `trustedFolders` in Copilot's `config.json`, so
 * `copilot` skips the "Confirm folder trust" dialog. Without it the agent opens
 * on a question in a pane nobody is watching, and the task never starts.
 *
 * Resolves symlinks first — the dialog names the real path. Non-fatal: the worst
 * case is the dialog the user saw before.
 */
export async function ensureCopilotTrust(dirPath: string, projectPath?: string): Promise<void> {
	try {
		const resolved = await realpath(dirPath);
		const home = resolveCopilotHome();
		const written = updateCopilotConfig(home, (config) =>
			ensureCopilotTrustedFolder(config, resolved));
		if (written) log.info("Registered worktree in Copilot trustedFolders", { path: resolved });
	} catch (err) {
		log.warn("Failed to register Copilot worktree trust", { error: String(err) });
	}

	// Copilot keys command approvals by the repository's main working tree, not
	// by the worktree, so every task of this project is covered by one entry.
	if (!projectPath) return;
	try {
		const home = resolveCopilotHome();
		const written = updateCopilotPermissions(home, (permissions) =>
			ensureCopilotCommandApproval(permissions, projectPath));
		if (written) log.info("Pre-approved the dev3 CLI for Copilot", { projectPath });
	} catch (err) {
		log.warn("Failed to pre-approve the dev3 CLI for Copilot", { error: String(err) });
	}
}

// ---- Gemini Trust ----

const CODEX_CONFIG = join(homedir(), ".codex", "config.toml");


/**
 * Ensure a directory is marked as trusted in ~/.gemini/trustedFolders.json so
 * that `gemini` CLI skips the "Do you trust the files in this folder?" dialog.
 * Resolves symlinks (e.g. /tmp → /private/tmp on macOS).
 */
export async function ensureGeminiTrust(dirPath: string): Promise<void> {
	try {
		const resolved = await realpath(dirPath);
		const file = Bun.file(GEMINI_TRUSTED_FOLDERS);
		let data: Record<string, string> = {};
		if (await file.exists()) {
			data = await file.json();
		}

		if (data[resolved] === "TRUST_FOLDER") {
			return; // already trusted
		}

		data[resolved] = "TRUST_FOLDER";

		await Bun.write(GEMINI_TRUSTED_FOLDERS, JSON.stringify(data, null, 2));
		log.info("Registered worktree as trusted in ~/.gemini/trustedFolders.json", { path: resolved });
	} catch (err) {
		// Non-fatal — worst case the user sees the trust dialog
		log.warn("Failed to register Gemini worktree trust", { error: String(err) });
	}
}

// ---- Codex Trust ----

/**
 * Ensure a directory is marked as trusted in ~/.codex/config.toml so that
 * `codex` CLI skips the "Do you trust the contents of this directory?" dialog.
 * Resolves symlinks (e.g. /tmp → /private/tmp on macOS).
 */
export async function ensureCodexTrust(dirPath: string): Promise<void> {
	try {
		const resolved = await realpath(dirPath);
		const home = homedir();
		const worktreesPath = joinLikeHome(home, ".dev3.0", "worktrees");
		const socketsPath = joinLikeHome(home, ".dev3.0", "sockets");

		const codexVersion = await getCodexVersionCached();
		if (codexVersion === null) return;

		let content: string | null = null;
		try {
			content = readFileSync(CODEX_CONFIG, "utf-8");
		} catch {
			// File doesn't exist yet — create with defaults below.
		}

		if (content != null) backupUnparsableCodexConfig(CODEX_CONFIG, content);

		const updated = ensureCodexConfig(content, worktreesPath, socketsPath, [worktreesPath, resolved], {
			codexVersion,
			codexInstallRoots: await resolveCodexInstallRoots(),
		});
		if (updated !== content) {
			writeFileSync(CODEX_CONFIG, updated, "utf-8");
			log.info("Registered worktree as trusted in ~/.codex/config.toml", { path: resolved });
		}

		// Repairs the orphaned `[mcp_servers.*.tools]` tables Codex writes into the
		// active profile during a session — they make the NEXT launch fail with
		// "invalid transport" (issue #1640).
		if (getCodexSyntaxForVersion(codexVersion).profileV2) ensureCodexProfileFiles(home);
	} catch (err) {
		// Non-fatal — worst case the user sees the trust dialog
		log.warn("Failed to register Codex worktree trust", { error: String(err) });
	}
}

// ---- Claude Trust ----

const TRUST_ENTRY = {
	allowedTools: [],
	hasTrustDialogAccepted: true,
	projectOnboardingSeenCount: 1,
	hasCompletedProjectOnboarding: true,
	hasClaudeMdExternalIncludesApproved: false,
	mcpServers: {},
	enabledMcpjsonServers: [],
	disabledMcpjsonServers: [],
	mcpContextUris: [],
	ignorePatterns: [],
};

/**
 * Ensure a directory is marked as trusted in the `.claude.json` the launched
 * agent reads - `$CLAUDE_CONFIG_DIR/.claude.json` when `launchEnv` (or the
 * server's env) pins one, ~/.claude.json otherwise - so `claude` skips the
 * "Do you trust this folder?" dialog. Resolves symlinks (e.g. /tmp → /private/tmp on macOS).
 *
 * If `projectPath` is provided and the worktree contains a `.mcp.json`,
 * also pre-approves the project's MCP servers by writing
 * `enableAllProjectMcpServers: true` (mirroring the user's "yes_all" choice)
 * into `<worktreePath>/.claude/settings.local.json`. Any explicit
 * approvals/rejections from `<projectPath>/.claude/settings.local.json` or
 * `<projectPath>/.claude/settings.json` are preserved.
 */
export async function ensureClaudeTrust(
	dirPath: string,
	projectPath?: string,
	accountId?: string | null,
	launchEnv?: Record<string, string>,
): Promise<void> {
	try {
		// Resolve symlinks so the path matches what claude sees
		const resolved = await realpath(dirPath);
		const location = launchClaudeConfigLocation(launchEnv, process.env, homedir(), dirPath);

		await writeClaudeTrustEntry(location.claudeJson, resolved);
		if (location.pinned && !listClaudeAccountDirs().includes(location.dir)) {
			rememberPinnedClaudeConfigDir(location.dir);
		}

		// A managed account (agent account switcher) reads trust from ITS OWN
		// .claude.json inside the CLAUDE_CONFIG_DIR we inject — register there too,
		// or every launch under a switched account re-asks the trust dialog. Use the
		// per-launch account (falls back to the registry default when undefined).
		try {
			const accountDir = await getActiveClaudeConfigDir(accountId);
			if (accountDir) {
				await writeClaudeTrustEntry(join(accountDir, ".claude.json"), resolved);
			}
		} catch (err) {
			log.warn("Failed to register trust in active account dir", { error: String(err) });
		}
	} catch (err) {
		// Non-fatal — worst case the user sees the trust dialog
		log.warn("Failed to register worktree trust", { error: String(err) });
	}

	try {
		// A task running in the project folder itself (git workflow off) must leave
		// the user's own MCP decisions alone; only a task copy is pre-approved.
		if (!projectPath || resolvePath(dirPath) !== resolvePath(projectPath)) {
			ensureClaudeMcpApproved(dirPath, projectPath);
		}
	} catch (err) {
		log.warn("Failed to pre-approve Claude MCP servers", { error: String(err) });
	}
}

/**
 * Give a launch's pinned Claude config dir (`CLAUDE_CONFIG_DIR` from project or
 * agent-config env) the dev3 skills and settings that startup installs into
 * ~/.claude. The default dir and managed account dirs are already covered at
 * startup, so they are skipped; a slot the user's own tool linked to its folder is not. `cwd` is the agent's working dir, which a relative
 * pin resolves against. Off macOS, Claude keeps its login in `.credentials.json` inside the dir, so a
 * pin from `launchEnv` that git would still not ignore after provisioning is cleared from `launchEnv`
 * (set to ENV_UNSET), the agent falls back to ~/.claude and, given the launching task, the user gets a one-shot toast. Never throws.
 */
export async function ensureClaudeConfigDir(
	launchEnv: Record<string, string> | undefined,
	cwd: string,
	platform: string = process.platform,
	toastTarget?: ClaudeFolderFallbackTarget,
): Promise<void> {
	let location: ReturnType<typeof launchClaudeConfigLocation>;
	try {
		location = launchClaudeConfigLocation(launchEnv, process.env, homedir(), cwd);
		// A linked slot (the user's own folder) gets no startup install, so only real managed dirs are skipped here.
		const managed = listClaudeAccountDirs().includes(location.dir) && !isLinkedClaudeSlot(location.dir);
		if (!location.pinned || managed) return;
	} catch (err) {
		log.warn("Failed to resolve pinned Claude config dir (non-fatal)", { error: String(err) });
		return;
	}
	try {
		// A committed settings.json stays untouched: the dev3 entries go to the task's own local settings.
		const settingsPath = join(location.dir, "settings.json");
		const localSettings = (await isGitTracked(settingsPath)) ? await taskLocalClaudeSettings(cwd) : undefined;
		// Read after the awaits: a parallel launch may have created the file meanwhile.
		const hadSettings = existsSync(settingsPath);
		installClaudeConfigDir(location.dir, homedir(), localSettings);
		await excludeClaudeRuntimeState(location.dir, CLAUDE_SKILL_NAMES);
		// A settings.json the user already had stays visible to git; only the one dev3 just created is hidden.
		if (!hadSettings) await excludeDev3CreatedClaudeSettings(location.dir);
	} catch (err) {
		log.warn("Failed to provision pinned Claude config dir (non-fatal)", { error: String(err) });
	}
	// The allow check assumed the exclude rule above; confirm against the repo as it is now.
	const fromLaunch = !!launchEnv?.CLAUDE_CONFIG_DIR?.trim() && launchEnv.CLAUDE_CONFIG_DIR !== ENV_UNSET;
	if (platform === "darwin" || !launchEnv || !fromLaunch) return;
	const state = await claudeLoginGitState(location.dir, { assumeLaunchRule: false });
	if (state === "out-of-git") return;
	launchEnv.CLAUDE_CONFIG_DIR = ENV_UNSET;
	if (toastTarget) noticeClaudeFolderFallback(location.dir, state, toastTarget);
	else log.warn("Pinned Claude folder dropped at launch, the agent falls back to ~/.claude", { dir: location.dir, reason: state });
}

/** The task folder's untracked `.claude/settings.local.json`, or null where dev3 must not write. */
async function taskLocalClaudeSettings(cwd: string): Promise<string | null> {
	if (!isDev3OwnedFolder(cwd)) return null;
	const path = join(cwd, ".claude", "settings.local.json");
	if (await isGitTracked(path)) return null;
	try {
		if (lstatSync(path).isSymbolicLink()) return null;
	} catch {
		// missing: ensureClaudeSettings creates it
	}
	return path;
}

/**
 * Mark `resolvedPath` as trusted inside one `.claude.json` file (idempotent),
 * under Claude Code's own lock so a concurrent Claude save keeps the entry (#2034).
 */
async function writeClaudeTrustEntry(claudeJsonPath: string, resolvedPath: string): Promise<void> {
	const result = await updateClaudeJson(claudeJsonPath, (data) => {
		const projects = isPlainRecord(data.projects) ? data.projects : {};
		data.projects = projects;
		const existing = isPlainRecord(projects[resolvedPath]) ? projects[resolvedPath] : undefined;
		if (existing?.hasTrustDialogAccepted) return false;
		projects[resolvedPath] = { ...TRUST_ENTRY, ...(existing ?? {}), hasTrustDialogAccepted: true };
		return true;
	});
	if (result === "written") log.info("Registered worktree as trusted", { file: claudeJsonPath, path: resolvedPath });
	else if (result !== "unchanged") log.warn("Could not register worktree trust", { file: claudeJsonPath, path: resolvedPath, result });
}

function isPlainRecord(value: unknown): value is Record<string, any> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Pre-approve project-scoped MCP servers (from `.mcp.json`) so that Claude
 * Code does not prompt the user every time a new worktree spawns.
 *
 * Claude Code reads approvals from `<cwd>/.claude/settings.local.json`
 * (the `localSettings` source). Worktrees are fresh checkouts; the gitignored
 * `settings.local.json` is never carried over, so without seeding it the user
 * faces the "N new MCP servers found in .mcp.json" prompt on every launch.
 *
 * Strategy:
 *   1. If the worktree has no `.mcp.json` → nothing to do.
 *   2. Compute the desired payload by merging (in order, later wins):
 *        - default: `{ enableAllProjectMcpServers: true }`
 *        - any MCP-related fields from `<projectPath>/.claude/settings.json`
 *        - any MCP-related fields from `<projectPath>/.claude/settings.local.json`
 *      This preserves explicit approvals/rejections the user already made
 *      in the project root, while defaulting to "trust everything" — which
 *      matches the trust level dev3 already grants the worktree via the
 *      trust dialog bypass.
 *   3. Merge into the worktree's existing `.claude/settings.local.json`
 *      (if any) and write back.
 *
 * Exported for unit testing.
 */
export function ensureClaudeMcpApproved(worktreePath: string, projectPath?: string): void {
	const mcpJsonPath = join(worktreePath, ".mcp.json");
	if (!existsSync(mcpJsonPath)) return;

	const localSettingsPath = join(worktreePath, ".claude", "settings.local.json");
	const symlink = symlinkOnWritePath(worktreePath, localSettingsPath);
	if (symlink) {
		log.warn("MCP servers not pre-approved: settings path is a symlink", { worktreePath, symlink });
		return;
	}
	const projectSources: Array<string | undefined> = projectPath
		? [join(projectPath, ".claude", "settings.json"), join(projectPath, ".claude", "settings.local.json")]
		: [];

	const existing: Record<string, unknown> = safeReadJson(localSettingsPath) ?? {};

	const merged = mergeMcpApproval(existing, projectSources.map(safeReadJson));
	if (jsonEqual(existing, merged)) return;

	mkdirSync(dirname(localSettingsPath), { recursive: true });
	writeFileSync(localSettingsPath, `${JSON.stringify(merged, null, 2)}\n`, "utf-8");
	log.info("Pre-approved Claude MCP servers in worktree settings.local.json", {
		path: localSettingsPath,
		enableAllProjectMcpServers: merged.enableAllProjectMcpServers,
		enabled: merged.enabledMcpjsonServers,
		disabled: merged.disabledMcpjsonServers,
	});
}

/** Pure merge: existing worktree settings + project-source settings → result.
 *  Exported for unit testing. */
export function mergeMcpApproval(
	existing: Record<string, unknown>,
	projectSources: Array<Record<string, unknown> | null>,
): Record<string, unknown> {
	const result: Record<string, unknown> = { ...existing };

	const collected: {
		enableAll?: boolean;
		enabled: Set<string>;
		disabled: Set<string>;
	} = {
		enableAll: undefined,
		enabled: new Set(asStringArray(existing.enabledMcpjsonServers)),
		disabled: new Set(asStringArray(existing.disabledMcpjsonServers)),
	};
	if (typeof existing.enableAllProjectMcpServers === "boolean") {
		collected.enableAll = existing.enableAllProjectMcpServers;
	}

	for (const src of projectSources) {
		if (!src) continue;
		if (typeof src.enableAllProjectMcpServers === "boolean") {
			collected.enableAll = src.enableAllProjectMcpServers;
		}
		for (const name of asStringArray(src.enabledMcpjsonServers)) collected.enabled.add(name);
		for (const name of asStringArray(src.disabledMcpjsonServers)) collected.disabled.add(name);
	}

	// Fallback default: approve everything. Matches the implicit trust granted
	// to a dev3 worktree (we already bypass the trust dialog). An explicit
	// `false` in any project source above wins over this default.
	if (collected.enableAll === undefined) collected.enableAll = true;

	result.enableAllProjectMcpServers = collected.enableAll;
	if (collected.enabled.size > 0) result.enabledMcpjsonServers = [...collected.enabled];
	if (collected.disabled.size > 0) result.disabledMcpjsonServers = [...collected.disabled];
	return result;
}

function asStringArray(v: unknown): string[] {
	return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function safeReadJson(path: string | undefined): Record<string, unknown> | null {
	if (!path) return null;
	if (!existsSync(path)) return null;
	try {
		const parsed = JSON.parse(readFileSync(path, "utf-8"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

function jsonEqual(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}
