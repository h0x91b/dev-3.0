/**
 * The three roles a dev3 Agent chat may delegate to, and who does each one's work. The agent names a role and nothing
 * else: the account, model and effort are the user's, for every chat or for one (`route-subagents-by-role` decision).
 */
import { AUTO_ACCOUNT_ID, isAutoAccountId } from "./agent-accounts";
import { type HarnessModelRef, type HarnessThinkingLevel, isHarnessThinkingLevel } from "./harness-conversation";

export const SUBAGENT_ROLES = ["worker", "scout", "vision"] as const;
/** `worker` has the chat's tools and permissions; `scout` and `vision` only read, and `vision` gets the chat's images. */
export type HarnessSubagentRole = (typeof SUBAGENT_ROLES)[number];

export function isSubagentRole(value: unknown): value is HarnessSubagentRole {
	return typeof value === "string" && (SUBAGENT_ROLES as readonly string[]).includes(value);
}

export type RoutePayment = "subscription" | "api";

/** Who does a role's work, as the user picked it. */
export interface SubagentRoleChoice {
	/** A dev3 account's id, or {@link AUTO_ACCOUNT_ID}: the subscription account with the most room that serves the model. */
	accountId: string;
	/** Names the account once it is removed. */
	accountLabel?: string;
	model: HarnessModelRef;
	modelLabel?: string;
	/** Null: the model's default effort on its account. */
	thinkingLevel: HarnessThinkingLevel | null;
	/** How the picked account paid for the model at that moment: subscription work never moves to an API key on its own. */
	payment: RoutePayment;
}

/** What a view sends: the host adds the labels and the payment. */
export type SubagentRolePick = Pick<SubagentRoleChoice, "accountId" | "model" | "thinkingLevel">;

export type SubagentRoleChoices = Partial<Record<HarnessSubagentRole, SubagentRoleChoice>>;

/** Both layers of the setting; the chat's choice for a role wins over the one every chat shares. */
export interface SubagentRoleSettings {
	shared: SubagentRoleChoices;
	chat: SubagentRoleChoices;
}

export type SubagentRoleScope = "shared" | "chat";

/** Who one subagent runs as: fixed when it is started, never changed by a later setting. */
export interface SubagentRoute {
	accountId: string;
	accountLabel: string;
	model: HarnessModelRef;
	modelLabel: string | null;
	thinkingLevel: HarnessThinkingLevel | null;
	payment: RoutePayment;
	/** Auto chose the account. */
	auto?: true;
	/** Which choice it came from; `attempt`: the user's one-time replacement for a failed subagent. */
	from: SubagentRoleScope | "attempt";
}

/** The account a problem is about: shown to the user by its sign-in for `provider`, never told to an agent. `account` is its stored name; results from before v1.69 have only that. */
export interface ProblemAccount {
	account: string;
	accountId?: string;
	provider?: string;
}

/** Why a route cannot do its work. */
export type RouteProblem =
	| { code: "removed" | "failed" }
	| ({ code: "signed-out"; provider: string } & ProblemAccount)
	| ({ code: "refused" } & ProblemAccount)
	| ({ code: "model" | "api-key"; model: string } & ProblemAccount)
	| ({ code: "effort"; model: string; effort: HarnessThinkingLevel } & ProblemAccount)
	| { code: "images" | "auto-none" | "auto-no-data"; model: string }
	| { code: "auto-limits"; model: string; resetsAt: number | null };

/** Subagents that wait for the user to say who does their role, or who replaces one failed subagent. */
export interface SubagentSetupItem {
	/** `role:<role>`, or `attempt:<failed subagent id>`. */
	key: string;
	role: HarnessSubagentRole;
	/** The jobs that wait on this one choice, in the order they were started. */
	jobs: { id: string; label: string }[];
	/** A one-time replacement: why the failed subagent's own route cannot be used, and who the picker starts on. */
	replaces?: { problem: RouteProblem; current: SubagentRolePick | null };
}

/** One answer of the sheet; `pick: null` cancels that item's jobs only. */
export interface SubagentSetupAnswer {
	key: string;
	pick: SubagentRolePick | null;
}

export const isAutoChoice = (choice: Pick<SubagentRoleChoice, "accountId">): boolean => isAutoAccountId(choice.accountId);
export { AUTO_ACCOUNT_ID };

/** A stored model ref or null; a provider never holds a slash, a model id may. */
function parseModel(value: unknown): HarnessModelRef | null {
	const { provider, id } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	return typeof provider === "string" && provider && !provider.includes("/") && typeof id === "string" && id ? { provider, id } : null;
}

export function parseRolePick(value: unknown): SubagentRolePick | null {
	const { accountId, model, thinkingLevel } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	const ref = parseModel(model);
	if (typeof accountId !== "string" || !accountId || !ref) return null;
	if (thinkingLevel !== null && thinkingLevel !== undefined && !isHarnessThinkingLevel(thinkingLevel)) return null;
	return { accountId, model: ref, thinkingLevel: isHarnessThinkingLevel(thinkingLevel) ? thinkingLevel : null };
}

function parseRoleChoice(value: unknown): SubagentRoleChoice | null {
	const pick = parseRolePick(value);
	const { accountLabel, modelLabel, payment } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	if (!pick || (payment !== "subscription" && payment !== "api")) return null;
	return { ...pick, payment, ...(typeof accountLabel === "string" ? { accountLabel } : {}), ...(typeof modelLabel === "string" ? { modelLabel } : {}) };
}

/** Stored choices; a role that is missing or damaged reads as not chosen, and the others stand. */
export function parseRoleChoices(value: unknown): SubagentRoleChoices {
	const stored = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	const choices: SubagentRoleChoices = {};
	for (const role of SUBAGENT_ROLES) {
		const choice = parseRoleChoice(stored[role]);
		if (choice) choices[role] = choice;
	}
	return choices;
}

export function withRoleChoice(choices: SubagentRoleChoices, role: HarnessSubagentRole, choice: SubagentRoleChoice | null): SubagentRoleChoices {
	const { [role]: _old, ...rest } = choices;
	return choice ? { ...rest, [role]: choice } : rest;
}

/** The choice in force for `role` and the layer it comes from; null when the user must be asked. */
export function roleChoice(settings: SubagentRoleSettings, role: HarnessSubagentRole): { choice: SubagentRoleChoice; from: SubagentRoleScope } | null {
	if (settings.chat[role]) return { choice: settings.chat[role], from: "chat" };
	return settings.shared[role] ? { choice: settings.shared[role], from: "shared" } : null;
}
