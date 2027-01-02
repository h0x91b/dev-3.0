import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { parseProviderChoices } from "../shared/provider-subscriptions";
import { readFile } from "node:fs/promises";
import { AUTO_ACCOUNT_ID, isAutoAccountId } from "../shared/agent-accounts";
import { DEV3_AGENT_ID, parseDev3ConfigId } from "../shared/dev3-agent";
import { randomUUID } from "node:crypto";
import { normalizeAutoHibernateMinutes, normalizeAutoHibernateConfirmMinutes } from "../shared/auto-hibernate";
import type { GlobalSettings, ShortcutOverride } from "../shared/types";
import { DEFAULT_AGENTS, DEFAULT_CLAUDE_CONFIG_ID, DEFAULT_RESOURCE_LEVELS, DEPRECATED_DEFAULT_CONFIG_REMAP } from "../shared/types";
import { hasEnvLineBreak, sanitizeEnvMap } from "../shared/env-text";
import { NO_AWS_PROFILE_ACCOUNT, recordFavoriteUsage, sanitizeFavorites, type FavoriteEffort } from "../shared/favorites";
import { agentAwsProvider, resolveBedrockProfile } from "../shared/llm-provider";
import { coerceUpdateChannel, DEFAULT_UPDATE_CHANNEL } from "../shared/update-channel";
import { canaryPublishesFor, hostOsName } from "../shared/canary-publish";
import {
	DEFAULT_LOG_RETENTION_DAYS,
	LOG_RETENTION_CHANGED_MESSAGE,
	isRetentionDayCount,
	sanitizeLogRetention,
	storedLogRetention,
	type LogRetentionValue,
} from "../shared/log-retention";

/**
 * Does the canary feed carry a build for THIS machine? Asked here rather than passed in,
 * because only the host knows its own platform — the renderer would answer for the browser.
 */
export function hostPublishesCanary(): boolean {
	return canaryPublishesFor(hostOsName(process.platform), process.arch);
}
import { normalizeSimplifiedInterface } from "../shared/simplified-interface";
import { resolveNeedsYouSoundToggles } from "../shared/task-sound-statuses";
import { withFileLock } from "./file-lock";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import { clampBeigeTone } from "../shared/beige-palette";
import { harnessResponseStyleSetting } from "../shared/harness-response-style";
import { coordinatorQuestions, topicsOn } from "../shared/coordinator-questions";
import { isOwnHarnessOptOut, ownHarnessOptOutFile, recordOwnHarnessChoice } from "../shared/own-harness-opt-out";
import { isLocalNetworkOptOut, localNetworkOptOutFile, recordLocalNetworkChoice } from "./local-network-opt-out";
import { forgetSettingsInMemory } from "./settings-memory";

const log = createLogger("settings");

const SETTINGS_FILE = `${DEV3_HOME}/settings.json`;
/** App-wide Auto exclusions live beside settings.json, not only in it: every released build
 *  rewrites settings.json from a key whitelist that predates them, so one boot of an older
 *  build would silently re-admit an excluded login. See the `auto-account-exclusions-sidecar` record. */
const AUTO_EXCLUSIONS_FILE = `${DEV3_HOME}/auto-account-exclusions.json`;
const AUTO_EXCLUSIONS_VERSION = 1;
/** The dev3 launch accounts, for the same reason: an older build saves settings.json without them. */
const LAUNCH_ACCOUNTS_FILE = `${DEV3_HOME}/dev3-launch-accounts.json`;
const LAUNCH_ACCOUNTS_VERSION = 1;

// `GlobalSettings` has a single source of truth in `src/shared/types.ts` (it is
// the RPC schema type shared with the renderer). Re-export it here so this
// module's consumers can keep importing it from "./settings", but never define
// a second copy — a drifted local interface is what silently dropped
// `tipsDisabled` on load and then erased it from disk on the next save.
export type { GlobalSettings };

/**
 * Keep only well-shaped shortcut rebinds. The renderer owns the combo grammar
 * (`src/mainview/keymap-bindings.ts`) and drops entries it cannot parse, so this
 * side only guards the container: a garbled settings.json must not take the
 * whole keymap with it. An empty array is kept — it means "deliberately unbound".
 */
/**
 * Keyboard overrides, slot by slot. A slot is kept only when it is a string (a
 * serialized combo) or `null` (deliberately unbound) — anything else is dropped
 * rather than allowed to corrupt the keymap. Written by the renderer, so treat it
 * as untrusted shape.
 */
function sanitizeShortcutOverrides(raw: unknown): GlobalSettings["keyboardShortcuts"] {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, ShortcutOverride> = {};
	for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!value || typeof value !== "object" || Array.isArray(value)) continue;
		const slots = value as Record<string, unknown>;
		const kept: ShortcutOverride = {};
		for (const slot of ["primary", "alias"] as const) {
			if (!(slot in slots)) continue;
			const entry = slots[slot];
			if (typeof entry === "string") kept[slot] = entry;
			else if (entry === null) kept[slot] = null;
		}
		if (Object.keys(kept).length > 0) out[id] = kept;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

/** Dedupe, drop non-strings and blanks; empty result collapses to undefined like every other unset field. */
function sanitizeHiddenControls(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const ids = [...new Set(raw.filter((v): v is string => typeof v === "string" && v.length > 0))];
	return ids.length > 0 ? ids : undefined;
}

