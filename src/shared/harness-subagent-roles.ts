/**
 * The roles a dev3 Agent chat may delegate to, and who does each one's work. A role has a model and effort, for every
 * chat or for one; its account follows from the model's provider (`one-subagent-account-per-provider` decision).
 */
import { isAutoAccountId, UNPICKED_ACCOUNT_ID } from "./agent-accounts";
import { providerFamily } from "./harness-accounts";
import { type HarnessModelRef, type HarnessThinkingLevel, isHarnessThinkingLevel } from "./harness-conversation";

export const SUBAGENT_ROLES = ["worker", "scout", "vision", "reviewer"] as const;
/** `worker` has the chat's tools and permissions; `scout` and `vision` only read; `reviewer` also runs commands. */
export type HarnessSubagentRole = (typeof SUBAGENT_ROLES)[number];

export const ROLE_PROMPTS: Record<HarnessSubagentRole, string> = {
	worker: `Deliver a working result, not a plan or first draft. Stop only for decisions you cannot make.
Keep the diff to the requested change, even in files you already touch.
Run the smallest check that could expose a wrong result, then inspect the output.
If it fails, trace the cause and rerun the check after the fix.
Report the observed result and any gaps in verification.`,
	scout: `Search across likely directories using alternate names, spellings and related symbols.
Cite file paths and line numbers for each answer.
For missing evidence, say what you searched for and where.
Leave judgments outside the question to the caller.`,
	vision: `Locate each observation by image and position within it.
Describe visible details separately from guesses about their meaning.
Flag unreadable or obscured areas rather than filling in missing text.`,
	reviewer: `Change nothing: no fixes, commits, pushes or comments. Use only non-mutating commands.
Check for wrong results, data loss, security flaws, missed callers and unmet requirements.
Rank findings by severity. Give a file, line and concrete failing case for each.
Separate suspicions from proven failures. Skip style remarks.
If nothing broke, say so. State what you did not check.`,
};

/** The tool name cannot be a user's kind name. Plain Reviewer may already belong to the user. */
export const REVIEWER_TOOL_ROLE = "builtin:reviewer";
export const roleToolName = (role: HarnessSubagentRole): string => role === "reviewer" ? REVIEWER_TOOL_ROLE : role;

export function isSubagentRole(value: unknown): value is HarnessSubagentRole {
	return typeof value === "string" && (SUBAGENT_ROLES as readonly string[]).includes(value);
}

/** Which of the user's own subagents a child is; its `role` is then the built-in one that one is based on. */
export interface OwnSubagentRef {
	id: string;
	/** As it was called when the child started. */
	name: string;
}

export type RoutePayment = "subscription" | "api";

/** What does a role's work, as the user picked it. */
export interface SubagentRolePick {
	model: HarnessModelRef;
	/** Null: the model's default effort on its account. */
	thinkingLevel: HarnessThinkingLevel | null;
}

/**
 * A stored role. Its account fields are what an older dev3 runs the role on; this one reads them only to carry over a
 * choice made before accounts were chosen per provider, which is one without `byProvider`.
 */
export interface SubagentRoleChoice extends SubagentRolePick {
	/** A dev3 account's id, "auto" as an older dev3 stored it, or "unpicked" while nobody was chosen. */
	accountId: string;
	accountLabel?: string;
	modelLabel?: string;
	payment: RoutePayment;
	/** Saved with one account per provider. An older dev3 that changes the role drops it. */
	byProvider?: true;
}

/**
 * What the user said of the account for subagents on one provider's models. Only `pinned` keeps to it: saved without the
 * mark it is from before Auto, when nothing else could be chosen, and reads as Auto. A key they agreed to pay stays.
 * `accountId` is "auto" once Auto was chosen by hand.
 */
export interface SubagentAccount {
	accountId: string;
	/** Names the account once it is removed. */
	accountLabel?: string;
	payment: RoutePayment;
	pinned?: true;
}
/** By provider family (`providerFamily`): ChatGPT's two keys are one choice. A `chatKeyOf` entry is no choice for the provider. */
export type SubagentAccounts = Record<string, SubagentAccount>;

