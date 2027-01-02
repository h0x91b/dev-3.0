/**
 * Who does a subagent's work: turns the role an agent asked for, or the model the user named in that call, into one
 * account, model and effort before the subagent takes a slot. The account is the subscription with the most room, by the
 * task launch's own Auto, or the one the user keeps to. They are asked before an API key pays, and when no subscription
 * can work; the account is checked again when the work starts. Nothing here runs a subagent (`SubagentDesk` does).
 */
import { harnessProviderName, isSubscriptionSignIn, providerFamily } from "../../shared/harness-accounts";
import { isAutoAccountId, UNPICKED_ACCOUNT_ID } from "../../shared/agent-accounts";
import type { HarnessComposerAccount, HarnessModelOption, HarnessModelRef, HarnessPromptImage, HarnessThinkingLevel } from "../../shared/harness-conversation";
import { lighterThan } from "../../shared/lower-class-model";
import {
	type AccountAsk,
	carriedAccount,
	type FollowsChat,
	followsChat,
	chatKeyOf,
	type HarnessSubagentRole,
	isOwnAccountChoice,
	roleChoice,
	type RoutePayment,
	type OwnSubagentRef,
	type RouteProblem,
	type StoredRole,
	type SubagentAccount,
	type SubagentAccountOption,
	type SubagentAccountQuestion,
	type SubagentAccounts,
	type SubagentAsked,
	type SubagentCallChoice,
	type SubagentChatKey,
	type SubagentMoves,
	type SubagentProvider,
	type SubagentRoleChoice,
	type SubagentRoleChoices,
	type SubagentRolePick,
	type SubagentRoleScope,
	type SubagentRoleView,
	type SubagentRoute,
	type SubagentSetupAnswer,
	type SubagentSetupItem,
	type SubagentSetupProblem,
	type UsableModel,
} from "../../shared/harness-subagent-roles";
import type { TaskSubscription } from "../../shared/provider-subscriptions";
import type { SubscriptionRequest, TakenSubscription } from "./chat-subscriptions";
import type { SubagentKindChoice } from "../../shared/harness-subagent-kinds";
import { createLogger } from "../logger";
import type { HarnessProviderFailureKind } from "../../shared/harness-provider-failure";
import type { HarnessAccountWorker } from "./account-worker";
import type { HarnessTurnResult } from "./protocol";
import { findModel, modelChoiceText, type NamedModel } from "./subagent-model-name";

const log = createLogger("subagent-routing");

/** The provider refused the account itself, not this request: another try on it now fails the same way. */
export const ACCOUNT_REFUSALS: ReadonlySet<HarnessProviderFailureKind> = new Set(["sign-in", "access", "usage-limit"]);
/** The same, for an end dev3 could not classify. */
const ACCOUNT_REFUSED = /\b(?:usage limit|quota exceeded|insufficient[_ ]quota|out of budget|billing|40[123]|unauthorized|forbidden|not signed in)\b/i;
/** The account cannot do it, and another account of the same provider may. */
const ACCOUNT_PROBLEMS: ReadonlySet<RouteProblem["code"]> = new Set(["removed", "signed-out", "refused", "limit", "model", "api-key"]);
const RECHECK_MS = 60_000;
/** What passes by itself: worth waiting for though there is nothing to choose. */
const PASSES: ReadonlySet<AccountAsk["code"]> = new Set(["limit", "refused", "auto-limits"]);
/** What no wait mends: only the user can, or another account. */
const GONE: ReadonlySet<AccountAsk["code"]> = new Set(["removed", "signed-out", "model", "api-key"]);

/** What dev3 knows of the limits of an account. */
export interface AccountLimits {
	/** Until when it is out, and whether a spent limit is why; null while it may be asked. */
	out: (accountId: string, provider: string) => { until: number | null; spent: boolean } | null;
	/** `untilMs`: when the provider said it may be asked again; `turnStartedAt`: when the refused turn began. */
	noteRefused: (accountId: string, provider: string, untilMs?: number | null, options?: { turnStartedAt?: number }) => void;
	/** The start it was reserved for did not happen. */
	release: (reservedAs: string) => void;
}

export interface SubagentRoutingDeps {
	accounts: () => Promise<HarnessComposerAccount[]>;
	/** The account's models as the composer lists them. */
	models: (accountId: string) => Promise<HarnessModelOption[]>;
	/** A worker of the account for a turn of `chat` that loads the agent extension set `extensionSet`. */
	worker: (accountId: string, extensionSet: string, chat: string) => Promise<HarnessAccountWorker>;
	shared: () => SubagentRoleChoices;
	saveShared: (change: { [Role in HarnessSubagentRole]?: StoredRole | null }) => Promise<unknown>;
	/** What the user said of each provider's account, as saved. */
	chosenAccounts: () => SubagentAccounts;
	saveAccounts: (change: Record<string, SubagentAccount | null>) => Promise<unknown>;
	limits: AccountLimits;
	/** How often the account a subagent waits for is looked at again; default a minute. */
	recheckMs?: number;
}

/** One chat as the router needs it: its own choices, read and written as they are stored now. */
export interface RoutedChat {
	/** The conversation key: a background chat is its own. */
	id: string;
	projectId?: string;
	/** The one account this chat and all its subagents use at a model's provider. `reserveAs` counts a new choice there. */
	take: (request: SubscriptionRequest, reserveAs: string | null) => Promise<TakenSubscription<unknown>>;
	/** The user's word on that account: it serves the chat and every subagent from now on. */
	bind: (provider: string, account: { accountId: string; label: string; /** It is the one the chat uses already: how it was chosen stays. */ keeps?: true }) => Promise<unknown>;
	/** Whether the task started on this very key as its provider's setting: it then pays for every subagent there unasked. */
	helpersPaid?: (provider: string, accountId: string) => Promise<boolean>;
	/** What its turn runs on, or after it what its next one would, as far as that is on record. Null before any turn. */
	runsOn: () => Promise<{ accountId: string; provider?: string; payment?: RoutePayment } | null>;
	choices: () => Promise<SubagentRoleChoices>;
	saveChoices: (change: SubagentRoleChoices) => Promise<unknown>;
	images: (refs: readonly string[]) => Promise<{ images: HarnessPromptImage[] } | { error: string }>;
	/** What waits for the user changed. */
	setupChanged: (items: SubagentSetupItem[]) => void;
}

type SessionRoute = Pick<SubagentRoute, "accountId" | "model" | "thinkingLevel" | "payment">;

export interface SubagentSpawn {
	fork?: boolean;
	/** What its parent ran on as it called it, for a role that inherits. */
	session?: SessionRoute;
	childId: string;
	label: string;
	role: HarnessSubagentRole;
	/** The user's own subagent it runs as; with a choice of its own, that is its model instead of the role's. */
	own?: OwnSubagentRef & { choice: SubagentKindChoice | null };
	images?: readonly string[];
	/** The model and effort its parent named, for this subagent alone. */
	asked?: SubagentCallChoice;
	/** The route it had when its slot came and that account no longer worked: what it runs stays. `always`: it was taken back since. */
	queued?: SubagentRoute;
	/** The failed subagent this one replaces, once the user pressed Restart on it. */
	replaces?: { id: string; route?: SubagentRoute };
	/** It ended on this paid route, and goes on in its session with a message: a new run, so a key paid once asks again. */
	goesOn?: SubagentRoute;
}

/** `startedAt`: when it began to work, epoch ms. */
export type SubagentFailedEnd = Pick<HarnessTurnResult, "error" | "failure"> & { startedAt?: number };
export type RouteFailure = "cancelled" | "unavailable" | "images";
export type PreparedSubagent = { ok: true; route: SubagentRoute; images: HarnessPromptImage[] } | { ok: false; code: RouteFailure; message: string; problem?: RouteProblem };
/** `routeAgain`: only its account fails it, so the user may name another before it begins. `moved`: its chat uses another account since. `unasked`: the "always" its key was to pay by is taken back. */
export type OpenedRoute = { ok: true; worker: HarnessAccountWorker } | { ok: false; code: "unasked" } | { ok: false; code: "moved" } | { ok: false; code: "unavailable"; message: string; problem: RouteProblem; routeAgain: boolean };

const whoIs = (role: HarnessSubagentRole, own?: OwnSubagentRef) => (own ? `"${own.name}"` : role);

const CANCELLED = (role: string) =>
	`The user cancelled the ${role} setup, so this subagent did not start. Do not start another ${role} until the user writes again: do this part yourself or leave it, and tell the user which. Other subagents are not affected.`;

const STOPPED = { ok: false, code: "cancelled", message: "The subagent was stopped before it started." } as const;

