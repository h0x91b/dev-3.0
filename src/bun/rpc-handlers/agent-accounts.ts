/**
 * RPC handlers for the agent account switcher (multi-account per agent CLI,
 * hot-swap without re-login). Thin wrappers over src/bun/agent-accounts.ts.
 */

import type {
	AccountLoginState,
	AgentAccount,
	AgentAccountKind,
	AgentAccountsState,
	ClaudePickLaunch,
	ClaudePickLaunches,
	ClaudeSlotModels,
	PinnedClaudeLogin,
	ProjectClaudeLogin,
} from "../../shared/agent-accounts";
import type { ClaudeApiProfileDraft } from "../agent-accounts";
import { ROUTABLE_ACCOUNT_KINDS, isAgentDirAccountKind, isAutoAccountId, isRoutableAccountKind, parseEnvLines, shortCodexWorkspaceId, type ProjectClaudeBackend, type RoutableAccountKind } from "../../shared/agent-accounts";
import { autoDefaultApplies, exclusionKey, systemLoginExclusionKey, type AutoAccountPreview } from "../../shared/account-routing";
import { previewAutoAccount as previewAutoAccountNow } from "../account-router";
import { loadSettings, saveSettings } from "../settings";
import { launchClaudeConfigLocation, pinnedClaudeConfigDir } from "../../shared/claude-config-dir";
import * as accounts from "../agent-accounts";
import { ACCOUNT_LOGIN_SESSION_PREFIX, accountLogins } from "../account-login-terminal";
import { getPtyPort } from "../pty-server";
import { ptyWsUrl } from "../pty-server-access";
import * as data from "../data";
import { resolveProjectEnv } from "../repo-config";
import { resolveClaudePickLaunch } from "../agents";
import { resolveLaunchProject, rootProjectFor } from "../ops-worktree";
import { claudeResumePickTarget } from "./tmux-pty/resume";
import { homedir } from "node:os";
import { log } from "./shared";

function accountLogDetails(account: AgentAccount) {
	return {
		id: account.id.slice(0, 8),
		label: account.label,
		workspaceId: account.kind === "codex" ? shortCodexWorkspaceId(account.identity) : null,
		workspaceName: account.kind === "codex" ? account.identity?.organization ?? null : null,
	};
}

async function listAgentAccounts(): Promise<AgentAccountsState> {
	log.info("→ listAgentAccounts");
	const state = await accounts.listAgentAccounts();
	const settings = await loadSettings();
	const excluded = settings.autoAccountExclusions ?? [];
	for (const kind of ROUTABLE_ACCOUNT_KINDS) {
		if (autoDefaultApplies(kind, settings.autoAccountDefault?.[kind], state)) state[kind].autoDefault = true;
		const keys = excluded.filter((key) => key === systemLoginExclusionKey(kind) || state[kind].accounts.some((a) => a.id === key));
		if (keys.length) state[kind].autoExcluded = keys;
	}
	log.info("← listAgentAccounts", {
		claude: state.claude.accounts.length,
		omp: state.omp.accounts.length,
		pi: state.pi.accounts.length,
		agy: state.agy.accounts.length,
		codex: {
			count: state.codex.accounts.length,
			activeId: state.codex.activeId?.slice(0, 8) ?? null,
			accounts: state.codex.accounts.map(accountLogDetails),
		},
	});
	return state;
}

async function importAgentAccount(params: { kind: AgentAccountKind }): Promise<AgentAccount> {
	log.info("→ importAgentAccount", params);
	if (isAgentDirAccountKind(params.kind) || params.kind === "agy") throw new Error(`${params.kind} accounts are added with a fresh login, not imported`);
	const account =
		params.kind === "claude"
			? await accounts.importCurrentClaudeAccount()
			: await accounts.importCurrentCodexAccount();
	log.info("← importAgentAccount", accountLogDetails(account));
	return account;
}

