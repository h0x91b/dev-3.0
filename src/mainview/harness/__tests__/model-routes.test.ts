import { describe, expect, it } from "vitest";
import type { HarnessSignIn } from "../../../shared/harness-accounts";
import type { HarnessComposerAccount, HarnessModelOption } from "../../../shared/harness-conversation";
import type { AccountModelList, HarnessListStatus } from "../model-lists";
import { accountOrdinal, directRoute, modelEntries, quickEntries, supersededKeys, unroutedAccounts } from "../model-routes";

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
const routesOf = (entry: { routes: { account: { id: string }; option: { provider: string } }[] }) => entry.routes.map((route) => `${route.account.id}:${route.option.provider}`);

describe("modelEntries", () => {
	it("joins the accounts' lists into one, each route under its account's own key", () => {
		const entries = modelEntries([C, B, A], onA);
		expect(entries.map((entry) => entry.label)).toEqual(["GPT-6.3 Astra", "GPT-6 Terra", "Claude Opus 5.6", "GPT-6.2 Sol"]);
		expect(routesOf(find(entries, "gpt-6.3-astra"))).toEqual(["a:openai-codex", "b:openai"]);
		expect(routesOf(find(entries, "gpt-6.2-sol"))).toEqual(["b:openai"]);
	});

	it("merges no other pair of providers, and tells models of one name apart", () => {
		const bedrock = list("d", [key("amazon-bedrock")], [option("amazon-bedrock/claude-opus-5-6", "Claude Opus 5.6"), option("amazon-bedrock/us.claude-opus-5-6", "Claude Opus 5.6")]);
		const entries = modelEntries([C, bedrock], null);
		expect(entries).toHaveLength(3);
		expect(entries.map((entry) => entry.hint)).toEqual(["Claude", "claude-opus-5-6", "us.claude-opus-5-6"]);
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
		const unrouted = unroutedAccounts([C, ...lists], entry, "a");
		expect(unrouted.loading.map((account) => account.id)).toEqual(["loading"]);
		expect(unrouted.unknown.map((account) => account.id)).toEqual(["failed", "unsure"]);
		expect(unrouted.without.map(({ account, reason }) => [account.id, reason])).toEqual([["out", "signed-out"], ["lacks", "no-model"]]);
		expect(unroutedAccounts([A], entry, null).without).toEqual([{ account: A.account, reason: "no-sign-in" }]);
	});

	it("keeps the chat's own unconfirmed models and its unlisted pick, but offers it no other unlisted one", () => {
		const own = list("own", [oauth("anthropic")], [option("anthropic/held", "Held", { unlisted: true }), option("anthropic/gone", "Gone", { unlisted: true }), option("anthropic/maybe", "Maybe", { unconfirmed: true })], "failed");
		expect(modelEntries([own], { accountId: "own", model: { provider: "anthropic", id: "held" } }).map((entry) => entry.label)).toEqual(["Held", "Maybe"]);
	});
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

	it("asks between two API keys of different providers", () => {
		const keys = list("k", [key("openai"), key("anthropic")], [option("openai/gpt-6.2-sol", "Sol"), option("anthropic/claude-opus-5-6", "Opus")]);
		const current = { accountId: "k", model: { provider: "openai", id: "gpt-6.2-sol" } };
		expect(directRoute(find(modelEntries([keys], current), "claude-opus-5-6"), current)).toBeNull();
	});

	it("with no model yet, applies on an account with one way to pay and asks on one with several", () => {
		const fresh = { accountId: "a", model: null };
		expect(directRoute(find(modelEntries([A], fresh), "gpt-6-terra"), fresh)?.account.id).toBe("a");
		expect(directRoute(find(modelEntries([both], fresh), "gpt-6-terra"), fresh)).toBeNull();
	});
});

describe("quickEntries", () => {
	it("leads with the newest of each GPT class over all accounts, then each account's default", () => {
		expect(quickEntries(modelEntries([A, B, C], onA), "a").map((entry) => entry.label)).toEqual(["GPT-6.3 Astra", "GPT-6.2 Sol", "GPT-6 Terra", "Claude Opus 5.6"]);
	});
});

describe("supersededKeys", () => {
	it("marks the older of two versions of one GPT class, and no other model", () => {
		const rows = modelEntries([list("k", [key("openai")], [option("openai/gpt-6-luna", "GPT-6 Luna"), option("openai/gpt-6.2-sol", "GPT-6.2 Sol")]), list("b", [oauth("openai")], [option("openai/gpt-6.2-luna", "GPT-6.2 Luna")]), C], null);
		expect([...supersededKeys(rows)]).toEqual(["openai/gpt-6-luna"]);
	});
});

it("numbers accounts with one label even when their emails differ, as streamer mode blurs those", () => {
	const twin = (id: string) => ({ id, label: "ChatGPT", email: `${id}@example.test`, signedIn: true });
	const accounts = [twin("1"), { ...twin("2"), label: "Work" }, twin("3")];
	expect(accounts.map((account) => accountOrdinal(accounts, account))).toEqual([1, null, 2]);
});