/**
 * Where "always" for a chat's own key is kept, beside the providers' accounts: it covers only roles that follow their
 * chat. No provider has such a name, so an older dev3 keeps the entry, never acts on it, and asks.
 */
export const chatKeyOf = (provider: string, accountId: string): string => `session:${provider}:${accountId}`;

/** A key every chat on it may also spend on the subagents that follow the chat. */
export interface SubagentChatKey {
	provider: string;
	accountId: string;
	label: string;
}

export interface SubagentAccountOption {
	accountId: string;
	label: string;
	payment: RoutePayment;
}

/** A provider with several accounts or a paid one, as the settings and the sheet offer them. */
export interface SubagentProvider {
	provider: string;
	options: SubagentAccountOption[];
	/** The one account subagents keep to; null: Auto. Empty: it is gone or pays another way now, so dev3 asks. */
	chosen: string | null;
}

/**
 * A role that follows its chat, on the chat's account. `inherit`: the chat's own model. `lower`: a lighter one where the
 * account has it (`lowerClassModel`).
 */
export type FollowsChat = "inherit" | "lower";
export const defaultRoleChoice = (role: HarnessSubagentRole): FollowsChat => role === "reviewer" ? "inherit" : "lower";
export type RoleInstructions = Partial<Record<HarnessSubagentRole, string>>;
export type SubagentRoleSelection = SubagentRolePick | FollowsChat;
export type StoredRole = SubagentRoleChoice | FollowsChat;
export const followsChat = (value: unknown): value is FollowsChat => value === "inherit" || value === "lower";
export type SubagentRoleChoices = Partial<Record<HarnessSubagentRole, StoredRole>>;

/** Both layers of the setting; the chat's choice for a role wins over the one every chat shares. */
export interface SubagentRoleSettings {
	shared: SubagentRoleChoices;
	chat: SubagentRoleChoices;
}

/** The setting as a view reads it. */
export interface SubagentRoleView extends SubagentRoleSettings {
	/** Only in global settings, never sent to the parent model. */
	instructions?: RoleInstructions;
	/** Only providers with an account to choose. */
	providers: SubagentProvider[];
	/** Keys the user let subagents use for good, where they follow their chat. */
	chatKeys: SubagentChatKey[];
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
	/** Its chat's key pays because the user said "always": taken back before it starts, it asks again. */
	always?: true;
	/** Auto chose the account. */
	auto?: true;
	/** Its model is a class below its chat's, so that the chat runs says nothing of it. */
	lighter?: true;
	/** Which choice it came from; `own`: the model of the user's own subagent; `call`: the model its parent named; `attempt`: the user's pick for this start only; `inherit` and `lower`: the role follows its chat. */
	from: SubagentRoleScope | "own" | "call" | "attempt" | FollowsChat;
	/** What the parent asked for in its call instead of the role's own. */
	asked?: SubagentAsked[];
}

export type SubagentAsked = "model" | "effort";

/** What a parent's call asks for, already found among the user's models; absent parts are the role's own. */
export interface SubagentCallChoice {
	model?: HarnessModelRef;
	modelLabel?: string;
	thinkingLevel?: HarnessThinkingLevel;
}

/** The account a problem is about: shown to the user by its sign-in for `provider`, never told to an agent. `account` is its stored name; results from before v1.69 have only that. */
export interface ProblemAccount {
	account: string;
	accountId?: string;
	provider?: string;
}

/** A model a signed-in account can run now; `paid`: only an API key would pay for it. */
export interface UsableModel {
	model: HarnessModelRef;
	name: string;
	paid?: true;
}

/** Why a route cannot do its work. */
export type RouteProblem =
	| { code: "removed" | "failed" }
	| { code: "no-account"; provider: string }
	| ({ code: "signed-out"; provider: string } & ProblemAccount)
	/** `until`: when dev3 tries it again. */
	| ({ code: "refused" | "limit"; until?: number | null } & ProblemAccount)
	| ({ code: "model" | "api-key"; model: string } & ProblemAccount)
	| ({ code: "effort"; model: string; effort: HarnessThinkingLevel } & ProblemAccount)
	/** `none`: it is what the role runs on by following its chat, and no signed-in account can run one that reads images now. */
	| { code: "images"; model: string; none?: true }
	/** It should inherit, and the dev3 that called it did not record the chat's settings. */
	| { code: "no-session" }
	| { code: "auto-none" | "auto-no-data" | "auto-excluded"; model: string }
	| { code: "auto-limits"; model: string; resetsAt: number | null };