async function addAgentApiProfile(params: {
	kind: AgentAccountKind;
	label?: string;
	baseUrl?: string;
	apiKey?: string;
	model?: string;
	slotModels?: ClaudeSlotModels;
	envText?: string;
}): Promise<AgentAccount> {
	log.info("→ addAgentApiProfile", { kind: params.kind, baseUrl: params.baseUrl, model: params.model });
	if (params.kind !== "claude") throw new Error("API profiles are only supported for Claude Code");
	const env = params.envText ? parseEnvLines(params.envText) : {};
	const account = await accounts.addClaudeApiProfile({
		label: params.label,
		baseUrl: params.baseUrl,
		apiKey: params.apiKey,
		model: params.model,
		slotModels: params.slotModels,
		env,
	});
	log.info("← addAgentApiProfile", { id: account.id, label: account.label });
	return account;
}

async function getAgentApiProfileDraft(params: { kind: AgentAccountKind; accountId: string }): Promise<ClaudeApiProfileDraft> {
	log.info("→ getAgentApiProfileDraft", { kind: params.kind, accountId: params.accountId });
	if (params.kind !== "claude") throw new Error("API profiles are only supported for Claude Code");
	const draft = await accounts.getClaudeApiProfileDraft(params.accountId);
	log.info("← getAgentApiProfileDraft", { hasApiKey: draft.hasApiKey });
	return draft;
}

async function getAgentAccountEnv(params: { kind: AgentAccountKind; accountId: string }): Promise<{ envText: string }> {
	log.info("→ getAgentAccountEnv", { kind: params.kind, accountId: params.accountId });
	return { envText: accounts.getAgentAccountEnvText(params.kind, params.accountId) };
}

async function setAgentAccountEnv(params: { kind: AgentAccountKind; accountId: string; envText: string }): Promise<void> {
	log.info("→ setAgentAccountEnv", { kind: params.kind, accountId: params.accountId });
	accounts.setAgentAccountEnvText(params.kind, params.accountId, params.envText);
	log.info("← setAgentAccountEnv done");
}

async function updateAgentApiProfile(params: {
	kind: AgentAccountKind;
	accountId: string;
	label?: string;
	baseUrl?: string;
	apiKey?: string;
	model?: string;
	slotModels?: ClaudeSlotModels;
	envText?: string;
}): Promise<AgentAccount> {
	log.info("→ updateAgentApiProfile", { kind: params.kind, accountId: params.accountId, baseUrl: params.baseUrl, model: params.model });
	if (params.kind !== "claude") throw new Error("API profiles are only supported for Claude Code");
	const env = params.envText !== undefined ? parseEnvLines(params.envText) : undefined;
	const account = await accounts.updateClaudeApiProfile(params.accountId, {
		label: params.label,
		baseUrl: params.baseUrl,
		apiKey: params.apiKey,
		model: params.model,
		slotModels: params.slotModels,
		env,
	});
	log.info("← updateAgentApiProfile", { id: account.id, label: account.label });
	return account;
}

/** Start (or join) the in-app sign-in for `kind`. `remoteViewer`: the page asking is
 *  not on the host, so a host-side browser callback cannot reach the user. */
async function startAccountLogin(params: { kind: AgentAccountKind; remoteViewer: boolean; accountId?: string }): Promise<AccountLoginState & { created: boolean }> {
	log.info("→ startAccountLogin", { kind: params.kind, remoteViewer: params.remoteViewer, relogin: params.accountId !== undefined });
	if (params.accountId !== undefined && params.kind !== "agy") throw new Error("Only an Antigravity account can be signed in again");
	const before = accountLogins.get(params.kind);
	const state = await accountLogins.start(params.kind, { remoteViewer: params.remoteViewer, ...(params.accountId ? { accountId: params.accountId } : {}) });
	const created = before?.loginId !== state.loginId;
	log.info("← startAccountLogin", { loginId: state.loginId.slice(0, 8), phase: state.phase, created });
	return { ...state, created };
}

