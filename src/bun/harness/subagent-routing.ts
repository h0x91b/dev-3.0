/**
 * Who does a subagent's work: turns the role an agent asked for into one account, model and effort before the subagent
 * takes a slot, asking the user when nobody was chosen yet. The account is checked again when the work starts. Nothing
 * here runs a subagent (`SubagentDesk` does), and nothing falls back to another account or to paid API use on its own.
 */
import { harnessProviderName, isSubscriptionSignIn } from "../../shared/harness-accounts";
import { type HarnessComposerAccount, type HarnessModelOption, type HarnessPromptImage, modelOnAccount } from "../../shared/harness-conversation";
import {
	AUTO_ACCOUNT_ID,
	type HarnessSubagentRole,
	isAutoChoice,
	roleChoice,
	type RoutePayment,
	type RouteProblem,
	type SubagentRoleChoice,
	type SubagentRoleChoices,
	type SubagentRolePick,
	type SubagentRoleScope,
	type SubagentRoleSettings,
	type SubagentRoute,
	type SubagentSetupAnswer,
	type SubagentSetupItem,
} from "../../shared/harness-subagent-roles";
import { createLogger } from "../logger";
import type { HarnessProviderFailureKind } from "../../shared/harness-provider-failure";
import type { HarnessAccountWorker } from "./account-worker";
import type { HarnessTurnResult } from "./protocol";

const log = createLogger("subagent-routing");

/** The provider refused the account itself, not this request: another try on it now fails the same way. */
const ACCOUNT_REFUSALS: ReadonlySet<HarnessProviderFailureKind> = new Set(["sign-in", "access", "usage-limit"]);
/** The same, for an end dev3 could not classify. */
const ACCOUNT_REFUSED = /\b(?:usage limit|quota exceeded|insufficient[_ ]quota|out of budget|billing|40[123]|unauthorized|forbidden|not signed in)\b/i;

/** What Auto must find an account for. */
export interface AutoRequest {
	model: SubagentRoleChoice["model"];
	thinkingLevel?: SubagentRoleChoice["thinkingLevel"];
	needsImages?: boolean;
	/** Names the launch, so its reservation can be given back. */
	reservationKey: string;
}

/** The usage-based choice a task launch makes too, with what it knows of accounts a provider refused. */
export interface AutoAccounts {
	/** Never an account that pays by API key. */
	pick: (request: AutoRequest) => Promise<{ ok: true; accountId: string } | { ok: false; why: "no-account" | "limits" | "no-reading" | "unread-models"; earliestResetAt: number | null }>;
	release: (reservationKey: string) => void;
	/** `untilMs`: when the provider said it may be asked again. `turnStartedAt`: its sign-in may have changed since. */
	noteRefused: (accountId: string, provider: string, untilMs?: number | null, when?: { turnStartedAt?: number }) => void;
	isRefused: (accountId: string, provider: string) => boolean;
}

export interface SubagentRoutingDeps {
	accounts: () => Promise<HarnessComposerAccount[]>;
	/** The account's models as the composer lists them. */
	models: (accountId: string) => Promise<HarnessModelOption[]>;
	/** A worker of the account for a turn of `chat` that loads the agent extension set `extensionSet`. */
	worker: (accountId: string, extensionSet: string, chat: string) => Promise<HarnessAccountWorker>;
	shared: () => SubagentRoleChoices;
	saveShared: (change: SubagentRoleChoices) => Promise<unknown>;
	auto: AutoAccounts;
}

/** One chat as the router needs it: its own choices, read and written as they are stored now. */
export interface RoutedChat {
	/** The conversation key: a background chat is its own. */
	id: string;
	choices: () => Promise<SubagentRoleChoices>;
	saveChoices: (change: SubagentRoleChoices) => Promise<unknown>;
	images: (refs: readonly string[]) => Promise<{ images: HarnessPromptImage[] } | { error: string }>;
	/** What waits for the user changed. */
	setupChanged: (items: SubagentSetupItem[]) => void;
}

export interface SubagentSpawn {
	childId: string;
	label: string;
	role: HarnessSubagentRole;
	images?: readonly string[];
	/** The failed subagent this one replaces, once the user pressed Restart on it. */
	replaces?: { id: string; route?: SubagentRoute };
}