/** Why the user is asked for an account: Auto has none it may take, only a key would pay, or the one they keep to cannot work. `session`: the chat itself pays with that key, whatever else could. `moved`: it did, and a subagent from then goes on. */
/** `conflict`: an account picked for subagents before a chat had one per provider is not the one this chat uses. */
export type AccountAsk = RouteProblem | ({ code: "conflict" } & ProblemAccount) | ({ code: "key"; session?: true; moved?: true; /** Its model was named, not taken from the chat: an Always for the chat's key does not cover it. */ named?: true } & ProblemAccount);

/** Subagents that wait for the user: for a model that reads images, for an account, or for who replaces a failed one. */
export interface SubagentSetupItem {
	/** `role:vision`, `account:<provider>`, `session:<provider>:<account id>:<why>` (`left`: a key the chat runs on no more), or `attempt:<failed subagent id>`. A second open question on the same, or one in place of a card no longer true, ends in `:<number>`. */
	key: string;
	role: HarnessSubagentRole;
	/** A replacement for one of the user's own subagents. */
	own?: OwnSubagentRef;
	/** The jobs that wait on this one choice, in the order they were started. */
	jobs: { id: string; label: string }[];
	/** A one-time replacement: why the failed subagent's own route cannot be used, and what the picker starts on. */
	replaces?: { problem: RouteProblem; current: SubagentRolePick | null };
	/** `model`, which Vision would run on by following its chat, reads none: which of the `usable` ones Vision runs on from now on. */
	images?: { model: string; usable: UsableModel[] };
	/** Only an account is missing. */
	account?: SubagentAccountQuestion;
	/** It waits for a limit to pass, and may start now on another model instead. */
	moves?: SubagentMoves;
	/** The roles a picked model may be kept for, and where; absent where the call or the user's own subagent named the model. */
	keeps?: { roles: HarnessSubagentRole[]; scope: SubagentRoleScope };
}

export interface SubagentMoves {
	/** The jobs of the item that wait for a limit and may move: never a follow-up, which has a session of its own model. */
	jobs: string[];
	/** Accounts that cannot take a provider's work now either. */
	out: { accountId: string; provider: string }[];
	/** One of the jobs reads images. */
	images?: true;
}

export interface SubagentAccountQuestion {
	provider: string;
	why: AccountAsk;
	/** Empty while there is nothing but to wait for a limit's reset. */
	options: SubagentAccountOption[];
	/** The subagent starts by itself once an account it may use can do it. */
	waits: boolean;
}

/** Why an answer changed nothing. `keeping`: only keeping the model fails, so it starts once that is not asked for. */
export type SubagentSetupProblem = RouteProblem & { keeping?: true };

/** One answer of the sheet; with neither a pick nor an account it cancels that item's jobs only. */
export interface SubagentSetupAnswer {
	key: string;
	pick?: SubagentRolePick;
	/** For an account item; beside a pick, the account that runs it this once. */
	accountId?: string;
	/** How that account pays, as the user saw it: without "api" no key is used. */
	payment?: RoutePayment;
	/** Keep the picked model for the roles of these jobs, where the card said it would. */
	keep?: SubagentRoleScope;
	/** For a move: the jobs the user saw. One that joined since goes on waiting. */
	jobs?: string[];
	/** The account is for these jobs alone and is saved nowhere. */
	once?: true;
}

/** A stored model ref or null; a provider never holds a slash, a model id may. */
function parseModel(value: unknown): HarnessModelRef | null {
	const { provider, id } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	return typeof provider === "string" && provider && !provider.includes("/") && typeof id === "string" && id ? { provider, id } : null;
}