async function beginAccountLogin(params: { loginId: string }): Promise<AccountLoginState> {
	log.info("→ beginAccountLogin", { loginId: params.loginId.slice(0, 8) });
	return accountLogins.begin(params.loginId);
}

async function getAccountLogin(params: { kind: AgentAccountKind }): Promise<AccountLoginState | null> {
	return accountLogins.get(params.kind);
}

async function restartAccountLogin(params: { loginId: string; remoteViewer: boolean }): Promise<AccountLoginState> {
	log.info("→ restartAccountLogin", { loginId: params.loginId.slice(0, 8) });
	return accountLogins.restart(params.loginId, { remoteViewer: params.remoteViewer });
}

/** Loopback URL of a sign-in terminal; the browser transport swaps in its proxied `/pty`. */
async function getAccountLoginPtyUrl(params: { sessionKey: string }): Promise<string> {
	if (!params.sessionKey.startsWith(ACCOUNT_LOGIN_SESSION_PREFIX)) throw new Error("Not a sign-in terminal");
	return ptyWsUrl(getPtyPort(), params.sessionKey);
}

/** Keep a Claude sign-in's folder as an account without waiting for the login. */
async function addClaudeAccountWithoutLogin(params: { loginId: string }): Promise<AccountLoginState> {
	log.info("→ addClaudeAccountWithoutLogin", { loginId: params.loginId.slice(0, 8) });
	const state = accountLogins.addWithoutSignIn(params.loginId);
	log.info("← addClaudeAccountWithoutLogin", { accountId: state.account?.id.slice(0, 8) });
	return state;
}

/** Cancel a sign-in in progress, or dismiss a finished one. */
async function closeAccountLogin(params: { loginId: string }): Promise<void> {
	log.info("→ closeAccountLogin", { loginId: params.loginId.slice(0, 8) });
	accountLogins.close(params.loginId);
}

async function setActiveAgentAccount(params: { kind: AgentAccountKind; accountId: string | null }): Promise<void> {
	log.info("→ setActiveAgentAccount", params);
	if (isAutoAccountId(params.accountId)) {
		if (!isRoutableAccountKind(params.kind)) throw new Error(`Auto is not available for ${params.kind} accounts`);
		await setAutoAccountDefault(params.kind, true);
		log.info("← setActiveAgentAccount done (auto)");
		return;
	}
	// Both kinds now accept null = "default to the system login" (~/.claude /
	// ~/.codex). Codex no longer swaps auth.json — this only moves the default.
	if (params.kind === "claude") {
		await accounts.setActiveClaudeAccount(params.accountId);
	} else if (isAgentDirAccountKind(params.kind)) {
		await accounts.setActiveAgentDirAccount(params.kind, params.accountId);
	} else if (params.kind === "agy") {
		await accounts.setActiveAgyAccount(params.accountId);
	} else {
		await accounts.setActiveCodexAccount(params.accountId);
	}
	if (isRoutableAccountKind(params.kind)) await setAutoAccountDefault(params.kind, false);
	log.info("← setActiveAgentAccount done");
}

/** Auto as the default lives in settings, not the registry, so an older build
 *  reading accounts.json still finds a specific, valid default. */
async function setAutoAccountDefault(kind: RoutableAccountKind, on: boolean): Promise<void> {
	const settings = await loadSettings();
	const current = settings.autoAccountDefault ?? {};
	if ((current[kind] === true) === on) return;
	const next = { ...current };
	if (on) next[kind] = true;
	else delete next[kind];
	await saveSettings({ ...settings, autoAccountDefault: Object.keys(next).length ? next : undefined });
}

