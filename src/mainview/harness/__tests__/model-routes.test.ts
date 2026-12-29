import { describe, expect, it } from "vitest";
import type { HarnessSignIn } from "../../../shared/harness-accounts";
import type { HarnessComposerAccount, HarnessModelOption } from "../../../shared/harness-conversation";
import type { AccountModelList, HarnessListStatus } from "../model-lists";
import { accountOrdinal, directRoute, modelEntries, modelsForSignIn, modelUnder, onlyOnApiKey, onePerRegionModel, otherModelRegions, quickEntries, regionEntries, unroutedAccounts } from "../model-routes";

const option = (ref: string, name: string, extra: Partial<HarnessModelOption> = {}): HarnessModelOption => {
	const slash = ref.indexOf("/");
	return { provider: ref.slice(0, slash), id: ref.slice(slash + 1), name, ...extra };
};
const oauth = (provider: string): HarnessSignIn => ({ provider, type: "oauth" });
const key = (provider: string): HarnessSignIn => ({ provider, type: "api_key" });
const list = (id: string, signIns: HarnessSignIn[], models: HarnessModelOption[] | null, status: HarnessListStatus = "ready", account: Partial<HarnessComposerAccount> = {}): AccountModelList => ({
	account: { id, label: id, signedIn: true, signIns, ...account },
	status,
	models,
});

const A = list("a", [oauth("openai-codex")], [option("openai-codex/gpt-6.3-astra", "GPT-6.3 Astra", { isDefault: true }), option("openai-codex/gpt-6-terra", "GPT-6 Terra")]);
const B = list("b", [oauth("openai")], [option("openai/gpt-6.3-astra", "GPT-6.3 Astra", { isDefault: true }), option("openai/gpt-6.2-sol", "GPT-6.2 Sol")]);
const C = list("c", [oauth("anthropic")], [option("anthropic/claude-opus-5-6", "Claude Opus 5.6", { isDefault: true })]);
const onA = { accountId: "a", model: { provider: "openai-codex", id: "gpt-6.3-astra" } };
const find = (entries: ReturnType<typeof modelEntries>, id: string) => entries.find((entry) => entry.option.id === id)!;

describe("modelEntries", () => {
	it("never sends a shared GPT pick to the subscription when browsing an API key", () => {
		const api = key("openai");
		const paid = list("a", [...A.account.signIns!, api], [...A.models!, ...B.models!]);
		const scope = { accountId: "a", provider: api.provider, type: api.type };
		const rows = modelEntries(modelsForSignIn([paid, B, C], scope), onA);
		expect(rows.map((row) => row.option.id)).toEqual(B.models!.map((model) => model.id));
		const shared = find(rows, onA.model.id);
		expect(directRoute(shared, onA)).toBeNull();
		expect(shared.routes.map((route) => route.key)).toEqual([`a\nopenai/${onA.model.id}`]);
		expect(modelsForSignIn([A, B], scope)).toEqual([]);
	});
	it("routes only to what an account answered: never signed out, still read, failed, unlisted or unconfirmed", () => {
		const opus = option("anthropic/claude-opus-5-6", "Claude Opus 5.6");
		const lists = [
			A,
			list("out", [], [opus], "ready", { signedIn: false }),
			list("loading", [oauth("anthropic")], [opus], "loading"),
			list("failed", [oauth("anthropic")], [opus], "failed"),
			list("lacks", [oauth("anthropic")], [{ ...opus, unlisted: true }]),
			list("unsure", [oauth("anthropic")], [{ ...opus, unconfirmed: true }]),
		];
		expect(modelEntries(lists, onA).map((entry) => entry.option.id)).toEqual(["gpt-6.3-astra", "gpt-6-terra"]);
		const entry = modelEntries([C], null)[0];
		const unrouted = unroutedAccounts([C, ...lists.slice(1)], entry);
		expect(unrouted.loading.map((account) => account.id)).toEqual(["loading"]);
		expect(unrouted.unknown.map((account) => account.id)).toEqual(["failed", "unsure"]);
	});
});