/** `startedAt`: when it began to work, epoch ms. */
export type SubagentFailedEnd = Pick<HarnessTurnResult, "error" | "failure"> & { startedAt?: number };
export type RouteFailure = "cancelled" | "unavailable" | "images";
export type PreparedSubagent = { ok: true; route: SubagentRoute; images: HarnessPromptImage[] } | { ok: false; code: RouteFailure; message: string; problem?: RouteProblem };
export type OpenedRoute = { ok: true; worker: HarnessAccountWorker } | { ok: false; code: "unavailable"; message: string; problem: RouteProblem };

const CANCELLED = (role: HarnessSubagentRole) =>
	`The user cancelled the ${role} setup, so this subagent did not start. Do not start another ${role} until the user writes again: do this part yourself or leave it, and tell the user which. Other subagents are not affected.`;

const STOPPED = { ok: false, code: "cancelled", message: "The subagent was stopped before it started." } as const;

interface Waiting {
	id: string;
	label: string;
	settle: (outcome: { choice: SubagentRoleChoice; from: SubagentRoute["from"] } | "cancelled" | "stopped") => void;
}
interface Setup extends Omit<SubagentSetupItem, "jobs"> {
	waiting: Waiting[];
	/** An answer is being checked and saved: a second click finds nothing to do. */
	answering?: true;
}
type Resolved = { ok: true; route: Omit<SubagentRoute, "from"> } | { ok: false; problem: RouteProblem };