async function setAutoAccountExcluded(params: { kind: AgentAccountKind; accountId: string | null; excluded: boolean }): Promise<void> {
	log.info("→ setAutoAccountExcluded", { kind: params.kind, system: params.accountId === null, excluded: params.excluded });
	if (!isRoutableAccountKind(params.kind)) throw new Error(`${params.kind} logins are not routed by Auto`);
	const key = exclusionKey(params.kind, params.accountId);
	const settings = await loadSettings();
	const current = settings.autoAccountExclusions ?? [];
	if (current.includes(key) === params.excluded) return;
	const next = params.excluded ? [...current, key] : current.filter((k) => k !== key);
	await saveSettings({ ...settings, autoAccountExclusions: next.length ? next : undefined });
}

/** What Auto would pick for a launch in this project right now. Reserves nothing. */
async function previewAutoAccount(params: { kind: AgentAccountKind; projectId?: string | null; model?: string | null }): Promise<AutoAccountPreview | null> {
	if (!isRoutableAccountKind(params.kind)) return null;
	const project = params.projectId ? await data.getProject(params.projectId).catch(() => null) : null;
	return previewAutoAccountNow({ kind: params.kind, exclusions: project?.autoAccountExclusions ?? [], model: params.model });
}

async function removeAgentAccount(params: { kind: AgentAccountKind; accountId: string }): Promise<void> {
	log.info("→ removeAgentAccount", params);
	await accounts.removeAgentAccount(params.kind, params.accountId);
	log.info("← removeAgentAccount done");
}

async function renameAgentAccount(params: { kind: AgentAccountKind; accountId: string; label: string }): Promise<void> {
	log.info("→ renameAgentAccount", { kind: params.kind, accountId: params.accountId });
	await accounts.renameAgentAccount(params.kind, params.accountId, params.label);
	log.info("← renameAgentAccount done");
}

/** The backend a project env puts Claude on in place of its folder's login, if any. */
function projectClaudeBackend(env: Record<string, string>): ProjectClaudeBackend | null {
	const on = (key: string) => !!env[key] && !/^(0|false)$/i.test(env[key]);
	if (on("CLAUDE_CODE_USE_BEDROCK")) return "bedrock";
	if (on("CLAUDE_CODE_USE_VERTEX")) return "vertex";
	if (on("CLAUDE_CODE_USE_FOUNDRY")) return "foundry";
	// The keys a named login drops at launch (the same predicate), so a fold never hides a difference.
	const dropped = Object.keys(env).filter((key) => !!env[key] && accounts.isClaudeBackendKey(key) && !key.startsWith("CLAUDE_CODE_USE_"));
	const authKeys: readonly string[] = accounts.CLAUDE_ENV_AUTH_KEYS;
	if (dropped.some((key) => authKeys.includes(key) && key !== "ANTHROPIC_BASE_URL")) return "env-auth";
	if (dropped.includes("ANTHROPIC_BASE_URL")) return "gateway";
	return dropped.length > 0 ? "model" : null;
}

/** Which Claude login a project's sessions use. Read on demand so an edit to
 *  `.dev3/config*.json` shows on the next open of the launch dialog. */
async function getProjectClaudeLogin(params: { projectId: string; purpose?: "usage" }): Promise<ProjectClaudeLogin> {
	try {
		const project = await data.getProject(params.projectId);
		const env = await resolveProjectEnv(project);
		// The picker follows launch policy. Usage follows the actual .claude.json, even for explicit ~/.claude.
		let configDir: string | null;
		if (params.purpose === "usage") {
			const location = launchClaudeConfigLocation(env, {}, homedir(), project.path);
			configDir = location.pinned ? location.dir : null;
		} else {
			configDir = pinnedClaudeConfigDir(env.CLAUDE_CONFIG_DIR, homedir(), project.path);
		}
		if (!configDir) return { configDir: null, identity: null };
		return { configDir, identity: accounts.readClaudeConfigDirIdentity(configDir) };
	} catch (err) {
		log.warn("getProjectClaudeLogin failed", { projectId: params.projectId, error: String(err) });
		return { configDir: null, identity: null };
	}
}

/** Where each launch-picker row runs a Claude session, from the launcher's own resolver. A resume
 *  heals the task's first Claude pane the way the resume does, so the project folder holds a pick only
 *  if it holds the conversation the resume will reopen; a pick the resume would refuse gets no row. */