describe("modelUnder", () => {
	const scope = (accountId: string, provider: string) => ({ accountId, provider, type: "oauth" as const });
	const opus = option("anthropic/claude-opus-5-6", "Claude Opus 5.6", { isDefault: true });
	const both = list("both", [oauth("anthropic"), oauth("openai-codex")], [opus, option("openai-codex/gpt-6-terra", "GPT-6 Terra")]);

	it("keeps the model the account has, else starts on that sign-in's own model, never on another sign-in's", () => {
		expect(modelUnder([A, both], scope("both", "openai-codex"), { provider: "openai", id: "gpt-6-terra" })?.provider).toBe("openai-codex");
		expect(modelUnder([A, both], scope("both", "openai-codex"), opus)?.id).toBe("gpt-6-terra");
		expect(modelUnder([A, both], scope("both", "anthropic"), onA.model)?.id).toBe(opus.id);
	});

	it("never leaves an account of several sign-ins to pay with the one that was not picked", () => {
		const unsure = list("both", [key("openai"), oauth("anthropic")], [option("openai/gpt-6.2-sol", "GPT-6.2 Sol", { isDefault: true }), { ...opus, isDefault: undefined, unconfirmed: true }]);
		const noDefault = { ...unsure, models: unsure.models!.map((model) => ({ ...model, isDefault: undefined })) };
		for (const account of [unsure, noDefault]) expect(modelUnder([A, account], scope("both", "anthropic"), onA.model)?.id).toBe(opus.id);
	});

	it("keeps a listed model that could not be confirmed, and a Bedrock model whose region the account lacks", () => {
		const unsure = list("unsure", [oauth("anthropic")], [option("anthropic/claude-sonnet-5-6", "Sonnet", { isDefault: true, unconfirmed: true }), { ...opus, isDefault: undefined, unconfirmed: true }]);
		expect(modelUnder([unsure], scope("unsure", "anthropic"), opus)?.id).toBe(opus.id);
		const aws = list("aws", [key("amazon-bedrock")], [option("amazon-bedrock/global.anthropic.claude-sonnet-5-6", "Sonnet", { isDefault: true }), option("amazon-bedrock/global.anthropic.claude-opus-5-6", "Opus")]);
		expect(modelUnder([aws], { ...scope("aws", "amazon-bedrock"), type: "api_key" }, { provider: "amazon-bedrock", id: "us.anthropic.claude-opus-5-6" })?.id).toBe("global.anthropic.claude-opus-5-6");
		const haiku = list("haiku", [oauth("anthropic")], [opus, option("anthropic/claude-haiku-4-5", "Haiku 4.5")]);
		expect(modelUnder([haiku], scope("haiku", "anthropic"), { provider: "amazon-bedrock", id: "global.anthropic.claude-haiku-4-5-20251001-v1:0" })?.id).toBe("claude-haiku-4-5");
	});

	it("leaves the model to the user when the account names no default", () => {
		const bare = list("bare", [oauth("anthropic")], [{ ...opus, isDefault: undefined }]);
		expect(modelUnder([bare], scope("bare", "anthropic"), onA.model)).toBeNull();
	});
});

it("marks a model as API only while no subscription can run it", () => {
	const paid = list("key", [key("anthropic")], C.models);
	expect(onlyOnApiKey(modelEntries([paid], null)[0])).toBe(true);
	expect(onlyOnApiKey(modelEntries([paid, C], null)[0])).toBe(false);
	const dropped = list("c", [oauth("anthropic")], C.models!.map((model) => ({ ...model, unlisted: true as const })));
	expect(onlyOnApiKey(modelEntries([dropped, paid], { accountId: "c", model: C.models![0] })[0])).toBe(true);
});

describe("directRoute", () => {
	const both = list("a", [oauth("openai-codex"), oauth("anthropic"), key("openai")], [...(A.models ?? []), option("openai/gpt-6.3-astra", "GPT-6.3 Astra"), option("openai/gpt-6.2-sol", "GPT-6.2 Sol"), option("anthropic/claude-opus-5-6", "Claude Opus 5.6")]);

	it("stays on the chat's account when it serves the model on the same kind of payment", () => {
		const entries = modelEntries([both, B], onA);
		expect(directRoute(find(entries, "gpt-6-terra"), onA)?.option.provider).toBe("openai-codex");
		expect(directRoute(find(entries, "claude-opus-5-6"), onA)?.account.id).toBe("a");
		expect(directRoute(find(entries, "gpt-6.3-astra"), onA)?.option.provider).toBe("openai-codex");
	});

	it("asks when only an API key or another account serves it, even as the one route", () => {
		expect(directRoute(find(modelEntries([both], onA), "gpt-6.2-sol"), onA)).toBeNull();
		expect(directRoute(find(modelEntries([A, B], onA), "gpt-6.2-sol"), onA)).toBeNull();
		expect(directRoute(find(modelEntries([C], null), "claude-opus-5-6"), null)).toBeNull();
	});
});

