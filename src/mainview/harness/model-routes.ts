import { type AccountLabelWords, accountLabel, type NamedAccount, signInOf } from "../../shared/harness-account-label";
import { harnessProviderName, type HarnessSignIn, isSubscriptionSignIn, providerFamily } from "../../shared/harness-accounts";
import { bedrockGeoRank, bedrockModelRegion, bedrockTwin, dev3ModelOrder, undated, withoutRegionName } from "../../shared/agent-live-models";
import type { HarnessComposerAccount, HarnessModelOption, HarnessModelRef } from "../../shared/harness-conversation";
import type { AccountModelList } from "./model-lists";
import { compareVersions, gptClassOf, newestPerClaudeFamily, newestPerGptClass } from "./model-quick-list";

/** One way to run a model: the account, its own key for the model, and the sign-in that pays. */
export interface ModelRoute {
	key: string;
	account: HarnessComposerAccount;
	option: HarnessModelOption;
	/** Null when the account holds no credential of the model's provider that dev3 knows of. */
	signIn: HarnessSignIn | null;
	/** Who pays: any subscription is one kind, each provider's API key another. */
	billing: string;
}

/** One model across the accounts, with every known way to run it. */
export interface ModelEntry {
	key: string;
	label: string;
	/** Tells it from another model of the same name. */
	hint: string | null;
	/** The provider's name, the section it is listed under. */
	section: string;
	/** As the chat's account lists it, else the first account that does. */
	option: HarnessModelOption;
	routes: ModelRoute[];
	/** The user typed it: no list has it, so nothing but its own route is known. */
	typed?: true;
	/** One row for every region (`onePerRegionModel`), and the chat's account starts on one of them. */
	startsHere?: true;
}

/** What a chat runs now: its account and the model its next message takes there. */
export interface CurrentRoute {
	accountId: string;
	model: HarnessModelRef | null;
}

export type ModelScope = { accountId: string } & Pick<HarnessSignIn, "provider" | "type">;

/** Filter before merging equivalent models. A sign-in removed during a pick must never widen the choice. */
export function modelsForSignIn(lists: readonly AccountModelList[], scope: ModelScope): AccountModelList[] {
	const list = lists.find(({ account }) => account.id === scope.accountId && account.signedIn);
	if (!list?.account.signIns?.some(({ provider, type }) => provider === scope.provider && type === scope.type)) return [];
	// A model of a provider the account has no known sign-in for belongs to none of its rows, so every one lists it.
	const known = new Set(list.account.signIns.map(({ provider }) => provider));
	return [{ ...list, models: list.models?.filter((model) => model.provider === scope.provider || !known.has(model.provider)) ?? null }];
}

/** What an account list offers: one row per sign-in, as each pays its own way. */
export function accountChoices(accounts: readonly HarnessComposerAccount[]): { account: HarnessComposerAccount; signIn: HarnessSignIn; scope: ModelScope }[] {
	return accounts.flatMap((account) => account.signedIn ? (account.signIns ?? []).map((signIn) => ({ account, signIn, scope: { accountId: account.id, provider: signIn.provider, type: signIn.type } })) : []);
}

export const sameScope = (a: ModelScope | null, b: ModelScope | null): boolean => !!a && !!b && a.accountId === b.accountId && a.provider === b.provider && a.type === b.type;

/** The sign-in an account runs `provider` on; with none for it, its first. */
export function scopeOf(account: HarnessComposerAccount, provider: string | undefined): ModelScope | null {
	const signIn = (provider && signInOf(account.signIns, provider)) || account.signIns?.[0];
	return account.signedIn && signIn ? { accountId: account.id, provider: signIn.provider, type: signIn.type } : null;
}

/** What a model becomes under a newly picked account: itself, its Bedrock name there, else the model the account starts on. Null leaves the pick to the user. */
export function modelUnder(lists: readonly AccountModelList[], scope: ModelScope, model: HarnessModelRef | null): HarnessModelOption | null {
	// As its own account, so a list that could not be confirmed still counts.
	const listed = modelEntries(modelsForSignIn(lists, scope), { accountId: scope.accountId, model: null }).map(({ option }) => option);
	const bare = model && (bedrockModelRegion(model)?.base ?? model.id);
	const same = model && bare && (listed.find((option) => modelKey(option) === modelKey(model)) ?? bedrockTwin({ id: bare }, listed) ?? (bare !== model.id ? listed.find(({ id }) => undated(id) === undated(bare)) : undefined));
	if (same) return same;
	const lead = listed.find((option) => option.isDefault);
	if (lead) return lead;
	// Without a model the account would pay with whichever sign-in its default or its first is on: start on this one's leading model.
	const several = (lists.find(({ account }) => account.id === scope.accountId)?.account.signIns?.length ?? 0) > 1;
	return several ? (dev3ModelOrder(listed.map((option) => ({ ...option, selector: modelKey(option), option })), null)[0]?.option ?? null) : null;
}