async function getClaudePickLaunches(params: { projectId: string; taskId?: string; resume?: boolean }): Promise<ClaudePickLaunches> {
	try {
		const project = await data.getProject(params.projectId);
		const task = params.taskId ? await data.getTask(project, params.taskId) : null;
		const worktreePath = task?.worktreePath ?? project.path;
		const projectEnv = task
			? await resolveProjectEnv(await resolveLaunchProject(project, task, worktreePath), worktreePath, { foreignCode: task.foreignCode })
			: await resolveProjectEnv(project);
		const projectPath = task ? rootProjectFor(project, task).path : project.path;
		const target = task && params.resume ? claudeResumePickTarget(project, task) : null;
		const launch = { projectEnv, projectPath, worktreePath, resume: params.resume === true, sessionId: target?.sessionId ?? undefined };
		const backend = pinnedClaudeConfigDir(projectEnv.CLAUDE_CONFIG_DIR, homedir(), projectPath) ? projectClaudeBackend(projectEnv) : null;
		const resolve = async (accountId: string | null | undefined): Promise<ClaudePickLaunch> => {
			const pick = await resolveClaudePickLaunch(accountId, launch);
			return { projectFolder: pick.projectFolder, backend: pick.keepsProjectBackend ? backend : null };
		};
		const picks: Record<string, ClaudePickLaunch> = {};
		for (const account of (await accounts.listAgentAccounts()).claude.accounts) {
			const pick = await resolve(account.id);
			// `--continue` on another account opens that account's latest, so the resume refuses the switch
			// unless the pick stays in the folder the pane ran in (assertAccountReachesPanes).
			const switches = target !== null && account.id !== target.savedAccountId;
			if (switches && target.agentLatest && !(target.savedAccountId === undefined && pick.projectFolder)) continue;
			picks[account.id] = pick;
		}
		return { none: await resolve(undefined), accounts: picks };
	} catch (err) {
		log.warn("getClaudePickLaunches failed", { projectId: params.projectId, taskId: params.taskId?.slice(0, 8), error: String(err) });
		throw err;
	}
}

/** Explicit config dirs have their own .claude.json, even when the dir is ~/.claude. */
async function listPinnedClaudeLogins(): Promise<PinnedClaudeLogin[]> {
	const byDir = new Map<string, PinnedClaudeLogin>();
	for (const project of await data.loadProjects()) {
		try {
			const env = await resolveProjectEnv(project);
			const { pinned, dir: configDir } = launchClaudeConfigLocation(env, {}, homedir(), project.path);
			if (!pinned) continue;
			const entry = byDir.get(configDir);
			if (entry) entry.projectNames.push(project.name);
			else
				byDir.set(configDir, {
					configDir,
					identity: accounts.readClaudeConfigDirIdentity(configDir),
					projectNames: [project.name],
					accountId: accounts.claudeAccountForConfigDir(configDir),
				});
		} catch (err) {
			log.warn("listPinnedClaudeLogins: project env unreadable", { projectId: project.id, error: String(err) });
		}
	}
	return [...byDir.values()];
}

export const agentAccountHandlers = {
	getProjectClaudeLogin,
	getClaudePickLaunches,
	listPinnedClaudeLogins,
	listAgentAccounts,
	importAgentAccount,
	addAgentApiProfile,
	getAgentApiProfileDraft,
	getAgentAccountEnv,
	setAgentAccountEnv,
	updateAgentApiProfile,
	startAccountLogin,
	beginAccountLogin,
	getAccountLogin,
	restartAccountLogin,
	getAccountLoginPtyUrl,
	closeAccountLogin,
	addClaudeAccountWithoutLogin,
	setActiveAgentAccount,
	setAutoAccountExcluded,
	previewAutoAccount,
	removeAgentAccount,
	renameAgentAccount,
};