it("numbers accounts with one label even when their emails differ, as streamer mode blurs those", () => {
	const twin = (id: string) => ({ id, label: "ChatGPT", email: `${id}@example.test`, signedIn: true });
	const accounts = [twin("1"), { ...twin("2"), label: "Work" }, twin("3")];
	expect(accounts.map((account) => accountOrdinal(accounts, account))).toEqual([1, null, 2]);
});

describe("a Bedrock model in several regions", () => {
	const bedrock = (id: string, name: string) => option(`amazon-bedrock/${id}`, name);
	const models = [bedrock("anthropic.claude-opus-5-5", "Claude Opus 5.5"), bedrock("us.anthropic.claude-opus-5-5", "Claude Opus 5.5 (US)"), bedrock("global.anthropic.claude-opus-5-5", "Claude Opus 5.5 (Global)"), bedrock("global.anthropic.claude-sonnet-5-5", "Claude Sonnet 5.5 (Global)"), bedrock("us.anthropic.claude-sonnet-5-5", "Claude Sonnet 5.5 (US)")];
	const entries = modelEntries([C, list("aws", [key("amazon-bedrock")], models)], null);

	it("takes one row, stays in the region the user is in, and loses no region", () => {
		const ids = (current: string | null) => onePerRegionModel(entries, current ? find(entries, current) : null, null).map(({ option: { id } }) => id);
		expect(ids(null)).toEqual(["claude-opus-5-6", "global.anthropic.claude-opus-5-5", "global.anthropic.claude-sonnet-5-5"]);
		expect(ids("us.anthropic.claude-opus-5-5")).toEqual(["claude-opus-5-6", "us.anthropic.claude-opus-5-5", "us.anthropic.claude-sonnet-5-5"]);
		expect(regionEntries(entries, find(entries, "us.anthropic.claude-opus-5-5")).map(({ geo }) => geo)).toEqual(["global", "us", null]);
		expect(regionEntries(entries, find(entries, "claude-opus-5-6"))).toEqual([]);
	});

	it("shows the region the account starts on, and tells a Bedrock model from the direct one of the same name", () => {
		const start = { ...bedrock("us.anthropic.claude-opus-5-6", "Claude Opus 5.6 (US)"), isDefault: true as const };
		const lists = [list("claude", [oauth("anthropic")], [option("anthropic/claude-opus-5-6", "Claude Opus 5.6")]), list("aws", [key("amazon-bedrock")], [bedrock("global.anthropic.claude-opus-5-6", "Claude Opus 5.6 (Global)"), start])];
		const rows = onePerRegionModel(modelEntries(lists, null), null, "aws");
		expect(rows.map(({ option: { id }, hint }) => [id, hint])).toEqual([["claude-opus-5-6", expect.any(String)], ["us.anthropic.claude-opus-5-6", expect.any(String)]]);
	});

	it("keeps the account's default among the quick rows when the chat is in another region", () => {
		const at = (geo: string, model: string, extra = {}) => option(`amazon-bedrock/${geo}.anthropic.${model}`, model, extra);
		const entries = modelEntries([list("aws", [key("amazon-bedrock")], [at("global", "claude-opus-5-5"), at("us", "claude-opus-5-5"), at("global", "claude-opus-5-1", { isDefault: true }), at("us", "claude-opus-5-1")])], null);
		const quick = quickEntries(onePerRegionModel(entries, find(entries, "us.anthropic.claude-opus-5-5"), "aws"), "aws");
		expect(quick.map(({ option: { id } }) => id)).toContain("us.anthropic.claude-opus-5-1");
	});

	it("offers a refused model's other regions, never another model", () => {
		expect(otherModelRegions(models, { provider: "amazon-bedrock", id: "us.anthropic.claude-opus-5-5" }).map(({ model }) => model.id)).toEqual(["global.anthropic.claude-opus-5-5"]);
	});
});