/** For the agent: what is wrong, never which of the user's accounts. The view names it from the same problem. */
function problemText(problem: RouteProblem): string {
	switch (problem.code) {
		case "removed": return "its account is no longer in dev3";
		case "signed-out": return `its account is signed out of ${harnessProviderName(problem.provider)}`;
		case "model": return `${problem.model} is not available on its account`;
		case "effort": return `${problem.model} has no effort "${problem.effort}" on its account`;
		case "images": return `${problem.model} takes no images`;
		case "api-key": return `its account now pays for ${problem.model} by API key, and the user chose it on a subscription`;
		case "refused": return "the provider refused its account a short while ago";
		case "auto-none": return `Auto found no subscription account that serves ${problem.model}`;
		case "auto-limits": return `every subscription account that serves ${problem.model} is at its limit`;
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

const modelRefName = (model: SubagentRoleChoice["model"]) => `${model.provider}/${model.id}`;
const paymentOf = (account: HarnessComposerAccount, provider: string): RoutePayment | null => {
	const signIn = account.signIns?.find((each) => each.provider === provider);
	return signIn ? (isSubscriptionSignIn(provider, signIn.type) ? "subscription" : "api") : null;
};

export class SubagentRouting {
	private readonly setups = new Map<string, { chat: RoutedChat; items: Setup[] }>();
	/** Roles whose setup the user cancelled, by chat: not asked about again until the user writes or chooses. */
	private readonly declined = new Map<string, Set<HarnessSubagentRole>>();

	constructor(private readonly deps: SubagentRoutingDeps) {}

	async settings(chat: Pick<RoutedChat, "choices">): Promise<SubagentRoleSettings> {
		return { shared: this.deps.shared(), chat: await chat.choices() };
	}

	/** Before a slot is taken. Waits while the user is asked; `signal` ends that wait. Never throws. */
	async prepare(chat: RoutedChat, spawn: SubagentSpawn, signal?: AbortSignal): Promise<PreparedSubagent> {
		try {
			if (spawn.images?.length && spawn.role !== "vision") return { ok: false, code: "images", message: `Only role "vision" takes chat images; ${spawn.role} got ${spawn.images.length}` };
			const loaded = await chat.images(spawn.images ?? []);
			if ("error" in loaded) return { ok: false, code: "images", message: loaded.error };
			const chosen = spawn.replaces ? await this.replacement(chat, spawn, spawn.replaces, signal) : await this.chosen(chat, spawn, signal);
			if (chosen === "cancelled") return { ok: false, code: "cancelled", message: CANCELLED(spawn.role) };
			if (chosen === "stopped") return STOPPED;
			const resolved = "route" in chosen ? ({ ok: true, route: chosen.route } as const) : await this.resolve(chosen.choice, spawn);
			if (!resolved.ok) return this.unavailable(spawn.role, resolved.problem);
			if (signal?.aborted) {
				this.unused(spawn.childId);
				return STOPPED;
			}
			return { ok: true, route: { ...resolved.route, from: chosen.from }, images: loaded.images };
		} catch (error) {
			log.warn("Could not route a subagent", { role: spawn.role, error: String(error) });
			return this.unavailable(spawn.role, { code: "failed" });
		}
	}

	/** When its slot is free: the account may have been signed out or removed while it waited. Never another account. */
	async open(route: SubagentRoute, role: HarnessSubagentRole, extensionSet: string, chat: string): Promise<OpenedRoute> {
		try {
			const resolved = await this.resolvePinned(route, { needsImages: role === "vision" });
			if (!resolved.ok) return this.unavailable(role, resolved.problem);
			return { ok: true, worker: await this.deps.worker(route.accountId, extensionSet, chat) };
		} catch (error) {
			log.warn("Could not open a subagent's account", { role, error: String(error) });
			return this.unavailable(role, { code: "failed" });
		}
	}

	/** A subagent failed: a refusal of the account itself keeps Auto and a restart away from it for a while. */
	failed(route: SubagentRoute, { failure, error, startedAt }: SubagentFailedEnd): void {
		if (failure ? ACCOUNT_REFUSALS.has(failure.kind) : ACCOUNT_REFUSED.test(error ?? "")) this.deps.auto.noteRefused(route.accountId, route.model.provider, failure?.retryAt ? Date.parse(failure.retryAt) : null, { turnStartedAt: startedAt });
	}

	/** A subagent with a route that never started: Auto may give its account to another. */
	unused(childId: string): void {
		this.deps.auto.release(childId);
	}

	/** The user wrote in the chat: a role they cancelled may be asked about again. */
	userSpoke(chatId: string): void {
		this.declined.delete(chatId);
	}

	setup(chatId: string): SubagentSetupItem[] {
		return (this.setups.get(chatId)?.items ?? []).map(({ waiting, answering: _answering, ...item }) => ({ ...item, jobs: waiting.map(({ id, label }) => ({ id, label })) }));
	}

	/**
	 * The user's answers to the sheet, each on its own: a cancelled role ends only its jobs. `scope` says where a role's
	 * choice is kept; a one-time replacement is kept nowhere. Every pick is checked before any is saved: with a
	 * problem in one, nothing changes and the sheet stays.
	 */
	async answer(chatId: string, answers: readonly SubagentSetupAnswer[], scope: SubagentRoleScope): Promise<{ problems: Record<string, RouteProblem> }> {
		const entry = this.setups.get(chatId);
		if (!entry) return { problems: {} };
		const open = answers.flatMap((answer) => {
			const item = entry.items.find((each) => each.key === answer.key && !each.answering);
			return item ? [{ item, pick: answer.pick }] : [];
		});
		for (const { item } of open) item.answering = true;
		try {
			const picked: { item: Setup; choice: SubagentRoleChoice }[] = [];
			const problems: Record<string, RouteProblem> = {};
			for (const { item, pick } of open) {
				if (!pick) continue;
				try {
					picked.push({ item, choice: await this.choiceFrom(pick, item.role) });
				} catch (error) {
					if (!(error instanceof RolePickError)) throw error;
					problems[item.key] = error.problem;
				}
			}
			if (Object.keys(problems).length > 0) return { problems };
			const kept: SubagentRoleChoices = Object.fromEntries(picked.filter(({ item }) => !item.replaces).map(({ item, choice }) => [item.role, choice]));
			if (Object.keys(kept).length > 0) await (scope === "chat" ? entry.chat.saveChoices(kept) : this.deps.saveShared(kept));
			for (const { item, choice } of picked) this.close(entry, item, { choice, from: item.replaces ? "attempt" : scope });
			for (const { item, pick } of open) {
				if (pick) continue;
				if (!item.replaces) this.declined.set(chatId, (this.declined.get(chatId) ?? new Set()).add(item.role));
				this.close(entry, item, "cancelled");
			}
			return { problems };
		} finally {
			for (const { item } of open) delete item.answering;
			this.changed(entry);
		}
	}

	/** The user chose a role in the settings: subagents waiting for that role take it. */
	async roleChosen(chatId: string | null): Promise<void> {
		for (const [id, entry] of [...this.setups]) {
			if (chatId !== null && id !== chatId) continue;
			const settings = await this.settings(entry.chat);
			for (const item of [...entry.items]) {
				const found = item.replaces || item.answering ? null : roleChoice(settings, item.role);
				if (found) this.close(entry, item, found);
			}
			this.changed(entry);
		}
		if (chatId !== null) this.declined.delete(chatId);
		else this.declined.clear();
	}

	/** Turns a view's pick into what is stored; throws words for the view when it cannot do the role's work. */
	async choiceFrom(pick: SubagentRolePick, role: HarnessSubagentRole): Promise<SubagentRoleChoice> {
		if (pick.accountId === AUTO_ACCOUNT_ID) {
			const option = await this.autoOption(pick, role === "vision");
			if (!option) throw new RolePickError({ code: "auto-none", model: modelRefName(pick.model) });
			return { ...pick, modelLabel: option.name, payment: "subscription" };
		}
		const found = await this.onAccount(pick);
		if ("problem" in found) throw new RolePickError(found.problem);
		if (role === "vision" && !found.option.images) throw new RolePickError({ code: "images", model: found.option.name });
		return { ...pick, model: { provider: found.option.provider, id: found.option.id }, accountLabel: found.account.label, modelLabel: found.option.name, payment: found.payment };
	}

	/** Some subscription account lists the model with that effort; which one does the work is Auto's own choice, later. */
	private async autoOption(pick: SubagentRolePick, needsImages: boolean): Promise<HarnessModelOption | null> {
		for (const account of await this.deps.accounts()) {
			if (!account.signedIn || paymentOf(account, pick.model.provider) !== "subscription") continue;
			const option = (await this.deps.models(account.id).catch(() => [])).find((model) => model.provider === pick.model.provider && model.id === pick.model.id && !model.unlisted && !model.unconfirmed);
			if (option && (!pick.thinkingLevel || option.thinkingLevels?.includes(pick.thinkingLevel)) && (!needsImages || option.images)) return option;
		}
		return null;
	}

	private unavailable(role: HarnessSubagentRole, problem: RouteProblem): { ok: false; code: "unavailable"; message: string; problem: RouteProblem } {
		return {
			ok: false,
			code: "unavailable",
			problem,
			message: `No ${role} could run: ${problemText(problem)}. dev3 did not move the work to another account. Do this part yourself, or tell the user so they can change who does the ${role} role.`,
		};
	}

	private async chosen(chat: RoutedChat, spawn: SubagentSpawn, signal?: AbortSignal) {
		const found = roleChoice(await this.settings(chat), spawn.role);
		if (found) return found;
		if (this.declined.get(chat.id)?.has(spawn.role)) return "cancelled" as const;
		return this.ask(chat, { key: `role:${spawn.role}`, role: spawn.role }, spawn, signal);
	}

	/** The failed subagent's own route when it works again; else the user names who does this one attempt. */
	private async replacement(chat: RoutedChat, spawn: SubagentSpawn, failed: { id: string; route?: SubagentRoute }, signal?: AbortSignal) {
		const set = roleChoice(await this.settings(chat), spawn.role);
		// It failed before anyone was found to run it: the role's own choice is what may work now.
		if (!failed.route && !set) return this.chosen(chat, spawn, signal);
		const again = failed.route ? await this.resolvePinned(failed.route, { needsImages: spawn.role === "vision", afterRefusal: true }) : await this.resolve((set as NonNullable<typeof set>).choice, spawn);
		if (again.ok) return { route: again.route, from: (failed.route ?? (set as NonNullable<typeof set>)).from };
		const current = set?.choice;
		const replaces = { problem: again.problem, current: current ? { accountId: current.accountId, model: current.model, thinkingLevel: current.thinkingLevel } : null };
		return this.ask(chat, { key: `attempt:${failed.id}`, role: spawn.role, replaces }, spawn, signal);
	}

	private ask(chat: RoutedChat, about: Omit<Setup, "waiting">, spawn: SubagentSpawn, signal?: AbortSignal) {
		return new Promise<Parameters<Waiting["settle"]>[0]>((resolve) => {
			if (signal?.aborted) return resolve("stopped");
			const entry = this.setups.get(chat.id) ?? { chat, items: [] };
			entry.chat = chat;
			this.setups.set(chat.id, entry);
			let item = entry.items.find((each) => each.key === about.key);
			if (!item) entry.items.push((item = { ...about, waiting: [] }));
			const joined = item;
			const stop = () => {
				joined.waiting = joined.waiting.filter((each) => each !== waiting);
				if (joined.waiting.length === 0) entry.items = entry.items.filter((each) => each !== joined);
				this.changed(entry);
				resolve("stopped");
			};
			const waiting: Waiting = {
				id: spawn.childId,
				label: spawn.label,
				settle: (outcome) => {
					signal?.removeEventListener("abort", stop);
					resolve(outcome);
				},
			};
			signal?.addEventListener("abort", stop, { once: true });
			joined.waiting.push(waiting);
			this.changed(entry);
		});
	}

	private close(entry: { items: Setup[] }, item: Setup, outcome: Parameters<Waiting["settle"]>[0]): void {
		entry.items = entry.items.filter((each) => each !== item);
		for (const waiting of item.waiting) waiting.settle(outcome);
	}

	private changed(entry: { chat: RoutedChat; items: Setup[] }): void {
		const items = this.setup(entry.chat.id);
		if (entry.items.length === 0) this.setups.delete(entry.chat.id);
		entry.chat.setupChanged(items);
	}

	private async resolve(choice: SubagentRoleChoice, spawn: SubagentSpawn): Promise<Resolved> {
		const needsImages = spawn.role === "vision";
		if (!isAutoChoice(choice)) return this.resolvePinned({ ...choice, accountLabel: choice.accountLabel ?? "", modelLabel: choice.modelLabel ?? null }, { needsImages });
		const model = choice.modelLabel ?? modelRefName(choice.model);
		const picked = await this.deps.auto.pick({ model: choice.model, thinkingLevel: choice.thinkingLevel, needsImages, reservationKey: spawn.childId });
		if (!picked.ok) return { ok: false, problem: picked.why === "limits" ? { code: "auto-limits", model, resetsAt: picked.earliestResetAt } : { code: picked.why === "no-account" ? "auto-none" : "auto-no-data", model } };
		const pinned = await this.resolvePinned({ ...choice, accountId: picked.accountId, accountLabel: "", modelLabel: choice.modelLabel ?? null, payment: "subscription" }, { needsImages });
		if (!pinned.ok) this.deps.auto.release(spawn.childId);
		return pinned.ok ? { ok: true, route: { ...pinned.route, auto: true } } : pinned;
	}

	/** `afterRefusal`: an account its provider just refused counts as unavailable, so a restart asks instead of failing again. */
	private async resolvePinned(route: Omit<SubagentRoute, "from">, { needsImages = false, afterRefusal = false } = {}): Promise<Resolved> {
		const found = await this.onAccount(route);
		if ("problem" in found) return { ok: false, problem: found.problem };
		const { account, option, payment } = found;
		const about = { account: account.label, accountId: account.id, provider: option.provider };
		if (route.payment === "subscription" && payment === "api") return { ok: false, problem: { code: "api-key", ...about, model: option.name } };
		if (needsImages && !option.images) return { ok: false, problem: { code: "images", model: option.name } };
		if (afterRefusal && this.deps.auto.isRefused(account.id, route.model.provider)) return { ok: false, problem: { code: "refused", ...about } };
		const { accountId, thinkingLevel, auto } = route;
		return { ok: true, route: { accountId, accountLabel: account.label, model: { provider: option.provider, id: option.id }, modelLabel: option.name, thinkingLevel, payment, ...(auto ? { auto } : {}) } };
	}

	private async onAccount(pick: SubagentRolePick): Promise<{ account: HarnessComposerAccount; option: HarnessModelOption; payment: RoutePayment } | { problem: RouteProblem }> {
		const account = (await this.deps.accounts()).find((each) => each.id === pick.accountId);
		if (!account) return { problem: { code: "removed" } };
		const about = { account: account.label, accountId: account.id, provider: pick.model.provider };
		const signedOut = { problem: { code: "signed-out", ...about } } as const;
		if (!account.signedIn) return signedOut;
		const option = modelOnAccount(await this.deps.models(account.id), pick.model, account.signIns);
		const payment = paymentOf(account, option?.provider ?? pick.model.provider);
		if (!payment) return signedOut;
		if (!option || option.unlisted) return { problem: { code: "model", ...about, model: option?.name ?? modelRefName(pick.model) } };
		if (pick.thinkingLevel && !option.thinkingLevels?.includes(pick.thinkingLevel)) return { problem: { code: "effort", ...about, model: option.name, effort: pick.thinkingLevel } };
		return { account, option, payment };
	}
}