/** The model's identity across accounts. */
export const modelKey = (model: HarnessModelRef): string => `${providerFamily(model.provider)}/${model.id}`;

const sameRef = (a: HarnessModelRef | null | undefined, b: HarnessModelRef | null | undefined) => !!a && !!b && a.provider === b.provider && a.id === b.id;

function billingOf(provider: string, signIn: HarnessSignIn | null): string {
	if (!signIn) return `unknown:${provider}`;
	return isSubscriptionSignIn(provider, signIn.type) ? "subscription" : `api:${provider}`;
}

/** Only an API key can run it: a list across accounts says so before the pick. */
export function onlyOnApiKey(entry: ModelEntry): boolean {
	const routes = usableRoutes(entry);
	return routes.length > 0 && routes.every(({ billing }) => billing.startsWith("api:"));
}

/** The ways to run `entry` that its account still lists. */
export const usableRoutes = (entry: ModelEntry): ModelRoute[] => entry.routes.filter(({ option }) => !option.unlisted);

/** Whether an account's list gives this sign-in anything to run: a row without a model could only start on another sign-in. */
export const servesModels = (lists: readonly AccountModelList[], scope: ModelScope): boolean => modelEntries(modelsForSignIn(lists, scope), { accountId: scope.accountId, model: null }).length > 0;

export function routeOf(account: HarnessComposerAccount, option: HarnessModelOption): ModelRoute {
	const signIn = account.signIns?.find((entry) => entry.provider === option.provider) ?? null;
	return { key: `${account.id}\n${option.provider}/${option.id}`, account, option, signIn, billing: billingOf(option.provider, signIn) };
}

/** A model only the chat's own account is asked for: a typed provider/id, or a pick its list lacks. */
export function lonelyEntry(account: HarnessComposerAccount, option: HarnessModelOption): ModelEntry {
	return { key: modelKey(option), label: option.name, hint: null, section: harnessProviderName(providerFamily(option.provider)), option, routes: [routeOf(account, option)] };
}

/**
 * Every model a signed-in account is known to serve. On the chat's own account a list that could not be confirmed still
 * counts, as its next message goes there anyway; another account joins only on what it answered.
 */
export function modelEntries(lists: readonly AccountModelList[], current: CurrentRoute | null): ModelEntry[] {
	const own = lists.filter((list) => list.account.id === current?.accountId);
	const entries = new Map<string, ModelEntry>();
	for (const { account, status, models } of [...own, ...lists.filter((list) => !own.includes(list))]) {
		const mine = account.id === current?.accountId;
		if (!account.signedIn || (!mine && status !== "ready")) continue;
		for (const option of models ?? []) {
			if (!(mine && sameRef(option, current?.model)) && (option.unlisted || (option.unconfirmed && !mine))) continue;
			const key = modelKey(option);
			const entry = entries.get(key);
			if (entry) entry.routes.push(routeOf(account, option));
			else entries.set(key, lonelyEntry(account, { ...option, name: option.name || `${option.provider}/${option.id}` }));
		}
	}
	return withTwinHints([...entries.values()]);
}

/** Tells apart the models that show one name. */
function withTwinHints(entries: readonly ModelEntry[]): ModelEntry[] {
	return entries.map((entry) => {
		const twins = entries.filter((other) => other !== entry && other.label === entry.label);
		return twins.length === 0 ? entry : { ...entry, hint: twins.some((other) => other.section === entry.section) ? entry.option.id : entry.section };
	});
}

type ModelRegion = { geo: string | null; entry: ModelEntry };

/** Every row of a list asks for these, on each render. */
const regionsOf = new WeakMap<readonly ModelEntry[], Map<string, ModelRegion[]>>();

