import { type AgentAccountKind, type AgentAccountsState, agentAccountKind, type PinnedClaudeLogin } from "../../shared/agent-accounts";
import { DEV3_AGENT_ID, isDev3Variant } from "../../shared/dev3-agent";
import { harnessSignInName } from "../../shared/harness-accounts";
import type { TaskSubscription } from "../../shared/provider-subscriptions";
import { harnessConversationKey } from "../../shared/harness-chats";
import { type AgentRateLimitSnapshot, type AgentRateLimitsReport, findAgySnapshotByEmail, findDev3AgentLimits, findRateLimitSnapshot } from "../../shared/rate-limits";
import type { CodingAgent, Task } from "../../shared/types";
import { resolveAccount } from "../components/rate-limit-ui";
import { useChatAccount } from "../harness/chat-account";
import { useWorkspaceChats } from "../harness/chat-selection";
import { resolveTaskAgentConfig } from "../utils/taskAgentMeta";
import { useAgents } from "./useAgents";

/** Whose limits the task on screen spends. `snap` is null when nobody measured them: another account's never stand in. */
export interface OpenTaskUsage {
	team: string | null;
	name: string | null;
	snap: AgentRateLimitSnapshot | null;
	/** What pays is billed per use, so it has no limits to show. */
	payPerUse: boolean;
	/** The sign-in of a dev3 Agent chat, by its provider's name; null for a terminal agent. */
	signIn: string | null;
	/** How a dev3 Agent chat came to that account. */
	mode?: TaskSubscription["mode"] | null;
}

interface TerminalLogin {
	kind: AgentAccountKind | null;
	/** undefined: the launch recorded none. */
	accountId: string | null | undefined;
	/** The agent's preset or an AWS profile chooses who pays, so no login dev3 knows does. */
	paidElsewhere: boolean;
	agentName: string | null;
}

/** The login of a task's main terminal agent; null when it has no agent. */
function terminalLogin(task: Task, agents: CodingAgent[]): TerminalLogin | null {
	const pane = task.sessionState?.panes?.find((each) => !each.parked);
	const agentId = pane ? pane.agentId : task.agentId;
	const agent = agents.find((each) => each.id === agentId) ?? null;
	const command = pane?.agentCmd || agent?.baseCommand;
	if (!command) return null;
	const env = resolveTaskAgentConfig(agent, (pane ? pane.configId : task.configId) ?? null)?.envVars;
	return {
		kind: agentAccountKind(command, pane?.agentFamily ?? agent?.agentFamily),
		accountId: pane?.accountId !== undefined ? pane.accountId : task.accountId,
		paidElsewhere: !!task.bedrockProfile || !!(env?.CLAUDE_CONFIG_DIR || env?.CODEX_HOME),
		agentName: agent?.name ?? null,
	};
}

export function terminalUsage(login: TerminalLogin, report: AgentRateLimitsReport, accounts: AgentAccountsState | null, pin: PinnedClaudeLogin | null): OpenTaskUsage {
	const { kind, agentName } = login;
	const unknown = { team: null, name: agentName, snap: null, payPerUse: false, signIn: null };
	if (login.paidElsewhere || !accounts || (kind !== "claude" && kind !== "codex" && kind !== "agy")) return unknown;
	const managed = accounts[kind].accounts;
	let { accountId } = login;
	// A project's own folder runs what names no login, and the system login too while there is nothing to switch.
	if (kind === "claude" && pin && (accountId === undefined || (accountId === null && managed.length === 0))) {
		if (pin.accountId === null) return { ...unknown, team: pin.identity?.organization ?? null, name: pin.identity?.email ?? agentName, snap: findRateLimitSnapshot(report, "claude", null, pin.configDir) };
		accountId = pin.accountId;
	}
	if (accountId === undefined && managed.length === 0) accountId = null;
	const account = accountId === undefined ? null : resolveAccount(kind, accounts, accountId);
	if (accountId === undefined || (accountId !== null && !account)) return unknown;
	const snap = account?.isApi ? null : kind === "agy" ? findAgySnapshotByEmail(report, account?.email) : findRateLimitSnapshot(report, kind, accountId);
	return { team: account?.organization ?? null, name: account?.email ?? account?.name ?? agentName, snap, payPerUse: !!account?.isApi, signIn: null };
}

/** The usage of the open task's account: of the chat on screen, else of its terminal agent. Null when no agent's task is open. */
export function useOpenTaskUsage(task: Task | undefined, report: AgentRateLimitsReport | null, accounts: AgentAccountsState | null, pin: PinnedClaudeLogin | null): OpenTaskUsage | null {
	const agents = useAgents(!!task);
	const { chat } = useWorkspaceChats(task);
	const conversation = task && (isDev3Variant(task) || chat) ? harnessConversationKey(task.id, chat?.id) : null;
	const account = useChatAccount(conversation);
	if (!task || !report) return null;
	if (conversation) {
		return {
			team: account?.team ?? null,
			name: account?.name ?? agents.find((agent) => agent.id === DEV3_AGENT_ID)?.name ?? null,
			snap: account && !account.payPerUse ? findDev3AgentLimits(report, account.accountId, account.provider) : null,
			payPerUse: account?.payPerUse ?? false,
			mode: account?.mode,
			signIn: account && harnessSignInName({ provider: account.provider, type: account.payPerUse ? "api_key" : "oauth" }),
		};
	}
	const login = terminalLogin(task, agents);
	return login && terminalUsage(login, report, accounts, pin);
}