/** `again`: the user settled something it depends on, so its route is looked for anew. `works`: its account can do it again. */
type Outcome = { picked: SubagentRoleChoice; from: SubagentRoute["from"]; moved?: { to: SubagentAccountOption } } | { once: SubagentAccountOption } | "again" | "works" | "cancelled" | "stopped";
interface Waiting {
	id: string;
	label: string;
	settle: (outcome: Outcome) => void;
	/** How its role follows its chat, while that is what is asked about. */
	follows?: FollowsChat;
	session?: SessionRoute;
	role: HarnessSubagentRole;
	/** Whether its account can do it by now, or never will, so it no longer waits for what the card says. */
	over?: () => Promise<boolean>;
	/** Whether what the card says of a key is no longer so: a yes to it is none. */
	untrue?: () => Promise<boolean>;
	/** The models that read images and can do this job. */
	usable?: UsableModel[];
	/** It waits for a limit, so it may start on another model. Never a follow-up, which goes on in a session of its own model. */
	movable?: true;
	/** Where its role's choice is kept, when that choice ran it. */
	keep?: { role: HarnessSubagentRole; scope: SubagentRoleScope };
}
/** Hears that the subagent waits for the user, and why, in words for its parent. */
type Asks = (why: string) => void;
interface Setup extends Omit<SubagentSetupItem, "jobs" | "keeps" | "moves"> {
	moves?: Pick<SubagentMoves, "out">;
	waiting: Waiting[];
	/** What it is about, without what tells it from another open question on the same: a "no" counts for all of it. */
	about: string;
	/** An answer is being checked and saved: a second click finds nothing to do. */
	answering?: true;
}

/** What one subagent is to run, before an account is found for it. */
interface Wanted {
	/** It follows its chat: this account and provider alone. */
	session?: SessionRoute;
	/** As on the route. */
	lighter?: true;
	/** The user agreed to its key before it was queued. */
	paid?: true;
	model: HarnessModelRef;
	modelLabel?: string;
	thinkingLevel: HarnessThinkingLevel | null;
	/** The effort is the role's while the model is not: one the model lacks gives way to its default. */
	effortMayYield?: boolean;
	needsImages: boolean;
	from: SubagentRoute["from"];
	asked?: SubagentAsked[];
	/** The role's stored choice, when its model is the one that runs. */
	choice?: SubagentRoleChoice;
	/** A route it had already, which stands while it works. */
	pinned?: SubagentRoute;
	/** That route was settled for this very start, and its slot came later. */
	queued?: true;
	/** The user picked it for this start. */
	picked?: true;
	/** The one it goes on for was paid by key: that answer was for its start, so another asks unless the user keeps to the account. */
	paidBefore?: true;
	/** It goes on for a failed or ended one, whose subscription is never traded for a key; only a model the user picked for it may ask for one. */
	replaces?: true;
	/** The user restarts a failed one: with nothing to offer they pick who replaces it, rather than wait. */
	restarts?: true;
}

interface OnAccount {
	account: HarnessComposerAccount;
	option: HarnessModelOption;
	payment: RoutePayment;
	thinkingLevel: HarnessThinkingLevel | null;
}
type Settled = { route: SubagentRoute } | { ask: SubagentAccountQuestion } | { problem: RouteProblem };

/** For the agent: what is wrong, never which of the user's accounts. The view names it from the same problem. */
function problemText(problem: RouteProblem): string {
	switch (problem.code) {
		case "removed": return "its account is no longer in dev3";
		case "no-account": return `no account is signed in to ${harnessProviderName(problem.provider)}`;
		case "signed-out": return `its account is signed out of ${harnessProviderName(problem.provider)}`;
		case "model": return `${problem.model} is not available on its account`;
		case "effort": return `${problem.model} has no effort "${problem.effort}" on its account`;
		case "images": return problem.none ? `it would run on ${problem.model}, which takes no images, and no signed-in account has a model that takes images now` : `${problem.model} takes no images`;
		case "no-session": return "it should run on what the chat runs on, and the older dev3 that called it did not record that";
		case "api-key": return `its account now pays for ${problem.model} by API key, and the user chose it on a subscription`;
		case "refused": return "the provider refused its account a short while ago";
		case "limit": return `its account is at its limit${problem.until ? ` until ${new Date(problem.until).toISOString()}` : ""}`;
		case "auto-none": return `Auto found no subscription account that serves ${problem.model}`;
		case "auto-limits": return `every subscription account that serves ${problem.model} is at its limit`;
		case "auto-excluded": return `the user keeps every subscription that serves ${problem.model} out of Auto`;
		case "auto-no-data": return `Auto could not read the usage of the accounts that serve ${problem.model}`;
		case "failed": return "its account could not be checked";
	}
}

/** Refused where the user picks: the view says it in their language. */
export class RolePickError extends Error {
	constructor(readonly problem: RouteProblem) {
		super(problemText(problem));
		this.name = "RolePickError";
	}
}

const modelRefName = (model: HarnessModelRef) => `${model.provider}/${model.id}`;
const familyOf = (model: HarnessModelRef) => providerFamily(model.provider);
const paymentOf = (account: HarnessComposerAccount, provider: string): RoutePayment | null => {
	const signIn = account.signIns?.find((each) => each.provider === provider);
	return signIn ? (isSubscriptionSignIn(provider, signIn.type) ? "subscription" : "api") : null;
};
const pickOf = ({ model, thinkingLevel }: SubagentRolePick): SubagentRolePick => ({ model, thinkingLevel });
const list = (options: readonly HarnessModelOption[]) => options.map(modelChoiceText).join(", ");

export class SubagentRouting {
	private readonly setups = new Map<string, { chat: RoutedChat; items: Setup[] }>();
	/** Items the user cancelled, by chat: not asked about again until the user writes or chooses. */
	private readonly declined = new Map<string, Set<string>>();
	/** The model each job may pay for by its chat's key, by job id: one sent back to wait is not asked twice for it. A saved "always" is read anew. */
	private readonly agreed = new Map<string, string>();
	/** Numbers the cards open beside another on the same, so no two share a key. */
	private cards = 0;
	private rechecks?: ReturnType<typeof setInterval>;

	constructor(private readonly deps: SubagentRoutingDeps) {}

	async settings(chat: Pick<RoutedChat, "choices">): Promise<SubagentRoleView> {
		return { shared: this.deps.shared(), chat: await chat.choices(), providers: await this.providers(), chatKeys: await this.chatKeys() };
	}