/** The Bedrock entries by the model they are, each in region order, `global` first. */
function regionsByModel(entries: readonly ModelEntry[]): Map<string, ModelRegion[]> {
	const known = regionsOf.get(entries);
	if (known) return known;
	const models = new Map<string, ModelRegion[]>();
	for (const entry of entries) {
		const region = bedrockModelRegion(entry.option);
		if (!region) continue;
		const same = models.get(region.base);
		if (same) same.push({ geo: region.geo, entry });
		else models.set(region.base, [{ geo: region.geo, entry }]);
	}
	for (const same of models.values()) same.sort((a, b) => bedrockGeoRank(a.geo) - bedrockGeoRank(b.geo));
	regionsOf.set(entries, models);
	return models;
}

/** The same Bedrock model in every region the accounts list it for, `global` first; empty when there is no choice. */
export function regionEntries(entries: readonly ModelEntry[], entry: ModelEntry | null): ModelRegion[] {
	const base = entry && bedrockModelRegion(entry.option)?.base;
	const same = (base && regionsByModel(entries).get(base)) || [];
	return same.length > 1 ? same : [];
}

/**
 * A picked row as the lists stand now, null when none has its model any more. A Bedrock row stands for the model in every
 * region: with it come the accounts that list it for another region only, even once the row's own region is gone.
 */
export function rowAcrossRegions(entries: readonly ModelEntry[], row: ModelEntry): ModelEntry | null {
	const base = bedrockModelRegion(row.option)?.base;
	const entry = entries.find(({ key }) => key === row.key) ?? (base ? entries.find(({ option }) => bedrockModelRegion(option)?.base === base) : undefined);
	if (!entry) return null;
	const routes = [...entry.routes];
	for (const region of regionEntries(entries, entry)) {
		const accounts = new Set(routes.filter(({ option }) => !option.unlisted).map(({ account }) => account.id));
		routes.push(...region.entry.routes.filter(({ key, account }) => !accounts.has(account.id) && !routes.some((route) => route.key === key)));
	}
	return routes.length > entry.routes.length ? { ...entry, label: withoutRegionName(entry.label), routes } : entry;
}

/** The other regions one account lists this Bedrock model for. The bare id is left out: AWS refuses current models by it. */
export function otherModelRegions<T extends HarnessModelRef>(listed: readonly T[], model: HarnessModelRef): { geo: string; model: T }[] {
	const base = bedrockModelRegion(model)?.base;
	return listed
		.flatMap((other) => {
			const region = bedrockModelRegion(other);
			return region?.geo && region.base === base && other.id !== model.id ? [{ geo: region.geo, model: other }] : [];
		})
		.sort((a, b) => bedrockGeoRank(a.geo) - bedrockGeoRank(b.geo));
}

/** One row per Bedrock model, its region picked apart: the row is the current model's own, else in the region it runs in, else the one `accountId` starts on, else the first. */
export function onePerRegionModel(entries: readonly ModelEntry[], current: ModelEntry | null, accountId: string | null): ModelEntry[] {
	const geo = current && bedrockModelRegion(current.option)?.geo;
	const startsOn = (entry: ModelEntry) => entry.routes.some((route) => route.account.id === accountId && route.option.isDefault);
	const models = regionsByModel(entries);
	return withTwinHints(entries.flatMap((entry) => {
		const regions = models.get(bedrockModelRegion(entry.option)?.base ?? "") ?? [];
		if (regions.length < 2) return [entry];
		const own = regions.filter((region) => region.entry.routes.some((route) => route.account.id === accountId));
		const offered = own.length > 0 ? own : regions;
		const shown = regions.find((region) => region.entry.key === current?.key) ?? (geo ? offered.find((region) => region.geo === geo) : undefined) ?? offered.find((region) => startsOn(region.entry)) ?? offered[0];
		if (shown.entry.key !== entry.key) return [];
		return [{ ...entry, label: withoutRegionName(entry.label), ...(regions.some((region) => startsOn(region.entry)) ? { startsHere: true as const } : {}) }];
	}));
}

/**
 * The route a click on the model takes at once: the chat's account stays and so does who pays. Null when the user has to
 * choose, one other route included.
 */
export function directRoute(entry: ModelEntry, current: CurrentRoute | null): ModelRoute | null {
	const mine = entry.routes.filter((route) => route.account.id === current?.accountId);
	if (!current || mine.length === 0) return null;
	const { account } = mine[0];
	const paid = current.model
		? new Set([billingOf(current.model.provider, account.signIns?.find((signIn) => signIn.provider === current.model?.provider) ?? null)])
		: new Set(account.signIns?.map((signIn) => billingOf(signIn.provider, signIn)));
	// With no model yet, an account with one way to pay leaves nothing to choose.
	const kept = paid.size > 1 ? [] : mine.filter((route) => paid.has(route.billing));
	return kept.length === 1 ? kept[0] : (kept.find((route) => route.option.provider === current.model?.provider) ?? null);
}