/** Shape-checked; ids stay opaque (an extension's item may not be loaded yet). Empty ⇒ undefined. */
function sanitizeTaskHeaderLayout(raw: unknown): GlobalSettings["taskHeaderLayout"] {
	if (!raw || typeof raw !== "object") return undefined;
	const value = raw as Record<string, unknown>;
	const order: Record<string, string[]> = {};
	if (value.order && typeof value.order === "object") {
		for (const [region, ids] of Object.entries(value.order as Record<string, unknown>)) {
			const clean = sanitizeHiddenControls(ids);
			if (clean) order[region] = clean;
		}
	}
	const layout = {
		order: Object.keys(order).length > 0 ? order : undefined,
		overflow: sanitizeHiddenControls(value.overflow),
		pinned: sanitizeHiddenControls(value.pinned),
	};
	return layout.order || layout.overflow || layout.pinned ? layout : undefined;
}

/**
 * `provider: "custom"` survives even with a blank command: the user's choice
 * to leave Cloudflare must fail closed (no tunnel starts, the UI says the
 * command is empty), never silently collapse back to the built-in provider —
 * see the `misconfigured` kind in tunnel-provider.ts.
 */
function sanitizeRemoteTunnel(raw: unknown): GlobalSettings["remoteTunnel"] {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	if (r.provider !== "custom") return undefined;
	const command = typeof r.command === "string" ? r.command : "";
	const urlPattern = typeof r.urlPattern === "string" && r.urlPattern.trim() ? r.urlPattern : undefined;
	return { provider: "custom", command, urlPattern };
}

const DEFAULT_SETTINGS: GlobalSettings = {
	defaultAgentId: "builtin-claude",
	defaultConfigId: DEFAULT_CLAUDE_CONFIG_ID,
	taskSortOrder: "oldest-first",
	updateChannel: DEFAULT_UPDATE_CHANNEL,
};

const ALL_BUILTIN_CONFIG_IDS = new Set(DEFAULT_AGENTS.flatMap((a) => a.configurations.map((c) => c.id)));
// Derived (not hardcoded) so this stays correct if a builtin agent's id prefix ever changes.
const BUILTIN_ID_PREFIXES = Array.from(
	new Set(DEFAULT_AGENTS.flatMap((a) => a.configurations.map((c) => `${c.id.split("-")[0]}-`))),
);

/** Remaps a stored `defaultConfigId` that no longer exists (preset removed/renamed
 *  in DEFAULT_AGENTS) to its closest surviving equivalent. If it's still not a
 *  known builtin id after that (e.g. we removed a preset and forgot to add a
 *  remap entry above), falls back to our current default rather than leaving
 *  "Launch Task" with a dangling reference and no selection. Ids that don't
 *  look like one of our builtin prefixes are assumed to be genuine
 *  user-created custom configs and are left untouched. */
function resolveDefaultConfigId(stored: unknown): string {
	if (typeof stored !== "string" || !stored) return DEFAULT_SETTINGS.defaultConfigId;
	const remapped = DEPRECATED_DEFAULT_CONFIG_REMAP[stored] ?? stored;
	if (ALL_BUILTIN_CONFIG_IDS.has(remapped)) return remapped;
	const looksBuiltin = BUILTIN_ID_PREFIXES.some((prefix) => remapped.startsWith(prefix));
	return looksBuiltin ? DEFAULT_SETTINGS.defaultConfigId : remapped;
}

function normalizeAutoAccountDefault(raw: unknown): GlobalSettings["autoAccountDefault"] {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const out: NonNullable<GlobalSettings["autoAccountDefault"]> = {
		...(r.claude === true ? { claude: true as const } : {}),
		...(r.codex === true ? { codex: true as const } : {}),
		...(r.agy === true ? { agy: true as const } : {}),
	};
	return Object.keys(out).length ? out : undefined;
}

function normalizeAutoAccountExclusions(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const keys = [...new Set(raw.filter((v): v is string => typeof v === "string" && v.length > 0))];
	return keys.length ? keys : undefined;
}