	/**
	 * What a call's own model and effort mean, before anything starts: a name that fits no model, or several, or a model
	 * that cannot do the role comes back as words for the agent, with the choices it has.
	 */
	async named(chat: Pick<RoutedChat, "choices">, call: { role: HarnessSubagentRole; own?: { choice: SubagentKindChoice | null }; model?: string; effort?: HarnessThinkingLevel; session?: SessionRoute }): Promise<{ ok: true; asked?: SubagentCallChoice } | { ok: false; error: string }> {
		const { role, model: name, effort } = call;
		if (!name && !effort) return { ok: true };
		const needsImages = role === "vision";
		const models = await this.namedModels();
		let option: HarnessModelOption | undefined;
		if (name) {
			const found = findModel(name, models);
			const shown = name.slice(0, 80);
			if (!found.ok) {
				if (!found.close.length) return { ok: false, error: "not started: dev3 could not read the models of any signed-in account" };
				return { ok: false, error: `not started: ${found.why === "ambiguous" ? `"${shown}" fits several models` : `no model "${shown}" on the user's accounts`}. Close choices: ${list(found.close)}. Name one of them only if it is what the user meant, else ask them.` };
			}
			option = found.model.option;
			if (needsImages && !option.images) return { ok: false, error: `not started: ${modelChoiceText(option)} takes no images. Models that do: ${list(models.flatMap((each) => (each.option.images ? [each.option] : [])).slice(0, 8)) || "none"}.` };
		} else {
			const selected = call.own?.choice ?? roleChoice({ shared: this.deps.shared(), chat: await chat.choices() }, role).choice;
			const { session } = call;
			const chosen = followsChat(selected) ? undefined : selected?.model;
			const unread = (error: unknown): HarnessModelOption[] => {
				log.warn("Could not read the models of the session's account", { role, error: String(error) });
				return [];
			};
			const offered = followsChat(selected) && session ? await this.deps.models(session.accountId).catch(unread) : [];
			const runs = session && (selected === "lower" ? lighterThan(session, offered) : session).model;
			option = followsChat(selected) ? offered.find((each) => each.id === runs?.id && each.provider === runs.provider) : chosen && models.find((each) => each.option.id === chosen.id && familyOf(each.option) === familyOf(chosen))?.option;
			// The user picks one that reads images first, of those with the effort.
			if (followsChat(selected) && needsImages && option && !option.images) {
				const blind = option;
				option = undefined;
				if (effort && !(await this.usableForImages(effort)).length && (await this.usableForImages()).length) return { ok: false, error: `not started: ${modelChoiceText(blind)} takes no images, and no model that does has effort "${effort}" on the user's accounts. Leave the effort out, and the user is asked which model Vision uses.` };
			}
		}
		if (effort && option && !option.thinkingLevels?.includes(effort)) return { ok: false, error: `not started: ${modelChoiceText(option)} has no effort "${effort}". It has: ${option.thinkingLevels?.join(", ") || "none to choose"}.` };
		return { ok: true, asked: { ...(name && option ? { model: { provider: option.provider, id: option.id }, modelLabel: option.name } : {}), ...(effort ? { thinkingLevel: effort } : {}) } };
	}

	/** Before a slot is taken. Waits while the user is asked, which `asks` hears; `signal` ends that wait. Never throws. */
	async prepare(chat: RoutedChat, spawn: SubagentSpawn, signal?: AbortSignal, asks?: Asks): Promise<PreparedSubagent> {
		try {
			if (spawn.images?.length && spawn.role !== "vision") return { ok: false, code: "images", message: `Only role "vision" takes chat images; ${spawn.role} got ${spawn.images.length}` };
			const loaded = await chat.images(spawn.images ?? []);
			if ("error" in loaded) return { ok: false, code: "images", message: loaded.error };
			let wanted: Wanted | null = null;
			let once: SubagentAccountOption | undefined;
			let settledByUser = false;
			let open = false;
			let replaced = false;
			const tell: Asks = (why) => {
				open = true;
				asks?.(why);
			};
			const reserveAs = `subagent:${spawn.childId}`;
			for (;;) {
				if (!wanted) {
					const next = await this.wanted(chat, spawn, signal, tell);
					if (next === "cancelled") return { ok: false, code: "cancelled", message: CANCELLED(whoIs(spawn.role, spawn.own)) };
					if (next === "stopped") return STOPPED;
					if ("problem" in next) return this.unavailable(whoIs(spawn.role, spawn.own), next.problem);
					// A yes to a key was for the model it would have run then.
					if (!next.session || !this.mayPay(spawn, next.model)) once = undefined;
					wanted = { ...next, ...(spawn.replaces || spawn.goesOn ? { replaces: true as const } : {}), ...(spawn.replaces ? { restarts: true as const } : {}) };
				}
				// One that comes back for another account gives up what it held on the last.
				this.deps.limits.release(reserveAs);
				const settled = await this.settle(chat, wanted, { once, reserveAs, settledByUser });
				if (signal?.aborted) {
					this.deps.limits.release(reserveAs);
					return STOPPED;
				}
				if ("route" in settled) return { ok: true, route: settled.route, images: loaded.images };
				const keyed = "ask" in settled && settled.ask.why.code === "key" && wanted.session;
				const about = "ask" in settled ? { key: keyed ? `${chatKeyOf(settled.ask.provider, keyed.accountId)}:${hasMoved(settled.ask) ? "left" : settled.ask.why.code}` : `account:${settled.ask.provider}`, role: spawn.role, account: settled.ask, ...(settled.ask.waits ? { moves: { out: await this.out() } } : {}) }
					: spawn.replaces && !wanted.picked ? await this.attempt(chat, spawn, spawn.replaces.id, settled.problem) : null;
				if (!about) return this.unavailable(whoIs(spawn.role, spawn.own), (settled as { problem: RouteProblem }).problem);
				const problem = "ask" in settled ? settled.ask.why : settled.problem;
				const asked = wanted;
				const byUser = settledByUser;
				const paid = asked.session ? once : undefined;
				/** Its role was given another choice since. */
				const moved = async () => !spawn.fork && !!asked.session && followsChat(asked.from) && !asked.replaces && (await this.choiceOf(chat, spawn.role)).choice !== asked.from;
				const over = "ask" in settled ? async () => {
					if (await moved()) return true;
					const now = await this.settle(chat, asked, { once: paid, settledByUser: byUser });
					return !("ask" in now) || hasMoved(now.ask) !== hasMoved(settled.ask) || (settled.ask.waits && (!now.ask.waits || GONE.has(now.ask.why.code)));
				} : undefined;
				const untrue = problem.code !== "key" ? undefined : problem.session ? over : () => this.subscriptionHas(asked);
				const keep = about.moves || about.replaces ? await this.keepable(chat, spawn) : undefined;
				// No question about what it no longer runs on.
				if (await moved()) {
					wanted = null;
					continue;
				}
				const answer = await this.ask(chat, about, spawn, signal, { asks: tell, over, untrue, keep, ...(asked.session && !asked.replaces && followsChat(asked.from) ? { follows: asked.from } : {}), asked: open, replaced, why: problem.code === "conflict" ? "the user once picked another account for subagents than the one this chat uses, and has not said which of the two goes on" : problem.code === "key" ? (problem.moved ? "it would run on an API key this chat no longer uses, and the user has not said whether that may pay" : problem.session ? "this chat pays with an API key, and the user has not said whether it may too" : "only an API key could pay for it") : problemText(problem) });
				if (answer === "again") settledByUser = true;
				replaced = answer === "works";
				const outcome = answer === "works" ? "again" : answer;
				if (outcome === "cancelled") return { ok: false, code: "cancelled", message: CANCELLED(whoIs(spawn.role, spawn.own)) };
				if (outcome === "stopped") return STOPPED;
				if (outcome !== "again" || !asked.session) once = undefined;
				// Who pays was settled anew: a key this chat used there is no longer what it follows.
				if (outcome === "again" && asked.session && !followsChat(asked.from) && !asked.replaces) wanted = null;
				if (outcome === "again") wanted = wanted?.picked ? wanted : null;
				else if ("once" in outcome) {
					once = outcome.once;
					if (asked.session) this.agreed.set(spawn.childId, modelRefName(asked.model));
				} else {
					// Moved on the card, it takes the effort picked there, not the one its call named for another model.
					const { moved: move } = outcome;
					once = move?.to;
					wanted = { ...this.fromChoice(outcome.picked, outcome.from, move ? { ...spawn, asked: undefined } : spawn), picked: true, ...(spawn.replaces ? { replaces: true as const } : {}) };
				}
			}
		} catch (error) {
			log.warn("Could not route a subagent", { role: spawn.role, error: String(error) });
			return this.unavailable(whoIs(spawn.role, spawn.own), { code: "failed" });
		}
	}

	/** Whether the route of a finished subagent still works, before it goes on. Never asks the user: `prepare` does, for a paid one. */
	async check(route: SubagentRoute, role: HarnessSubagentRole): Promise<{ ok: true } | { ok: false; error: string }> {
		try {
			const found = await this.on(route.accountId, { ...route, needsImages: role === "vision" }, route.payment, { sameName: true });
			return "problem" in found ? { ok: false, error: problemText(found.problem) } : { ok: true };
		} catch (error) {
			log.warn("Could not check a subagent's account", { role, error: String(error) });
			return { ok: false, error: problemText({ code: "failed" }) };
		}
	}

	/** When its slot is free: the account may have been signed out, removed or used up while it waited. Never another account. */
	async open(route: SubagentRoute, role: HarnessSubagentRole, extensionSet: string, chat: string, own?: OwnSubagentRef, helpersPaid?: RoutedChat["helpersPaid"]): Promise<OpenedRoute> {
		try {
			const found = await this.on(route.accountId, { ...route, needsImages: role === "vision" }, route.payment, { sameName: true });
			if ("problem" in found) return { ...this.unavailable(whoIs(role, own), found.problem), routeAgain: (followsChat(route.from) ? PASSES : ACCOUNT_PROBLEMS).has(found.problem.code) };
			const worker = await this.deps.worker(route.accountId, extensionSet, chat);
			// Last of all, so an "always" taken back while the worker started counts too.
			if (route.always && !this.alwaysPays(familyOf(route.model), route.accountId) && !(await helpersPaid?.(familyOf(route.model), route.accountId))) return { ok: false, code: "unasked" };
			return { ok: true, worker };
		} catch (error) {
			log.warn("Could not open a subagent's account", { role, error: String(error) });
			return { ...this.unavailable(whoIs(role, own), { code: "failed" }), routeAgain: false };
		}
	}

	/** A subagent failed: a refusal of the account itself keeps other subagents and a restart away from it for a while. */
	failed(route: SubagentRoute, { failure, error, startedAt }: SubagentFailedEnd): void {
		// The user signs in to AWS outside the account, which would not lift the refusal; the next request finds out by itself.
		if (failure?.session === "aws-sso") return;
		if (failure ? ACCOUNT_REFUSALS.has(failure.kind) : ACCOUNT_REFUSED.test(error ?? "")) this.deps.limits.noteRefused(route.accountId, route.model.provider, failure?.retryAt ? Date.parse(failure.retryAt) : null, { turnStartedAt: startedAt });
	}

	spent({ accountId, model }: SubagentRoute): boolean {
		return !!this.deps.limits.out(accountId, model.provider);
	}

	/** The user wrote in the chat: what they cancelled may be asked about again. */
	userSpoke(chatId: string): void {
		this.declined.delete(chatId);
	}

	setup(chatId: string): SubagentSetupItem[] {
		return (this.setups.get(chatId)?.items ?? []).map(({ waiting, about: _about, answering: _answering, moves, ...item }) => {
			const keeps = keepsOf(waiting);
			const movable = moves ? waiting.filter((each) => each.movable) : [];
			return { ...item, jobs: waiting.map(({ id, label }) => ({ id, label })), ...(moves && movable.length ? { moves: { ...moves, jobs: movable.map(({ id }) => id), ...(readsImages(movable) ? { images: true as const } : {}) } } : {}), ...(keeps ? { keeps } : {}) };
		});
	}

	/**
	 * The user's answers to the sheet, each on its own: a cancelled item ends only its jobs. `scope` says where a role's
	 * choice is kept; an account is kept for every chat, and what is picked for one start nowhere. Every answer is checked
	 * before any is saved: with a problem in one, nothing changes and the sheet stays.
	 */
	async answer(chatId: string, answers: readonly SubagentSetupAnswer[], scope: SubagentRoleScope): Promise<{ problems: Record<string, SubagentSetupProblem> }> {
		const entry = this.setups.get(chatId);
		if (!entry) return { problems: {} };
		const open = answers.flatMap((answer) => {
			const item = entry.items.find((each) => each.key === answer.key && !each.answering);
			return item ? [{ item, answer }] : [];
			// A yes to a key last: checking a model may take a while, in which the chat could leave that key.
		}).sort((a, b) => Number(!!a.item.account && !a.answer.pick) - Number(!!b.item.account && !b.answer.pick));
		const held = new Set(open.map(({ item }) => item));
		for (const item of held) item.answering = true;
		try {
			const outcomes: { item: Setup; outcome: Outcome; only?: Waiting[] }[] = [];
			const problems: Record<string, SubagentSetupProblem> = {};
			const accounts: SubagentAccounts = {};
			const bound: { provider: string; option: SubagentAccountOption; keeps?: true }[] = [];
			const kept: Record<SubagentRoleScope, SubagentRoleChoices> = { shared: {}, chat: {} };
			for (const { item, answer } of open) {
				const { pick, accountId, once } = answer;
				const seen = answer.jobs ? item.waiting.filter(({ id }) => answer.jobs?.includes(id)) : [...item.waiting];
				const { keep } = answer;
				const keepFor = (choice: SubagentRoleChoice) => {
					if (keep) for (const role of keepsOf(seen)?.roles ?? []) kept[keep][role] = choice;
				};
				if (item.account ? !accountId && !pick : !pick) {
					outcomes.push({ item, outcome: "cancelled" });
				} else if (item.account && pick) {
					if (!item.moves || !accountId) throw new Error("Only a subagent that waits for a limit moves, to a model on an account");
					const movable = seen.filter((each) => each.movable);
					const moved = await this.move(movable, pick, { ...answer, accountId });
					if ("problem" in moved) {
						problems[item.key] = moved.problem;
						continue;
					}
					if (moved.kept) keepFor(moved.kept);
					if (moved.to.payment === "subscription") bound.push({ provider: familyOf(moved.picked.model), option: moved.to });
					outcomes.push({ item, only: movable, outcome: { picked: moved.picked, from: "attempt", moved } });
				} else if (item.account) {
					const option = item.account.options.find((each) => each.accountId === accountId);
					if (!option) {
						problems[item.key] = { code: "removed" };
						continue;
					}
					// A yes to what is no longer true is none: its jobs look again, and ask anew.
					const { why } = item.account;
					if ((await Promise.all(item.waiting.map((each) => each.untrue?.()))).some(Boolean)) {
						outcomes.push({ item, outcome: "works" });
						continue;
					}
					// A subscription is the whole chat's, so it is never one job's alone.
					if (option.payment === "subscription") {
						bound.push({ provider: item.account.provider, option, ...(why.code === "conflict" && why.accountId === option.accountId ? { keeps: true as const } : {}) });
						outcomes.push({ item, outcome: "again" });
						continue;
					}
					// The chat's own key: agreed to for roles that follow a chat, never for the provider's other subagents.
					const lasts = why.code === "key" && !why.named && !once;
					if (lasts) accounts["session" in why ? chatKeyOf(item.account.provider, option.accountId) : item.account.provider] = pinOf(option);
					outcomes.push({ item, outcome: lasts ? "again" : { once: option } });
				} else {
					try {
						const choice = await this.choiceFrom(pick as SubagentRolePick, item.role);
						if (item.replaces) keepFor(choice);
						else kept[scope][item.role] = choice;
						outcomes.push({ item, outcome: { picked: choice, from: item.replaces ? (keep ?? "attempt") : scope } });
					} catch (error) {
						if (!(error instanceof RolePickError)) throw error;
						problems[item.key] = error.problem;
					}
				}
			}
			if (Object.keys(problems).length > 0) return { problems };
			if (Object.keys(accounts).length > 0) await this.keepAccounts(accounts, entry.chat);
			for (const { provider, option: { accountId, label }, keeps } of bound) await entry.chat.bind(provider, { accountId, label, ...(keeps ? { keeps } : {}) });
			const saved = [...new Set(Object.values(kept).flatMap((choices) => Object.keys(choices) as HarnessSubagentRole[]))];
			const forAll = Object.keys(kept.shared).length > 0;
			if (forAll) await this.keepShared(kept.shared);
			// A chat with a word of its own on the role would go on by that, and ask again.
			const own = forAll ? await entry.chat.choices() : {};
			const here = { ...Object.fromEntries(Object.entries(kept.shared).filter(([role]) => own[role as HarnessSubagentRole])), ...kept.chat };
			if (Object.keys(here).length > 0) await entry.chat.saveChoices(here);
			for (const { item, outcome, only } of outcomes) {
				if (outcome === "cancelled" && !item.replaces) this.declined.set(chatId, (this.declined.get(chatId) ?? new Set()).add(item.about));
				// A "no" said earlier to that provider is not about what the user moves there now.
				if (typeof outcome === "object" && "moved" in outcome) this.declined.get(chatId)?.delete(`account:${familyOf(outcome.picked.model)}`);
				this.close(entry, item, outcome, only);
				// What is left on the card waits on, and hears of a role or account like any other.
				delete item.answering;
				held.delete(item);
			}
			this.accountsChosen(Object.keys(accounts));
			for (const { provider } of bound) this.accountsChosen([provider], chatId);
			// Another chat may be asking the same, or a job of this one that came while the answer was saved.
			if (saved.length > 0) await this.roleChosen(forAll ? null : chatId).catch((error) => log.warn("Could not tell waiting subagents of a role's model", { error: String(error) }));
			return { problems };
		} finally {
			for (const item of held) delete item.answering;
			this.changed(entry);
		}
	}

	/** A model for what waits for a limit, on the account named for this start; checked with its limits, as nothing asks again after it. */
	private async move(waiting: readonly Waiting[], pick: SubagentRolePick, { accountId, payment = "subscription", keep }: SubagentSetupAnswer & { accountId: string }): Promise<{ picked: SubagentRoleChoice; kept?: SubagentRoleChoice; to: SubagentAccountOption } | { problem: SubagentSetupProblem }> {
		const needsImages = readsImages(waiting);
		const found = await this.on(accountId, { ...pick, needsImages }, payment);
		if ("problem" in found) return found;
		try {
			// What is kept follows the accounts of the settings; this start stays on what the user picked.
			const kept = keep ? await this.choiceFrom(pick, needsImages ? "vision" : "worker") : undefined;
			const picked = { accountId: UNPICKED_ACCOUNT_ID, ...pickOf(pick), modelLabel: found.option.name, payment: found.payment, byProvider: true as const };
			return { picked, ...(kept ? { kept } : {}), to: { accountId: found.account.id, label: found.account.label, payment: found.payment } };
		} catch (error) {
			if (error instanceof RolePickError) return { problem: { ...error.problem, keeping: true } };
			throw error;
		}
	}

	/** Every account that cannot take a provider's work now. */
	private async out(): Promise<SubagentMoves["out"]> {
		return (await this.deps.accounts()).flatMap(({ id, signIns = [] }) => signIns.flatMap(({ provider }) => (this.deps.limits.out(id, provider) ? [{ accountId: id, provider }] : [])));
	}

	/** Nowhere for a model its call named or the user's own subagent brings: no role's choice is behind it. */
	private async keepable(chat: RoutedChat, { own, asked, role, queued, replaces, goesOn }: SubagentSpawn): Promise<Waiting["keep"]> {
		if (goesOn || own?.choice || asked?.model || (queued ?? replaces?.route)?.from === "call") return undefined;
		return { role, scope: (await chat.choices())[role] ? "chat" : "shared" };
	}

	/** Saves a role for every chat, or clears it, and starts what waited for it. */
	async setSharedRole(role: HarnessSubagentRole, choice: StoredRole | null): Promise<void> {
		await this.keepShared({ [role]: choice });
		await this.roleChosen(null);
	}

	/** The user moved the chat itself to another account: what waited for the old one looks again. */
	chatMoved(chatId: string, provider: string): void {
		this.accountsChosen([providerFamily(provider)], chatId);
	}

	/** Takes back an "always" for a chat's own key: subagents that follow a chat on it ask again. */
	async forgetChatKey(provider: string, accountId: string): Promise<void> {
		await this.deps.saveAccounts({ [chatKeyOf(provider, accountId)]: null });
	}

	/** The user changed who does a role: subagents waiting for that role, or for the account of its chat, take it. */
	async roleChosen(chatId: string | null): Promise<void> {
		for (const [id, entry] of [...this.setups]) {
			if (chatId !== null && id !== chatId) continue;
			const chat = await entry.chat.choices().catch((error) => log.warn("Could not read a chat's subagent roles", { chat: id.slice(0, 8), error: String(error) }));
			// Its cards stay, and look again by themselves.
			if (!chat) continue;
			const settings = { shared: this.deps.shared(), chat };
			for (const item of [...entry.items]) if (!item.answering && item.waiting.some((each) => each.follows && roleChoice(settings, each.role).choice !== each.follows)) this.close(entry, item, "again");
			for (const { keep } of entry.items.flatMap((item) => item.waiting)) if (keep) keep.scope = chat[keep.role] ? "chat" : "shared";
			this.changed(entry);
		}
		if (chatId !== null) this.declined.delete(chatId);
		else this.declined.clear();
	}

	/**
	 * Turns a view's pick into what is stored; throws words for the view when it cannot do the role's work. `before`: the
	 * role's choice so far, whose payer an older dev3 goes by.
	 */
	async choiceFrom(pick: SubagentRolePick, role: HarnessSubagentRole, before?: SubagentRoleChoice): Promise<SubagentRoleChoice> {
		const provider = familyOf(pick.model);
		const wanted = { ...pick, needsImages: role === "vision" };
		const pin = this.pin(provider, before);
		if (pin && !(await this.holders(provider)).some((holder) => holder.payment === "subscription")) {
			const found = await this.on(pin.accountId, wanted, pin.payment, { limits: false });
			if ("problem" in found) throw new RolePickError(found.problem);
			return { accountId: pin.accountId, accountLabel: found.account.label, ...pickOf(pick), model: { provider: found.option.provider, id: found.option.id }, modelLabel: found.option.name, payment: found.payment, byProvider: true };
		}
		const holders = await this.holders(provider);
		const found = await Promise.all(holders.map((holder) => this.on(holder.accountId, wanted, null, { limits: false })));
		const all = found.filter((each): each is OnAccount => !("problem" in each));
		const able = all.find((each) => each.payment === "subscription") ?? all[0];
		if (!able) throw new RolePickError(found.flatMap((each) => ("problem" in each ? [each.problem] : []))[0] ?? { code: "no-account", provider });
		const own = before && isOwnAccountChoice(before) && familyOf(before.model) === provider ? before : null;
		return {
			...(own ? { accountId: own.accountId, payment: own.payment, ...(own.accountLabel ? { accountLabel: own.accountLabel } : {}) } : { accountId: UNPICKED_ACCOUNT_ID, payment: able.payment, byProvider: true as const }),
			...pickOf(pick), modelLabel: able.option.name,
		};
	}

	private unavailable(who: string, problem: RouteProblem): { ok: false; code: "unavailable"; message: string; problem: RouteProblem } {
		return {
			ok: false,
			code: "unavailable",
			problem,
			message: `No ${who} could run: ${problemText(problem)}. dev3 did not move the work to another account. ${
				problem.code === "no-session" ? "Start it again if its work is still needed."
				: problem.code === "images" && problem.none ? "Tell the user: they can sign in to an account with such a model, or change this chat's. Start it again after that."
				: `Do this part yourself, or tell the user so they can change the model or account of ${who}.`
			}`,
		};
	}

	/** The signed-in accounts of a provider, and how each pays there: by subscription when it has one. */
	private async holders(provider: string): Promise<SubagentAccountOption[]> {
		return (await this.deps.accounts()).flatMap((account) => {
			const paid = account.signedIn ? (account.signIns ?? []).filter((signIn) => providerFamily(signIn.provider) === provider) : [];
			return paid.length ? [{ accountId: account.id, label: account.label, payment: paid.some((signIn) => isSubscriptionSignIn(signIn.provider, signIn.type)) ? "subscription" as const : "api" as const }] : [];
		});
	}

	/** The API key the user agreed to for a provider's subagents, also where only the roles saved before accounts were chosen per provider say so. */
	private pin(provider: string, choice?: SubagentRoleChoice): SubagentAccount | null {
		const saved = this.deps.chosenAccounts()[provider];
		if (saved) return !isAutoAccountId(saved.accountId) && saved.payment === "api" ? saved : null;
		const own = choice && isOwnAccountChoice(choice) && !isAutoAccountId(choice.accountId) && familyOf(choice.model) === provider ? choice : null;
		if (own) return own.payment === "api" ? { accountId: own.accountId, payment: "api", ...(own.accountLabel ? { accountLabel: own.accountLabel } : {}) } : null;
		const carried = carriedAccount(provider, this.deps.shared(), []);
		return carried && carried !== "differ" && carried.payment === "api" ? carried : null;
	}

	/** The subscription once picked for subagents alone, while it still is one and is not the chat's. */
	private async earlierPick(provider: string, accountId: string): Promise<SubagentAccountOption | null> {
		const saved = this.deps.chosenAccounts()[provider];
		if (!saved?.pinned || saved.payment !== "subscription" || saved.accountId === accountId) return null;
		return (await this.holders(provider)).find((holder) => holder.accountId === saved.accountId && holder.payment === "subscription") ?? null;
	}

	/** Whether the chat went on to another account, provider or payment since it ran on `session`. */
	private async hasLeft(chat: RoutedChat, session: SessionRoute): Promise<boolean> {
		const now = await chat.runsOn();
		return !!now && (now.accountId !== session.accountId || (!!now.provider && providerFamily(now.provider) !== familyOf(session.model)) || (!!now.payment && now.payment !== session.payment));
	}

	/** Whether a subscription has the model, also one at its limit or kept out of Auto: then it is not only a key that can pay. */
	private async subscriptionHas(wanted: Wanted): Promise<boolean> {
		const found = await Promise.all((await this.holders(familyOf(wanted.model))).map((holder) => this.on(holder.accountId, wanted, null, { limits: false })));
		return found.some((each) => !("problem" in each) && each.payment === "subscription");
	}

	/** Whether the user said "always" to this key for subagents that follow a chat on it, or for all of the provider's. */
	private alwaysPays(provider: string, accountId: string): boolean {
		return [this.pin(provider), this.deps.chosenAccounts()[chatKeyOf(provider, accountId)]].some((each) => each?.accountId === accountId && each.payment === "api");
	}

	/** Providers with an account to choose: several of them, one that is paid and so never Auto's, or a kept one that is gone or pays another way now. */
	private async providers(): Promise<SubagentProvider[]> {
		const accounts = await this.deps.accounts();
		const families = [...new Set(accounts.flatMap((account) => (account.signedIn ? (account.signIns ?? []).map((signIn) => providerFamily(signIn.provider)) : [])))];
		return (await Promise.all(families.map(async (provider): Promise<SubagentProvider[]> => {
			const options = await this.holders(provider);
			const pin = this.pin(provider);
			const stands = pin && options.some((option) => option.accountId === pin.accountId && option.payment === pin.payment);
			if (options.length < 2 && options[0]?.payment !== "api" && (!pin || stands)) return [];
			return [{ provider, options, chosen: pin ? (stands ? pin.accountId : "") : null }];
		}))).flat();
	}

	/** The keys "always" was said to for subagents that follow their chat, and that still pay there. */
	private async chatKeys(): Promise<SubagentChatKey[]> {
		const kept = this.deps.chosenAccounts();
		return (await this.deps.accounts()).flatMap(({ id, label, signIns = [] }) => [...new Set(signIns.flatMap((signIn) => (isSubscriptionSignIn(signIn.provider, signIn.type) ? [] : [providerFamily(signIn.provider)])))].flatMap((provider) => (kept[chatKeyOf(provider, id)] ? [{ provider, accountId: id, label }] : [])));
	}

	private async choiceOf(chat: Pick<RoutedChat, "choices">, role: HarnessSubagentRole) {
		return roleChoice({ shared: this.deps.shared(), chat: await chat.choices() }, role);
	}

	/** Every model the signed-in accounts serve now. */
	private async namedModels(): Promise<NamedModel[]> {
		return (await this.served()).map(({ option, payment, accountId }) => ({ option, payment, chosen: this.pin(familyOf(option))?.accountId === accountId }));
	}

	private async served(): Promise<{ option: HarnessModelOption; payment: RoutePayment; accountId: string }[]> {
		const accounts = (await this.deps.accounts()).filter((account) => account.signedIn);
		const lists = await Promise.all(accounts.map(async (account) => {
			const options = await this.deps.models(account.id).catch(() => []);
			return options.flatMap((option) => {
				const payment = option.unlisted ? null : paymentOf(account, option.provider);
				return payment ? [{ option, payment, accountId: account.id }] : [];
			});
		}));
		return lists.flat();
	}

	/** Models that read images and that an account subagents may use can run now: one per provider first, subscriptions before keys. */
	private async usableForImages(effort?: HarnessThinkingLevel): Promise<UsableModel[]> {
		const able = (await this.served()).filter(({ option, accountId }) => option.images && (!effort || option.thinkingLevels?.includes(effort)) && !this.deps.limits.out(accountId, option.provider)).sort((a, b) => Number(a.payment === "api") - Number(b.payment === "api") || Number(!!b.option.isDefault) - Number(!!a.option.isDefault));
		const leads = able.filter((each, i) => able.findIndex((other) => familyOf(other.option) === familyOf(each.option)) === i);
		const models = new Map<string, UsableModel>();
		for (const { option: { provider, id, name }, payment } of [...leads, ...able]) {
			const key = `${providerFamily(provider)}/${id}`;
			if (!models.has(key)) models.set(key, { model: { provider, id }, name, ...(payment === "api" ? { paid: true as const } : {}) });
		}
		return [...models.values()];
	}

	/** What the user is asked when the model a role follows its chat to reads no images; null when it does, or its account has another problem. */
	private async blind(session: SessionRoute, from: FollowsChat, effort?: HarnessThinkingLevel): Promise<NonNullable<Setup["images"]> | null> {
		const found = await this.on(session.accountId, { ...session, needsImages: true, from }, session.payment, { limits: false });
		return "problem" in found && found.problem.code === "images" ? { model: found.problem.model, usable: await this.usableForImages(effort) } : null;
	}

	private mayPay({ childId }: SubagentSpawn, model: HarnessModelRef): boolean {
		return this.agreed.get(childId) === modelRefName(model);
	}

	private fromChoice(choice: SubagentRoleChoice, from: SubagentRoute["from"], { role, asked }: SubagentSpawn): Wanted {
		return {
			model: choice.model, ...(choice.modelLabel ? { modelLabel: choice.modelLabel } : {}), thinkingLevel: asked?.thinkingLevel ?? choice.thinkingLevel, needsImages: role === "vision", from, choice,
			...(asked?.thinkingLevel ? { asked: ["effort" as const] } : {}),
		};
	}

	/** What the subagent is to run: the model its call names, the route it had, or its role's choice: a model, or one that follows its chat's. */
	private async wanted(chat: RoutedChat, spawn: SubagentSpawn, signal?: AbortSignal, asks?: Asks): Promise<Wanted | { problem: RouteProblem } | "cancelled" | "stopped"> {
		const { asked, own, role, replaces, goesOn } = spawn;
		const needsImages = role === "vision";
		if (spawn.fork) {
			const session = spawn.goesOn ?? spawn.session;
			if (!session) return { problem: { code: "no-session" } };
			return { session, model: session.model, thinkingLevel: session.thinkingLevel, needsImages: false, from: "inherit", replaces: true, ...(this.mayPay(spawn, session.model) ? { paid: true as const } : {}) };
		}
		const found = await this.choiceOf(chat, role);
		// One that followed its chat into a limit follows a role changed meanwhile; a Restart keeps what it had.
		const queued = followsChat(spawn.queued?.from) && !replaces && found.choice !== spawn.queued.from ? undefined : spawn.queued;
		const pinned = queued ?? goesOn ?? (asked?.model ? undefined : replaces?.route);
		if (pinned) {
			const effort = queued ? undefined : asked?.thinkingLevel;
			const also = [...new Set([...(pinned.asked ?? []), ...(effort ? ["effort" as const] : [])])];
			const paidBefore = !queued && pinned.payment === "api";
			// The role ran it, so a key saved with that role still pays. A "this time" answer or the user's own subagent has another origin.
			const saved = paidBefore && !followsChat(found.choice) && found.from === pinned.from && modelRefName(found.choice.model) === modelRefName(pinned.model) ? found.choice : null;
			return { ...(followsChat(pinned.from) ? { session: pinned, ...(pinned.lighter ? { lighter: true as const } : {}), ...(queued && this.mayPay(spawn, pinned.model) ? { paid: true as const } : {}) } : {}), model: pinned.model, ...(pinned.modelLabel ? { modelLabel: pinned.modelLabel } : {}), thinkingLevel: effort ?? pinned.thinkingLevel, needsImages, from: pinned.from, pinned, ...(queued ? { queued: true as const } : {}), ...(paidBefore ? { paidBefore } : {}), ...(saved ? { choice: saved } : {}), ...(also.length ? { asked: also } : {}) };
		}
		const kept = own?.choice;
		const { choice } = found;
		if (asked?.model) {
			const effort = asked.thinkingLevel;
			return {
				model: asked.model, ...(asked.modelLabel ? { modelLabel: asked.modelLabel } : {}), thinkingLevel: effort ?? (kept ?? (followsChat(choice) ? null : choice))?.thinkingLevel ?? null, needsImages, from: "call",
				...(effort ? {} : { effortMayYield: true }), asked: ["model", ...(effort ? ["effort" as const] : [])],
			};
		}
		if (kept) {
			const effort = asked?.thinkingLevel;
			return { model: kept.model, ...(kept.modelLabel ? { modelLabel: kept.modelLabel } : {}), thinkingLevel: effort ?? kept.thinkingLevel, needsImages, from: "own", ...(effort ? { asked: ["effort" as const] } : {}) };
		}
		if (!followsChat(choice)) return this.fromChoice(choice, found.from, spawn);
		if (!spawn.session) return { problem: { code: "no-session" } };
		const { accountId } = spawn.session;
		// Removed or signed out, it has no list to read: `on` says which.
		const steps = choice === "lower" && (await this.deps.accounts()).some((each) => each.id === accountId && each.signedIn);
		const session = steps ? lighterThan(spawn.session, await this.deps.models(accountId)) : spawn.session;
		const lighter = session === spawn.session ? {} : { lighter: true as const };
		const images = needsImages && (await this.blind(session, choice, asked?.thinkingLevel));
		if (!images) return { session, ...lighter, ...(this.mayPay(spawn, session.model) ? { paid: true as const } : {}), model: session.model, thinkingLevel: asked?.thinkingLevel ?? session.thinkingLevel, needsImages, from: choice, ...(asked?.thinkingLevel ? { asked: ["effort"] } : {}) };
		// Another job's answer may have been saved while the models were read.
		const chosen = async () => (await this.choiceOf(chat, role)).choice !== choice;
		if (await chosen()) return this.wanted(chat, spawn, signal, asks);
		if (!images.usable.length) return { problem: { code: "images", model: images.model, none: true } };
		const outcome = await this.ask(chat, { key: `role:${role}`, role, images }, spawn, signal, { asks, over: chosen, follows: choice, why: `Vision would run on ${images.model}, which takes no images, and the user has not said which model it uses instead` });
		if (outcome === "again" || outcome === "works") return this.wanted(chat, spawn, signal, asks);
		if (outcome === "cancelled" || outcome === "stopped" || "once" in outcome) return outcome === "stopped" ? "stopped" : "cancelled";
		return this.fromChoice(outcome.picked, outcome.from, spawn);
	}

	/**
	 * Finds the account: the one the chat uses at the model's provider, whether or not a model was named. Only where no
	 * subscription serves it may a key pay, and only one the user agreed to. Without `reserveAs` nothing is reserved.
	 */
	private async settle(chat: RoutedChat, wanted: Wanted, { once, reserveAs = null, settledByUser = false }: { once?: SubagentAccountOption; reserveAs?: string | null; settledByUser?: boolean } = {}): Promise<Settled> {
		const provider = familyOf(wanted.model);
		if (once?.payment === "api" && wanted.session?.accountId !== once.accountId) return this.routed(await this.on(once.accountId, wanted, once.payment), { ...wanted, from: "attempt" });
		const { model, thinkingLevel, effortMayYield } = wanted;
		const taken = await chat.take({ model, thinkingLevel, ...(effortMayYield ? { effortMayYield } : {}) }, reserveAs);
		const holder = taken.ok ? (await this.holders(provider)).find((each) => each.accountId === taken.accountId) : undefined;
		if (taken.ok && (taken.entry.mode === "auto" || holder?.payment === "subscription")) {
			const settled = await this.onSubscription(provider, wanted, taken.accountId, taken.entry);
			if (!("route" in settled) && reserveAs !== null) this.deps.limits.release(reserveAs);
			return settled;
		}
		if (taken.ok && !wanted.session && holder) wanted.session = { accountId: taken.accountId, model, thinkingLevel, payment: "api" };
		if (wanted.session?.payment === "api") return this.onChatKey(chat, provider, wanted, wanted.session, once);
		if (taken.ok) {
			const found = await this.on(taken.accountId, wanted, "subscription");
			return "problem" in found ? this.question(provider, wanted, found.problem) : this.routed(found, wanted);
		}
		const why = await this.whyNone(provider, wanted, taken);
		// A key agreed to earlier pays where no subscription can, and never because one is spent.
		// Nor does it take over work a subscription had, without a new word.
		const pin = why.code === "key" && (settledByUser || wanted.pinned?.payment !== "subscription") ? this.pin(provider, wanted.choice) : null;
		if (pin && !(wanted.paidBefore && wanted.pinned?.accountId !== pin.accountId)) {
			const found = await this.on(pin.accountId, wanted, pin.payment);
			return "problem" in found && ACCOUNT_PROBLEMS.has(found.problem.code) ? this.question(provider, wanted, found.problem, true) : this.routed(found, wanted);
		}
		const { pinned: had } = wanted;
		if (had?.payment === "api" && !wanted.paidBefore) {
			const own = await this.on(had.accountId, wanted, had.payment);
			if (!("problem" in own) || !ACCOUNT_PROBLEMS.has(own.problem.code)) return this.routed(own, wanted);
		}
		return this.question(provider, wanted.paidBefore ? { ...wanted, picked: true } : wanted, why);
	}

	private async onSubscription(provider: string, wanted: Wanted, accountId: string, entry: TaskSubscription): Promise<Settled> {
		const found = await this.on(accountId, wanted, "subscription");
		const other = entry.settled ? null : await this.earlierPick(provider, accountId);
		if (other) {
			const account = (await this.holders(provider)).find((each) => each.accountId === accountId);
			if (account) return { ask: { provider, why: { code: "conflict", account: account.label, accountId, provider }, options: [account, other], waits: false } };
		}
		if (!("problem" in found)) return this.routed(found, wanted, entry.mode === "auto" ? true : undefined);
		return ACCOUNT_PROBLEMS.has(found.problem.code) ? this.question(provider, wanted, found.problem) : found;
	}

	/** The chat pays with a key there: its subagents may too once the user says so. */
	private async onChatKey(chat: RoutedChat, provider: string, wanted: Wanted, session: SessionRoute, once?: SubagentAccountOption): Promise<Settled> {
		const { accountId, payment } = session;
		const found = await this.on(accountId, wanted, payment, { limits: false });
		if ("problem" in found) return found;
		const unasked = found.payment === "api" && !wanted.paid && !(once?.accountId === accountId && once.payment === "api");
		const follows = followsChat(wanted.from);
		if (unasked && !(await chat.helpersPaid?.(provider, accountId)) && !(follows ? this.alwaysPays(provider, accountId) : this.pin(provider)?.accountId === accountId)) {
			const { label } = found.account;
			const moved = follows && (await this.hasLeft(chat, session));
			return { ask: { provider, why: { code: "key", session: true, ...(moved ? { moved: true as const } : {}), ...(follows ? {} : { named: true as const }), account: label, accountId, provider }, options: [{ accountId, label, payment: "api" }], waits: false } };
		}
		const now = await this.on(accountId, wanted, payment);
		if ("problem" in now && PASSES.has(now.problem.code) && !wanted.replaces) return { ask: { provider, why: now.problem, options: [], waits: true } };
		const settled = this.routed(now, wanted);
		return unasked && "route" in settled ? { route: { ...settled.route, always: true } } : settled;
	}

	/** Why the chat has no subscription for this model now. */
	private async whyNone(provider: string, wanted: Wanted, { refusal, waits, until }: Extract<TakenSubscription<unknown>, { ok: false }>): Promise<AccountAsk> {
		const modelName = wanted.modelLabel ?? wanted.model.id;
		const found = await Promise.all((await this.holders(provider)).map((holder) => this.on(holder.accountId, wanted, null)));
		const problems = found.flatMap((each) => ("problem" in each ? [each.problem] : []));
		if (waits) {
			// One subscription is named; of several, what counts is when the first opens.
			const [only, second] = refusal.accounts;
			const spent = problems.find((problem) => "accountId" in problem && problem.accountId === only?.accountId);
			return !second && spent ? spent : { code: "auto-limits", model: modelName, resetsAt: until };
		}
		if (refusal.why === "excluded") return { code: "auto-excluded", model: modelName };
		if (refusal.why !== "no-account") return { code: "auto-no-data", model: modelName };
		const key = found.find((each): each is OnAccount => !("problem" in each) && each.payment === "api");
		// Auto says so too when one it may take lacks the model and one kept out of it has it.
		if (key && (await this.subscriptionHas(wanted))) return { code: "auto-excluded", model: modelName };
		if (key) return { code: "key", account: key.account.label, accountId: key.account.id, provider: key.option.provider };
		return problems[0] ?? { code: "no-account", provider };
	}

	private routed(found: OnAccount | { problem: RouteProblem }, { from, asked, lighter }: Wanted, auto?: true): Settled {
		if ("problem" in found) return found;
		const { account, option, payment, thinkingLevel } = found;
		return { route: { accountId: account.id, accountLabel: account.label, model: { provider: option.provider, id: option.id }, modelLabel: option.name, thinkingLevel, payment, from, ...(lighter ? { lighter } : {}), ...(auto ? { auto } : {}), ...(asked?.length ? { asked } : {}) } };
	}

	/** Asks for an account that can do it now: a subscription, and an API key only where none is left. With nothing to offer or wait for, `why` is the answer. */
	private async question(provider: string, wanted: Wanted, why: AccountAsk, onKey = false): Promise<Settled> {
		// The view starts on the first: the one that did the work before.
		const before = wanted.pinned?.accountId;
		const holders = (await this.holders(provider)).sort((a, b) => Number(b.accountId === before) - Number(a.accountId === before));
		const found = await Promise.all(holders.map((holder) => this.on(holder.accountId, wanted, null)));
		const able = holders.flatMap((holder, i): SubagentAccountOption[] => {
			const each = found[i];
			return "problem" in each ? [] : [{ ...holder, payment: each.payment }];
		});
		const subscriptions = able.filter((option) => option.payment === "subscription");
		const options = onKey ? able : subscriptions.length || (wanted.replaces && !wanted.picked) ? subscriptions : able;
		const waits = PASSES.has(why.code);
		if (options.length === 0 && (!waits || (wanted.restarts && !wanted.picked))) return { problem: isProblem(why) ? why : { code: "auto-none", model: wanted.modelLabel ?? wanted.model.id } };
		return { ask: { provider, why, options, waits } };
	}

	private async attempt(chat: RoutedChat, spawn: SubagentSpawn, failedId: string, problem: RouteProblem): Promise<Omit<Setup, "waiting" | "about">> {
		const { own } = spawn;
		const current = own?.choice ?? (await this.choiceOf(chat, spawn.role)).choice;
		return { key: `attempt:${failedId}`, role: spawn.role, ...(own ? { own: { id: own.id, name: own.name } } : {}), replaces: { problem, current: followsChat(current) ? null : pickOf(current) } };
	}

	private ask(chat: RoutedChat, about: Omit<Setup, "waiting" | "about">, spawn: SubagentSpawn, signal: AbortSignal | undefined, { asks, over, untrue, keep, follows, why, asked, replaced }: { asks?: Asks; over?: Waiting["over"]; untrue?: Waiting["untrue"]; keep?: Waiting["keep"]; follows?: FollowsChat; why: string; asked?: boolean; replaced?: boolean }): Promise<Outcome> {
		// A job that was open already, or in line on an "always" since taken back, is not what the user said no to on another card.
		const inLine = !!spawn.queued?.always && !!about.account && "session" in about.account.why;
		if (!about.replaces && !asked && !inLine && this.declined.get(chat.id)?.has(about.key)) return Promise.resolve("cancelled");
		return new Promise((resolve) => {
			if (signal?.aborted) return resolve("stopped");
			const entry = this.setups.get(chat.id) ?? { chat, items: [] };
			entry.chat = chat;
			this.setups.set(chat.id, entry);
			const open = entry.items.filter((each) => each.about === about.key);
			let item = open.find((each) => !each.answering && sameQuestion(each.account, about.account));
			// In place of a card that was no longer true it is another card: a second click on the old one is no answer to it.
			if (!item) entry.items.push((item = { ...about, about: about.key, ...(open.length || replaced ? { key: `${about.key}:${++this.cards}` } : {}), waiting: [] }));
			else if (about.moves) item.moves = about.moves;
			const joined = item;
			const stop = () => {
				joined.waiting = joined.waiting.filter((each) => each !== waiting);
				if (joined.waiting.length === 0) entry.items = entry.items.filter((each) => each !== joined);
				else offerForAll(joined);
				this.changed(entry);
				resolve("stopped");
			};
			const waiting: Waiting = {
				id: spawn.childId,
				label: spawn.label,
				role: spawn.role,
				...(spawn.session ? { session: spawn.session } : {}),
				...(over ? { over } : {}),
				...(untrue ? { untrue } : {}),
				...(keep ? { keep } : {}),
				...(follows ? { follows } : {}),
				...(about.moves && !spawn.goesOn ? { movable: true as const } : {}),
				...(about.images ? { usable: about.images.usable } : {}),
				settle: (outcome) => {
					signal?.removeEventListener("abort", stop);
					resolve(outcome);
				},
			};
			signal?.addEventListener("abort", stop, { once: true });
			joined.waiting.push(waiting);
			offerForAll(joined);
			log.info("A subagent waits for the user to choose who runs it", { chat: chat.id.slice(0, 8), key: joined.key.split(":")[0], why: joined.account?.why.code ?? joined.replaces?.problem.code ?? "images" });
			asks?.(why);
			this.changed(entry);
			if (over) this.watch();
		});
	}

	/** An account may work again by itself: its limit resets, or the user signs it in. Or it is gone for good. Then the wait is over. */
	private watch(): void {
		if (this.rechecks) return;
		let busy = false;
		this.rechecks = setInterval(() => {
			if (busy) return;
			busy = true;
			void this.recheck().catch((error) => log.warn("Could not look at a waiting subagent's account", { error: String(error) })).finally(() => (busy = false));
		}, this.deps.recheckMs ?? RECHECK_MS);
		this.rechecks.unref?.();
	}

	private async recheck(): Promise<void> {
		for (const entry of [...this.setups.values()]) {
			for (const item of [...entry.items]) {
				if (item.moves) {
					const out = await this.out();
					const same = out.length === item.moves.out.length && out.every((each, i) => each.accountId === item.moves?.out[i].accountId && each.provider === item.moves.out[i].provider);
					item.moves = { out };
					if (!same && entry.items.includes(item)) this.changed(entry);
				}
				for (const waiting of [...item.waiting]) {
					const over = await waiting.over?.().catch(() => false);
					// The user may have answered, or stopped it, while its account was looked at.
					if (!over || item.answering || !entry.items.includes(item) || !item.waiting.includes(waiting)) continue;
					item.waiting = item.waiting.filter((each) => each !== waiting);
					if (item.waiting.length === 0) entry.items = entry.items.filter((each) => each !== item);
					waiting.settle("works");
					this.changed(entry);
				}
			}
		}
		if (![...this.setups.values()].some(({ items }) => items.some((item) => item.waiting.some((each) => each.over)))) {
			clearInterval(this.rechecks);
			this.rechecks = undefined;
		}
	}

	/** Ends the item, or only the wait of some of its jobs. */
	private close(entry: { items: Setup[] }, item: Setup, outcome: Outcome, only: readonly Waiting[] = item.waiting): void {
		const ended = item.waiting.filter((each) => only.includes(each));
		item.waiting = item.waiting.filter((each) => !ended.includes(each));
		if (item.waiting.length === 0) entry.items = entry.items.filter((each) => each !== item);
		for (const waiting of ended) waiting.settle(outcome);
	}

	private changed(entry: { chat: RoutedChat; items: Setup[] }): void {
		const items = this.setup(entry.chat.id);
		// A question may have opened anew for this chat while an answer was saved.
		if (entry.items.length === 0 && this.setups.get(entry.chat.id) === entry) this.setups.delete(entry.chat.id);
		entry.chat.setupChanged(items);
	}

	/** Whatever waits for one of these accounts, saved by provider or as a chat's own key, in any chat, looks again. */
	private accountsChosen(saved: readonly string[], chatId?: string): void {
		if (!saved.length) return;
		const about = (key: string) => saved.some((entry) => key === `account:${entry}` || key.startsWith(`account:${entry}:`) || key.startsWith(`session:${entry}:`) || key.startsWith(`${entry}:`));
		for (const [id, entry] of [...this.setups]) {
			if (chatId !== undefined && id !== chatId) continue;
			for (const item of [...entry.items]) if (about(item.key) && !item.answering) this.close(entry, item, "again");
			this.changed(entry);
		}
		for (const [id, declined] of this.declined) if (chatId === undefined || id === chatId) for (const key of [...declined]) if (about(key)) declined.delete(key);
	}

	/** Saves the roles for every chat; what the ones saved before say of an account is kept first, as this may drop it. */
	private async keepShared(change: { [Role in HarnessSubagentRole]?: StoredRole | null }): Promise<void> {
		await this.keepAccounts({});
		await this.deps.saveShared(change);
	}

	/** Saves accounts, and gives the roles that named their own the new one: for older builds, and so nobody is asked twice. */
	private async keepAccounts(change: SubagentAccounts, chat?: RoutedChat): Promise<void> {
		const shared = this.deps.shared();
		const saved = this.deps.chosenAccounts();
		const carried: SubagentAccounts = {};
		for (const provider of new Set(Object.values(shared).flatMap((choice) => followsChat(choice) ? [] : [familyOf(choice.model)]))) {
			const pin = saved[provider] || change[provider] ? null : this.pin(provider);
			if (pin) carried[provider] = pin;
		}
		const next = { ...carried, ...change };
		if (Object.keys(next).length === 0) return;
		await this.deps.saveAccounts(next);
		const moved = (choices: SubagentRoleChoices): SubagentRoleChoices => Object.fromEntries(Object.entries(choices).flatMap(([role, choice]) => {
			if (followsChat(choice)) return [];
			const account = change[familyOf(choice.model)];
			if (!account || isAutoAccountId(account.accountId)) return [];
			const { pinned: _pinned, ...named } = account;
			return [[role, { ...choice, ...named, byProvider: true as const }]];
		}));
		const forAll = moved(shared);
		if (Object.keys(forAll).length > 0) await this.deps.saveShared(forAll);
		const forChat = chat ? moved(await chat.choices()) : {};
		if (chat && Object.keys(forChat).length > 0) await chat.saveChoices(forChat);
	}

	/** The model on one account. `paidBy`: how it must pay; a subscription is never traded for a key. */
	private async on(accountId: string, wanted: Pick<Wanted, "model" | "thinkingLevel" | "needsImages" | "effortMayYield" | "modelLabel" | "lighter"> | (SubagentRoute & { needsImages: boolean }), paidBy: RoutePayment | null, { limits = true, sameName = false } = {}): Promise<OnAccount | { problem: RouteProblem }> {
		const { model, thinkingLevel, needsImages } = wanted;
		const account = (await this.deps.accounts()).find((each) => each.id === accountId);
		if (!account) return { problem: { code: "removed" } };
		const provider = familyOf(model);
		const about = { account: account.label, accountId: account.id, provider: model.provider };
		if (!account.signedIn || !account.signIns?.some((signIn) => providerFamily(signIn.provider) === provider)) return { problem: { code: "signed-out", ...about } };
		const inherited = "from" in wanted && followsChat(wanted.from);
		const same = (await this.deps.models(account.id)).flatMap((option) => {
			const payment = option.id === model.id && familyOf(option) === provider && ((inherited && !wanted.lighter) || !option.unlisted) ? paymentOf(account, option.provider) : null;
			return payment ? [{ option, payment }] : [];
		});
		const exact = same.find((each) => each.option.provider === model.provider);
		const found = inherited ? (exact ?? (paidBy === "subscription" && !sameName ? same.find((each) => each.payment === "subscription") : undefined)) : (paidBy === "api" ? undefined : same.find((each) => each.payment === "subscription")) ?? exact ?? same[0];
		if (!found) return { problem: { code: "model", ...about, model: wanted.modelLabel ?? modelRefName(model) } };
		const { option, payment } = found;
		if (paidBy === "subscription" && payment === "api") return { problem: { code: "api-key", ...about, model: option.name } };
		if (needsImages && !option.images) return { problem: { code: "images", model: option.name } };
		const has = !thinkingLevel || !!option.thinkingLevels?.includes(thinkingLevel);
		if (!has && !("effortMayYield" in wanted && wanted.effortMayYield)) return { problem: { code: "effort", ...about, model: option.name, effort: thinkingLevel as HarnessThinkingLevel } };
		const out = limits ? this.deps.limits.out(account.id, option.provider) : null;
		if (out) return { problem: { code: out.spent ? "limit" : "refused", ...about, provider: option.provider, until: out.until } };
		return { account, option, payment, thinkingLevel: has ? thinkingLevel : null };
	}
}

/** What is picked for Vision must do for every job on the card, where a model does; else for the first. */
const offerForAll = (item: Setup): void => {
	const [first = [], ...rest] = item.waiting.map(({ usable = [] }) => usable);
	const forAll = first.filter(({ model }) => rest.every((usable) => usable.some((each) => each.model.id === model.id && familyOf(each.model) === familyOf(model))));
	if (item.images) item.images = { ...item.images, usable: forAll.length ? forAll : first };
};
/** One card asks one thing: an answer to it never means more for one job than for another. */
const sameQuestion = (a?: SubagentAccountQuestion, b?: SubagentAccountQuestion): boolean => {
	const [one, two] = [a, b].map((each) => each && JSON.stringify([each.why.code, "accountId" in each.why && each.why.accountId, "model" in each.why && each.why.model, each.waits, each.options.map(({ accountId, payment }) => [accountId, payment])]));
	return one === two;
};
const hasMoved = ({ why }: SubagentAccountQuestion): boolean => why.code === "key" && !!why.moved;
const readsImages = (waiting: readonly Waiting[]) => waiting.some((each) => each.role === "vision");
/** One place for all of them: this chat, once any of the roles has its own choice here. */
function keepsOf(waiting: readonly Waiting[]): SubagentSetupItem["keeps"] {
	const keeps = waiting.flatMap(({ keep }) => (keep ? [keep] : []));
	return keeps.length ? { roles: [...new Set(keeps.map(({ role }) => role))], scope: keeps.some(({ scope }) => scope === "chat") ? "chat" : "shared" } : undefined;
}

const isProblem = (why: AccountAsk): why is RouteProblem => why.code !== "key" && why.code !== "conflict";
/** A choice made since there is Auto: subagents keep to it. */
const pinOf = ({ accountId, label, payment }: SubagentAccountOption): SubagentAccount => ({ accountId, accountLabel: label, payment, pinned: true });