/** The accounts that may serve a model but cannot say; without `entry`, of all accounts. */
export interface UnroutedAccounts {
	loading: HarnessComposerAccount[];
	/** Could not be read, so they may serve it. */
	unknown: HarnessComposerAccount[];
}

export function unroutedAccounts(lists: readonly AccountModelList[], entry: ModelEntry | null): UnroutedAccounts {
	const result: UnroutedAccounts = { loading: [], unknown: [] };
	const provider = entry && providerFamily(entry.option.provider);
	for (const { account, status, models } of lists) {
		if (!account.signedIn || entry?.routes.some((route) => route.account.id === account.id)) continue;
		if (status === "loading") result.loading.push(account);
		else if (status === "failed" || models?.some((option) => option.unconfirmed && (!provider || providerFamily(option.provider) === provider))) result.unknown.push(account);
	}
	return result;
}

/** How many models the panel offers before "All models…" when no GPT class leads it. */
const SHORTLIST_SIZE = 4;
const SHORTLIST_MAX = 6;

/**
 * The quick rows: the newest of each GPT class, else the chat account's first few, one per Claude family; the chat
 * account's default; then, for a provider with no row yet, the model dev3 would start on.
 */
export function quickEntries(entries: readonly ModelEntry[], accountId: string | null): ModelEntry[] {
	const classes = newestPerGptClass(entries.map((entry) => ({ id: entry.option.id, name: entry.option.name, entry }))).map(({ entry }) => entry);
	const own = entries.filter((entry) => entry.routes.some((route) => route.account.id === accountId));
	const isDefault = (entry: ModelEntry) => entry.startsHere || entry.routes.some((route) => route.account.id === accountId && route.option.isDefault);
	const first = () => newestPerClaudeFamily((own.length > 0 ? own : entries).map((entry) => ({ id: entry.option.id, entry })), ({ entry }) => isDefault(entry)).map(({ entry }) => entry);
	const lead = classes.length > 0 ? classes : first().slice(0, SHORTLIST_SIZE);
	const rows = new Set([...lead, ...own.filter(isDefault)]);
	for (const section of new Set(entries.map((entry) => entry.section))) {
		if ([...rows].some((entry) => entry.section === section)) continue;
		const models = entries.filter((entry) => entry.section === section).map((entry) => ({ ...entry.option, selector: entry.key, entry }));
		rows.add(dev3ModelOrder(models, null)[0].entry);
	}
	return [...rows].slice(0, SHORTLIST_MAX);
}

/** Rows whose GPT class has a newer version among them: a late list adds the newer one below instead of moving a row. */
export function supersededKeys(rows: readonly ModelEntry[]): Set<string> {
	const classed = rows.flatMap((row) => {
		const model = gptClassOf(row.option);
		return model ? [{ row, ...model }] : [];
	});
	return new Set(classed.filter((old) => classed.some((other) => other.gptClass === old.gptClass && compareVersions(other.version, old.version) > 0)).map(({ row }) => row.key));
}

const BARE_WORDS: AccountLabelWords = { apiKey: (provider) => `${provider} key`, awsProfile: String, personal: "", team: String, unnamedTeam: "", unknown: "", signInAgain: "", borrowed: "", ownName: String };

/** What an account is signed in with and the user's own name for it, without whose sign-in it is. */
function bareName(account: NamedAccount, provider: string | null): string {
	const { signIns, ownName } = accountLabel(BARE_WORDS, account, provider);
	return JSON.stringify([signIns.map((parts) => parts[0].text), ownName]);
}

/** Numbers accounts of one kind, whatever else differs: streamer mode blurs the emails that would tell them apart. */
export function accountOrdinal<T extends NamedAccount & { id: string }>(accounts: readonly T[], account: T, provider: string | null = null): number | null {
	const name = bareName(account, provider);
	const serves = (other: NamedAccount) => !provider || !!signInOf(other.signIns, provider);
	const twins = accounts.filter((other) => other.id === account.id || (serves(other) === serves(account) && bareName(other, provider) === name));
	return twins.length > 1 ? twins.findIndex((other) => other.id === account.id) + 1 : null;
}