export function parseRolePick(value: unknown): SubagentRolePick | null {
	const { model, thinkingLevel } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	const ref = parseModel(model);
	if (!ref) return null;
	if (thinkingLevel !== null && thinkingLevel !== undefined && !isHarnessThinkingLevel(thinkingLevel)) return null;
	return { model: ref, thinkingLevel: isHarnessThinkingLevel(thinkingLevel) ? thinkingLevel : null };
}

const isPayment = (value: unknown): value is RoutePayment => value === "subscription" || value === "api";

function parseRoleChoice(value: unknown): SubagentRoleChoice | null {
	const pick = parseRolePick(value);
	const { accountId, accountLabel, modelLabel, payment, byProvider } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	if (!pick || typeof accountId !== "string" || !accountId || !isPayment(payment)) return null;
	return {
		accountId, ...pick, payment,
		...(typeof accountLabel === "string" ? { accountLabel } : {}),
		...(typeof modelLabel === "string" ? { modelLabel } : {}),
		...(byProvider === true ? { byProvider } : {}),
	};
}

/** Stored accounts by provider; a damaged one reads as not chosen. */
export function parseSubagentAccounts(value: unknown): SubagentAccounts {
	return Object.fromEntries(Object.entries(value && typeof value === "object" ? value : {}).flatMap(([provider, stored]) => {
		const { accountId, accountLabel, payment, pinned } = (stored && typeof stored === "object" ? stored : {}) as Record<string, unknown>;
		if (typeof accountId !== "string" || !accountId || !isPayment(payment)) return [];
		return [[provider, { accountId, payment, ...(typeof accountLabel === "string" ? { accountLabel } : {}), ...(pinned === true ? { pinned } : {}) }]];
	}));
}

/** A role's choice from before accounts were chosen per provider, or one an older dev3 changed since. */
export const isOwnAccountChoice = (choice: SubagentRoleChoice): boolean => !choice.byProvider && choice.accountId !== UNPICKED_ACCOUNT_ID;

/** True when running `choice` on `account` keeps who pays: the account it names on the same payment, or any subscription for Auto. */
export function keepsPayer(choice: SubagentRoleChoice, account: SubagentAccount): boolean {
	if (isAutoAccountId(choice.accountId)) return account.payment === "subscription";
	return choice.accountId === account.accountId && choice.payment === account.payment;
}

/** The account roles saved before agree on for `provider`; `differ` when they do not, null when none says. */
export function carriedAccount(provider: string, shared: SubagentRoleChoices, subscriptions: readonly SubagentAccount[]): SubagentAccount | "differ" | null {
	const own = Object.values(shared).filter((choice): choice is SubagentRoleChoice => !followsChat(choice) && isOwnAccountChoice(choice) && providerFamily(choice.model.provider) === provider);
	if (own.length === 0) return null;
	const pinned = own.find((choice) => !isAutoAccountId(choice.accountId));
	const account = pinned ? { accountId: pinned.accountId, payment: pinned.payment, ...(pinned.accountLabel ? { accountLabel: pinned.accountLabel } : {}) } : subscriptions.length === 1 ? subscriptions[0] : null;
	return account && own.every((choice) => keepsPayer(choice, account)) ? account : "differ";
}

/** Stored choices; a role that is missing or damaged reads as not chosen, and the others stand. */
export function parseRoleChoices(value: unknown): SubagentRoleChoices {
	const stored = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
	const choices: SubagentRoleChoices = {};
	for (const role of SUBAGENT_ROLES) {
		const choice = followsChat(stored[role]) ? stored[role] : parseRoleChoice(stored[role]);
		if (choice) choices[role] = choice;
	}
	return choices;
}

export function withRoleChoice(choices: SubagentRoleChoices, role: HarnessSubagentRole, choice: StoredRole | null): SubagentRoleChoices {
	const { [role]: _old, ...rest } = choices;
	return choice ? { ...rest, [role]: choice } : rest;
}

/** The choice in force for `role` and the layer it comes from. */
export function roleChoice({ shared, chat }: SubagentRoleSettings, role: HarnessSubagentRole): { choice: StoredRole; from: SubagentRoleScope } {
	const own = chat[role];
	return own ? { choice: own, from: "chat" } : { choice: shared[role] ?? defaultRoleChoice(role), from: "shared" };
}