/** Keep only positive finite numbers under known keys; nothing left ⇒ undefined (all defaults). */
function sanitizeResourceLevels(raw: unknown): GlobalSettings["resourceLevels"] {
	if (!raw || typeof raw !== "object") return undefined;
	const out: Record<string, number> = {};
	for (const key of Object.keys(DEFAULT_RESOURCE_LEVELS)) {
		const value = (raw as Record<string, unknown>)[key];
		if (typeof value === "number" && Number.isFinite(value) && value > 0) out[key] = value;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Shape the raw file into `GlobalSettings`.
 *
 * One function for both loaders on purpose: they used to be hand-kept twins, and
 * the sync one silently lacked `analyticsDistinctId` — so the value existed on
 * disk, the async reader saw it, and every synchronous reader got `undefined`.
 */
/** Malformed or multi-line entries are dropped: a launch script exports one line per key. */
function normalizeAgentEnvDefaults(val: unknown): Record<string, string> | undefined {
	const env = Object.fromEntries(Object.entries(sanitizeEnvMap(val)).filter(([, value]) => !hasEnvLineBreak(value)));
	return Object.keys(env).length > 0 ? env : undefined;
}

/**
 * dev3 never stays in `defaultAgentId`, which terminal paths and older builds read: a value an S2 build wrote there
 * moves to the launch default, and the terminal default goes back to the builtin one.
 */
function normalizeDefaultAgents(d: Record<string, unknown>): Pick<GlobalSettings, "defaultAgentId" | "defaultConfigId" | "defaultLaunchAgentId" | "defaultLaunchConfigId" | "defaultLaunchAccountId" | "dev3ProviderAccounts" | "dev3DefaultModel"> {
	const str = (value: unknown) => (typeof value === "string" ? value : undefined);
	// Every dev3 launch follows them, so they stand while another agent is the default.
	const chosen = parseProviderChoices(d.dev3ProviderAccounts);
	const model = (d.dev3DefaultModel ?? {}) as Record<string, unknown>;
	const provider = str(model.provider);
	const id = str(model.id);
	const account = {
		...(isAutoAccountId(str(d.defaultLaunchAccountId)) ? { defaultLaunchAccountId: AUTO_ACCOUNT_ID } : {}),
		...(Object.keys(chosen).length ? { dev3ProviderAccounts: chosen } : {}),
		...(provider && !provider.includes("/") && id ? { dev3DefaultModel: { provider, id } } : {}),
	};
	if (d.defaultAgentId === DEV3_AGENT_ID) {
		const configId = str(d.defaultConfigId);
		return {
			defaultAgentId: DEFAULT_SETTINGS.defaultAgentId,
			defaultConfigId: resolveDefaultConfigId(undefined),
			defaultLaunchAgentId: DEV3_AGENT_ID,
			...(configId && parseDev3ConfigId(configId) ? { defaultLaunchConfigId: configId } : {}),
			...account,
		};
	}
	const launchConfigId = str(d.defaultLaunchConfigId);
	return {
		defaultAgentId: str(d.defaultAgentId) ?? DEFAULT_SETTINGS.defaultAgentId,
		defaultConfigId: resolveDefaultConfigId(d.defaultConfigId as string | undefined),
		...(d.defaultLaunchAgentId === DEV3_AGENT_ID ? { defaultLaunchAgentId: DEV3_AGENT_ID } : {}),
		...(d.defaultLaunchAgentId === DEV3_AGENT_ID && launchConfigId && parseDev3ConfigId(launchConfigId) ? { defaultLaunchConfigId: launchConfigId } : {}),
		...account,
	};
}

function normalizeSettings(data: Record<string, unknown>): GlobalSettings {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const d = data as any;
	return {
		...normalizeDefaultAgents(d),
		taskSortOrder: d.taskSortOrder === "newest-first" ? "newest-first" : "oldest-first",
		updateChannel: coerceUpdateChannel(d.updateChannel, hostPublishesCanary()),
		theme: d.theme === "light" || d.theme === "beige" || d.theme === "system" || d.theme === "dark" ? d.theme : undefined,
		resolvedTheme: d.resolvedTheme === "light" || d.resolvedTheme === "dark" ? d.resolvedTheme : undefined,
		beigeDepth: typeof d.beigeDepth === "number" ? clampBeigeTone({ depth: d.beigeDepth }).depth : undefined,
		beigeWarmth: typeof d.beigeWarmth === "number" ? clampBeigeTone({ warmth: d.beigeWarmth }).warmth : undefined,
		// Machine identity for analytics — opaque string, never regenerated on load.
		analyticsDistinctId: typeof d.analyticsDistinctId === "string" && d.analyticsDistinctId
			? d.analyticsDistinctId
			: undefined,
		// Trimmed on the way in: a code that differs from what the owner typed only
		// by trailing whitespace is a sign-in that fails for no visible reason.
		staticAccessCode: typeof d.staticAccessCode === "string" && d.staticAccessCode.trim()
			? d.staticAccessCode.trim()
			: undefined,
		cloneBaseDirectory: d.cloneBaseDirectory ?? undefined,
		autoConfigureNewProjects: d.autoConfigureNewProjects === true ? true : undefined,
		newProjectsStoreInProject: d.newProjectsStoreInProject === true ? true : undefined,
		customBinaryPaths: d.customBinaryPaths ?? undefined,
		agentBinaryPaths: d.agentBinaryPaths ?? undefined,
		agentCustomBinaryPaths: d.agentCustomBinaryPaths ?? undefined,
		strictAgentCustomBinaryPaths: d.strictAgentCustomBinaryPaths ?? undefined,
		playSoundOnTaskComplete: d.playSoundOnTaskComplete ?? true,
		...resolveNeedsYouSoundToggles(d),
		externalApps: Array.isArray(d.externalApps) ? d.externalApps : undefined,
		tipsDisabled: d.tipsDisabled === true ? true : undefined,
		// Default-off opt-out — only an explicit true silences telemetry.
		telemetryDisabled: d.telemetryDisabled === true ? true : undefined,
		helpModeDiscovered: d.helpModeDiscovered === true ? true : undefined,
		completedTours: Array.isArray(d.completedTours) ? d.completedTours.filter((id: unknown): id is string => typeof id === "string") : undefined,
		taskOpenMode: d.taskOpenMode === "fullscreen" ? "fullscreen" : undefined,
		returnToBoardOnActiveTaskClick: d.returnToBoardOnActiveTaskClick === false ? false : undefined,
		// Default-off opt-in — only an explicit true is stored.
		digitsFollowSpaces: d.digitsFollowSpaces === true ? true : undefined,
		terminalPathOpenMode:
			d.terminalPathOpenMode === "preview" ||
			d.terminalPathOpenMode === "system" ||
			d.terminalPathOpenMode === "reveal"
				? d.terminalPathOpenMode
				: undefined,
		defaultDiffViewMode:
			d.defaultDiffViewMode === "unified"
				? "unified"
				: d.defaultDiffViewMode === "split"
					? "split"
					: d.defaultDiffViewMode === "auto"
						? "auto"
						: undefined,
		// Default-off opt-in: no key means the artifact opens in the docked panel.
		// Both booleans are kept — an explicit false is the user choosing the panel,
		// not the absence of a choice.
		openArtifactsInPopup: typeof d.openArtifactsInPopup === "boolean" ? d.openArtifactsInPopup : undefined,
		dockDev3AgentArtifacts: typeof d.dockDev3AgentArtifacts === "boolean" ? d.dockDev3AgentArtifacts : undefined,
		// Default = the dev3 template, so only the other modes are stored.
		artifactTemplate: d.artifactTemplate === "off" || d.artifactTemplate === "custom" || d.artifactTemplate === "disabled" ? d.artifactTemplate : undefined,
		artifactTemplatePath: typeof d.artifactTemplatePath === "string" && d.artifactTemplatePath.trim() ? d.artifactTemplatePath.trim() : undefined,
		// Default-on toggle — only an explicit false is a stored opt-out.
		remoteSilentUpdate: d.remoteSilentUpdate === false ? false : undefined,
		remoteConfirmTabClose: d.remoteConfirmTabClose === false ? false : undefined,
		remoteAutoFullscreen: d.remoteAutoFullscreen === false ? false : undefined,
		preventSleepWhileRunning: d.preventSleepWhileRunning ?? undefined,
		importShellEnv: d.importShellEnv === false ? false : undefined,
		agentEnvDefaults: normalizeAgentEnvDefaults(d.agentEnvDefaults),
		// Undefined is the meaningful default here ("auto-detect"), so only one of
		// the three known flavors is ever stored.
		windowsGit: d.windowsGit === "system" || d.windowsGit === "builtin" || d.windowsGit === "auto" ? d.windowsGit : undefined,
		terminalShell:
			d.terminalShell === "zsh" || d.terminalShell === "bash" || d.terminalShell === "sh"
				? d.terminalShell
				: undefined,
		// Default-on toggle — only an explicit false is a stored opt-out.
		dimInactivePanes: d.dimInactivePanes === false ? false : undefined,
		codexFullScreen: d.codexFullScreen === false ? false : undefined,
		// Default-off toggles — only an explicit true is stored.
		terminalFullWidth: d.terminalFullWidth === true ? true : undefined,
		paneTitles: d.paneTitles === true ? true : undefined,
		confirmClosePane: d.confirmClosePane === true ? true : undefined,
		shellPrompt: typeof d.shellPrompt === "string" && d.shellPrompt ? d.shellPrompt : undefined,
		shellPromptCustom: typeof d.shellPromptCustom === "string" && d.shellPromptCustom ? d.shellPromptCustom : undefined,
		focusMode: d.focusMode === true ? true : undefined,
		// Default-on toggles — only an explicit false is a stored opt-out.
		agentMessageToasts: d.agentMessageToasts === false ? false : undefined,
		agentRateLimitTracking: d.agentRateLimitTracking === false ? false : undefined,
		statusLineShowAccount: d.statusLineShowAccount === true ? true : undefined,
		statusLineHideUsage: d.statusLineHideUsage === true ? true : undefined,
		autoAccountDefault: normalizeAutoAccountDefault(d.autoAccountDefault),
		autoAccountExclusions: normalizeAutoAccountExclusions(d.autoAccountExclusions),
		// Boolean preference — both true (watch) and false (don't watch) are
		// meaningful stored choices, so preserve either; only undefined drops.
		watchByDefault: typeof d.watchByDefault === "boolean" ? d.watchByDefault : undefined,
		// Default-on toggle — only an explicit false is a stored opt-out.
		suggestCompletingTasksAfterMerge: d.suggestCompletingTasksAfterMerge === false ? false : undefined,
		// Only the non-default choice is stored.
		completionOfferStyle: d.completionOfferStyle === "inline" ? "inline" : undefined,
		// 0 is a meaningful stored value ("never auto-approve"), so only a missing
		// or nonsensical entry falls back to the built-in default.
		agentLaunchAutoApproveMinutes:
			typeof d.agentLaunchAutoApproveMinutes === "number" &&
			Number.isFinite(d.agentLaunchAutoApproveMinutes) &&
			d.agentLaunchAutoApproveMinutes >= 0
				? d.agentLaunchAutoApproveMinutes
				: undefined,
		// The same: 0 is "no limit".
		agentLaunchLimitMinutes:
			typeof d.agentLaunchLimitMinutes === "number" &&
			Number.isFinite(d.agentLaunchLimitMinutes) &&
			d.agentLaunchLimitMinutes >= 0
				? d.agentLaunchLimitMinutes
				: undefined,
		// Default-on toggle — only an explicit false is a stored opt-out.
		startJobsAtOnce: d.startJobsAtOnce === true ? true : undefined,
		// Default-on toggle — only an explicit false is a stored opt-out.
		confirmExtraAgentClose: d.confirmExtraAgentClose === false ? false : undefined,
		resourceLevels: sanitizeResourceLevels(d.resourceLevels),
		// Default-on toggle — only an explicit false is a stored opt-out.
		prOriginTaskLink: d.prOriginTaskLink === false ? false : undefined,
		autoHibernateMinutes: normalizeAutoHibernateMinutes(d.autoHibernateMinutes),
		autoHibernateConfirmMinutes: normalizeAutoHibernateConfirmMinutes(d.autoHibernateConfirmMinutes),
		agentsLayoutRevision: typeof d.agentsLayoutRevision === "number" ? d.agentsLayoutRevision : undefined,
		// Default-off experimental toggle — only an explicit true is a stored opt-in.
		pxpipeProxyEnabled: d.pxpipeProxyEnabled === true ? true : undefined,
		// Legacy keys of the removed low-battery feature — passed through so an older
		// co-installed build keeps its own state; `retireLowBattery` reads the first.
		lowBatteryEnabled: typeof d.lowBatteryEnabled === "boolean" ? d.lowBatteryEnabled : undefined,
		lowBatteryDisabled: d.lowBatteryDisabled === true ? true : undefined,
		lowBatteryAnnounced: d.lowBatteryAnnounced === true ? true : undefined,
		// Bring-your-own-tunnel config; kept only when it names a runnable custom command.
		remoteTunnel: sanitizeRemoteTunnel(d.remoteTunnel),
		// Pinned remote-access port; anything outside the TCP range means "auto".
		remotePort:
			typeof d.remotePort === "number" && Number.isInteger(d.remotePort) && d.remotePort >= 1 && d.remotePort <= 65535
				? d.remotePort
				: undefined,
		localNetworkAccess: typeof d.localNetworkAccess === "boolean" ? d.localNetworkAccess : undefined,
		// Default-on beta toggle — an explicit false is the opt-out and must survive.
		experimentalTerminalBidi:
			typeof d.experimentalTerminalBidi === "boolean" ? d.experimentalTerminalBidi : undefined,
		// Preserve unknown personal ids and keep the effective union readable
		// by older installed versions that only understand hiddenControls.
		...normalizeSimplifiedInterface({
			hiddenControls: sanitizeHiddenControls(d.hiddenControls),
			personalHiddenControls: Array.isArray(d.personalHiddenControls) ? sanitizeHiddenControls(d.personalHiddenControls) ?? [] : undefined,
			simplifiedMode: typeof d.simplifiedMode === "boolean" ? d.simplifiedMode : undefined,
		}),
		defaultAgentStock: d.defaultAgentStock === true ? true : undefined,
		firstStartSkipped: d.firstStartSkipped === true ? true : undefined,
		simplifiedModeSource: d.simplifiedModeSource === "fresh" ? "fresh" : "existing",
		taskHeaderLayout: sanitizeTaskHeaderLayout(d.taskHeaderLayout),
		// Default-on beta toggle — both booleans are stored, because an explicit
		// false is the user opting out and must not collapse into "never chose".
		experimentalAgentTraffic:
			typeof d.experimentalAgentTraffic === "boolean" ? d.experimentalAgentTraffic : undefined,
		// Default-on: only an explicit false is the user opting out of the daily cleanup.
		autoCleanupTaskHistory: d.autoCleanupTaskHistory === false ? false : undefined,
		// 30 days is the default and stays absent; anything but a day count or "forever" falls back to it.
		logRetentionDays: sanitizeLogRetention(d.logRetentionDays),
		// Default-off local diagnostics — only an explicit true is a stored opt-in.
		freezeDiagnosticsEnabled: d.freezeDiagnosticsEnabled === true ? true : undefined,
		// Default-off local comparison; a hand edit of settings.json is the only way on for now.
		claudeLifecycleShadow: d.claudeLifecycleShadow === true ? true : undefined,
		// Only the user's choice; absent stays absent, which `ownHarnessOn` reads as on.
		experimentalOwnHarness: typeof d.experimentalOwnHarness === "boolean" ? d.experimentalOwnHarness : undefined,
		codexChatWithPermissionHooks: d.codexChatWithPermissionHooks === true ? true : undefined,
		// Balanced is the default and stays absent; an unknown level falls back to it.
		harnessResponseStyle: harnessResponseStyleSetting(d.harnessResponseStyle),
		// Default-on: only an explicit false stops copying a finished chat selection.
		harnessAutoCopySelection: d.harnessAutoCopySelection === false ? false : undefined,
		// "chat" is the default and stays absent, as does an unknown value.
		coordinatorQuestions: topicsOn(d.coordinatorQuestions) ? coordinatorQuestions(d.coordinatorQuestions) : undefined,
		// Only a recorded pick survives; anything else falls back to the default view.
		agentTrafficExperiment: d.agentTrafficExperiment === "1" || d.agentTrafficExperiment === "2"
			? d.agentTrafficExperiment
			: undefined,
		// Cross-provider favorite pointers; shape-validated, capped, empty ⇒ undefined.
		favorites: sanitizeFavorites(d.favorites),
		// User shortcut rebinds; sparse by design — absent means "all defaults".
		keyboardShortcuts: sanitizeShortcutOverrides(d.keyboardShortcuts),
		// Custom PR-review preset prompt; blank ⇒ the localized built-in text.
		reviewModePrompt: typeof d.reviewModePrompt === "string" && d.reviewModePrompt.trim()
			? d.reviewModePrompt
			: undefined,
		// Custom Coordinator preset prompt; blank ⇒ the built-in COORDINATOR_PROMPT.
		coordinatorPrompt: typeof d.coordinatorPrompt === "string" && d.coordinatorPrompt.trim()
			? d.coordinatorPrompt
			: undefined,
		// Unset ⇒ dev3 Agent while it is on, else the built-in preset; see coordinatorStartDefault.
		coordinatorAgentId: typeof d.coordinatorAgentId === "string" && d.coordinatorAgentId ? d.coordinatorAgentId : undefined,
		coordinatorConfigId: typeof d.coordinatorConfigId === "string" && d.coordinatorConfigId
			? resolveDefaultConfigId(d.coordinatorConfigId)
			: undefined,
		coordinatorLaunchAgentId: typeof d.coordinatorLaunchAgentId === "string" && d.coordinatorLaunchAgentId ? d.coordinatorLaunchAgentId : undefined,
		coordinatorLaunchConfigId: d.coordinatorLaunchAgentId === DEV3_AGENT_ID && typeof d.coordinatorLaunchConfigId === "string" && parseDev3ConfigId(d.coordinatorLaunchConfigId)
			? d.coordinatorLaunchConfigId
			: undefined,
		coordinatorLaunchAccountId: d.coordinatorLaunchAgentId === DEV3_AGENT_ID && typeof d.coordinatorLaunchAccountId === "string" && d.coordinatorLaunchAccountId ? d.coordinatorLaunchAccountId : undefined,
	};
}

function missingSettingsDefaults(): GlobalSettings {
	const fresh = !existsSync(`${DEV3_HOME}/projects.json`) && !existsSync(`${DEV3_HOME}/data`);
	const settings: GlobalSettings = {
		...DEFAULT_SETTINGS,
		...(fresh ? { defaultAgentStock: true } : {}),
		simplifiedModeSource: fresh ? "fresh" : "existing",
		...normalizeSimplifiedInterface({ simplifiedMode: fresh, personalHiddenControls: [] }),
	};
	mkdirSync(DEV3_HOME, { recursive: true });
	const temporary = `${SETTINGS_FILE}.initial-${randomUUID()}`;
	writeFileSync(temporary, JSON.stringify(settings, null, 2), { flag: "wx" });
	try {
		// Publish complete defaults once before bootstrap creates project data.
		// Linking refuses to replace settings another process created first.
		linkSync(temporary, SETTINGS_FILE);
		return settings;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		return normalizeSettings(JSON.parse(readFileSync(SETTINGS_FILE, "utf-8")));
	} finally {
		unlinkSync(temporary);
	}
}

/** What stands beside settings.json, as read; null is a missing or unreadable file. */
interface SidecarTexts {
	autoExclusions: string | null;
	launchAccounts: string | null;
	ownHarness: string | null;
	localNetwork: string | null;
}

const SIDECAR_FILES: Record<keyof SidecarTexts, string> = {
	autoExclusions: AUTO_EXCLUSIONS_FILE,
	launchAccounts: LAUNCH_ACCOUNTS_FILE,
	ownHarness: ownHarnessOptOutFile(DEV3_HOME),
	localNetwork: localNetworkOptOutFile(DEV3_HOME),
};

/** Every file the settings are put together from. */
export const SETTINGS_SOURCE_FILES: readonly string[] = [SETTINGS_FILE, ...Object.values(SIDECAR_FILES)];

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === "ENOENT";

function noSidecar(file: string, err: unknown): null {
	if (!isMissing(err)) log.warn("Failed to read a file beside the settings", { file, error: String(err) });
	return null;
}

async function readSidecars(): Promise<SidecarTexts> {
	const texts = await Promise.all(Object.entries(SIDECAR_FILES).map(async ([name, file]) =>
		[name, await readFile(file, "utf-8").catch((err) => noSidecar(file, err))] as const));
	return Object.fromEntries(texts) as unknown as SidecarTexts;
}

function readSidecarsSync(): SidecarTexts {
	const read = (file: string): string | null => {
		try {
			return readFileSync(file, "utf-8");
		} catch (err) {
			return noSidecar(file, err);
		}
	};
	return Object.fromEntries(Object.entries(SIDECAR_FILES).map(([name, file]) => [name, read(file)])) as unknown as SidecarTexts;
}

/** The sidecar's keys, or null when there is no readable sidecar (the settings.json copy then stands). */
function autoExclusionsOf(text: string | null): string[] | null {
	if (text === null) return null;
	try {
		const raw = JSON.parse(text) as { version?: unknown; keys?: unknown };
		// A newer schema is left alone: the settings.json copy is safer than a guess.
		if (raw?.version !== AUTO_EXCLUSIONS_VERSION || !Array.isArray(raw.keys)) return null;
		return normalizeAutoAccountExclusions(raw.keys) ?? [];
	} catch (err) {
		log.warn("Failed to read the Auto exclusions file", { error: String(err) });
		return null;
	}
}

/** The sidecar wins: settings.json may have lost its copy to an older build's save. */
function withAutoExclusions(settings: GlobalSettings, text: string | null): GlobalSettings {
	const keys = autoExclusionsOf(text);
	return keys === null ? settings : { ...settings, autoAccountExclusions: keys.length ? keys : undefined };
}

/** What settings.json lost to an older build comes back; `normalizeSettings` drops a coordinator's account whose dev3 pick is gone. */
function withLaunchAccounts(raw: Record<string, unknown>, text: string | null): Record<string, unknown> {
	if (text === null) return raw;
	try {
		const saved = JSON.parse(text) as { version?: unknown; default?: unknown; coordinator?: unknown; providers?: unknown; model?: unknown };
		if (saved?.version !== LAUNCH_ACCOUNTS_VERSION) return raw;
		return { ...raw, defaultLaunchAccountId: raw.defaultLaunchAccountId ?? saved.default, coordinatorLaunchAccountId: raw.coordinatorLaunchAccountId ?? saved.coordinator, dev3ProviderAccounts: raw.dev3ProviderAccounts ?? saved.providers, dev3DefaultModel: raw.dev3DefaultModel ?? saved.model };
	} catch (err) {
		log.warn("Failed to read the dev3 launch accounts file", { error: String(err) });
		return raw;
	}
}

/** An older build's save drops an explicit "off" for dev3 Agent or local network access; their own files still have it. */
function withSidecars(settings: GlobalSettings, texts: SidecarTexts): GlobalSettings {
	const merged = { ...withAutoExclusions(settings, texts.autoExclusions) };
	if (merged.experimentalOwnHarness === undefined && isOwnHarnessOptOut(texts.ownHarness)) merged.experimentalOwnHarness = false;
	if (merged.localNetworkAccess === undefined && isLocalNetworkOptOut(texts.localNetwork)) merged.localNetworkAccess = false;
	return merged;
}

/** settings.json was read before the texts beside it: a save writes those first, so they are never the older half. */
function assembleSettings(text: string | null, texts: SidecarTexts): GlobalSettings {
	if (text === null) return withSidecars(missingSettingsDefaults(), texts);
	return withSidecars(normalizeSettings(withLaunchAccounts(JSON.parse(text), texts.launchAccounts)), texts);
}

/** The settings from disk, with no file read on this thread; throws when settings.json is there but unreadable. */
export async function readSettings(): Promise<GlobalSettings> {
	const text = await readFile(SETTINGS_FILE, "utf-8").catch((err) => {
		if (isMissing(err)) return null;
		throw err;
	});
	return assembleSettings(text, await readSidecars());
}

export async function loadSettings(): Promise<GlobalSettings> {
	try {
		return await readSettings();
	} catch (err) {
		log.error("Failed to load settings", { error: String(err) });
		// The sidecars still stand: defaults alone would make the next save write them off (review 2577 D3).
		return withSidecars({ ...DEFAULT_SETTINGS }, await readSidecars());
	}
}


/** The on-disk retention differs from what the caller based its change on. */
export class LogRetentionChangedError extends Error {
	constructor() {
		super(LOG_RETENTION_CHANGED_MESSAGE);
		this.name = "LogRetentionChangedError";
	}
}

/** The retention a raw settings object holds, or undefined when the field holds something unknown. */
function interpretStoredRetention(raw: Record<string, unknown> | null): LogRetentionValue | undefined {
	if (!raw) return undefined;
	const field = raw.logRetentionDays;
	if (field === undefined) return DEFAULT_LOG_RETENTION_DAYS;
	return field === "forever" || isRetentionDayCount(field) ? field : undefined;
}

/**
 * `logRetentionDays` is host-owned: an ordinary save writes back whatever the file
 * holds, verbatim, ignoring the field in `settings`. Only `retention` changes it, and
 * only while the file still holds `expectedCurrent`; otherwise nothing is written.
 */
export async function saveSettings(
	settings: GlobalSettings,
	retention?: { value: LogRetentionValue; expectedCurrent: LogRetentionValue },
): Promise<void> {
	log.info("Saving global settings", { settings });
	await withFileLock(SETTINGS_FILE, async () => {
		const raw = readSettingsFileStrict();
		let retentionField: unknown = raw && Object.prototype.hasOwnProperty.call(raw, "logRetentionDays") ? raw.logRetentionDays : undefined;
		if (retention) {
			// An unreadable file refuses; an unknown stored value matches anything, so an explicit choice replaces it.
			const current = interpretStoredRetention(raw);
			if (!raw || (current !== undefined && current !== retention.expectedCurrent)) throw new LogRetentionChangedError();
			retentionField = storedLogRetention(retention.value);
		}
		mkdirSync(DEV3_HOME, { recursive: true });
		// Written even when empty, so clearing every exclusion is not undone by a stale settings.json copy.
		const exclusionsTemp = `${AUTO_EXCLUSIONS_FILE}.tmp`;
		writeFileSync(exclusionsTemp, JSON.stringify({ version: AUTO_EXCLUSIONS_VERSION, keys: settings.autoAccountExclusions ?? [] }, null, 2));
		renameSync(exclusionsTemp, AUTO_EXCLUSIONS_FILE);
		// Written without a pick too, once it exists: a cleared one must not come back from here.
		const accounts = { default: settings.defaultLaunchAccountId, coordinator: settings.coordinatorLaunchAccountId, providers: settings.dev3ProviderAccounts, model: settings.dev3DefaultModel };
		if (Object.values(accounts).some(Boolean) || existsSync(LAUNCH_ACCOUNTS_FILE)) {
			writeFileSync(`${LAUNCH_ACCOUNTS_FILE}.tmp`, JSON.stringify({ version: LAUNCH_ACCOUNTS_VERSION, ...accounts }, null, 2));
			renameSync(`${LAUNCH_ACCOUNTS_FILE}.tmp`, LAUNCH_ACCOUNTS_FILE);
		}
		recordOwnHarnessChoice(DEV3_HOME, settings.experimentalOwnHarness);
		recordLocalNetworkChoice(DEV3_HOME, settings.localNetworkAccess);
		// The settings.json copy stays for builds that read it but predate the sidecar.
		const tempFile = `${SETTINGS_FILE}.tmp`;
		// The legacy key keeps an older co-installed build's single toggle on only while both are on.
		const legacyNeedsYou = settings.playSoundOnTaskQuestions === true && settings.playSoundOnTaskReview === true;
		await Bun.write(tempFile, JSON.stringify({ ...settings, logRetentionDays: retentionField, playSoundOnTaskNeedsYou: legacyNeedsYou }, null, 2));
		renameSync(tempFile, SETTINGS_FILE);
		forgetSettingsInMemory();
	});
	log.info("Global settings saved");
}

/**
 * Best-effort: bump `uses`/`lastUsedAt` for each launched (agentId, configId)
 * that is already a favorite (once per spawned agent). Loads → applies → saves
 * only when something changed; null halves and non-favorite pairs are ignored.
 * Never throws — a failed counter update must not break a launch. Load-modify-save
 * is not fully atomic (a rare concurrent settings write could drop an increment),
 * which is acceptable for a best-effort usage counter.
 */
export async function recordFavoriteUsages(
	pairs: Array<{ agentId: string | null | undefined; configId: string | null | undefined; harnessThinkingLevel?: FavoriteEffort; bedrockProfile?: string | null; accountId?: string | null }>,
): Promise<void> {
	try {
		const clean = pairs.filter(
			(p): p is (typeof pairs)[number] & { agentId: string; configId: string } => !!p.agentId && !!p.configId,
		);
		if (clean.length === 0) return;
		let settings = await loadSettings();
		let favorites = settings.favorites ?? [];
		if (favorites.length === 0) return;
		// A launch that names no profile runs on the agent's default one; without a default, on None.
		const unnamed = clean.some((pair) => pair.agentId !== DEV3_AGENT_ID && pair.bedrockProfile === undefined && favorites.some((f) => f.agentId === pair.agentId && f.account));
		const agents = unnamed ? await (await import("./agents")).getAllAgents() : [];
		if (unnamed) {
			// Read again: the save below writes every setting, also one changed while the agents were read.
			settings = await loadSettings();
			favorites = settings.favorites ?? [];
		}
		const fallbackProfile = (agentId: string) => {
			const agent = agents.find(({ id }) => id === agentId);
			return resolveBedrockProfile(agentAwsProvider(agent), agent?.providerConfig, undefined).profile?.name;
		};
		const now = Date.now();
		let changed = false;
		for (const { agentId, configId, harnessThinkingLevel, bedrockProfile, accountId } of clean) {
			const account = agentId === DEV3_AGENT_ID ? accountId : ((bedrockProfile === undefined ? fallbackProfile(agentId) : bedrockProfile) ?? NO_AWS_PROFILE_ACCOUNT);
			const next = recordFavoriteUsage(favorites, agentId, configId, now, harnessThinkingLevel, account);
			if (next !== favorites) {
				favorites = next;
				changed = true;
			}
		}
		if (changed) await saveSettings({ ...settings, favorites });
	} catch (err) {
		log.error("Failed to record favorite usage", { error: String(err) });
	}
}

export function loadSettingsSync(): GlobalSettings {
	try {
		const text = existsSync(SETTINGS_FILE) ? readFileSync(SETTINGS_FILE, "utf-8") : null;
		return assembleSettings(text, readSidecarsSync());
	} catch (err) {
		log.error("Failed to load settings (sync)", { error: String(err) });
		return withSidecars({ ...DEFAULT_SETTINGS }, readSidecarsSync());
	}
}

/**
 * The log retention a prune may act on, read from the raw file: `{ days }` (null =
 * forever), or null when the file is unreadable or the field holds something the
 * sanitizer would silently turn into the default. Pruning on a guess would delete
 * history the user chose to keep. A missing file or field means the default.
 */
export function readLogRetentionForPrune(): { days: number | null } | null {
	const raw = readSettingsFileStrict();
	if (!raw) return null;
	const field = raw.logRetentionDays;
	if (field === undefined) return { days: DEFAULT_LOG_RETENTION_DAYS };
	if (field === "forever") return { days: null };
	return isRetentionDayCount(field) ? { days: field } : null;
}

/**
 * The raw content of `settings.json` as a plain object (empty when the file does
 * not exist yet), or null when it exists but cannot be read or is not an object.
 * Callers that would write settings back use it to refuse to overwrite a corrupt file.
 */
export function readSettingsFileStrict(): Record<string, unknown> | null {
	try {
		if (!existsSync(SETTINGS_FILE)) return {};
		const raw: unknown = JSON.parse(readFileSync(SETTINGS_FILE, "utf-8"));
		return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}
