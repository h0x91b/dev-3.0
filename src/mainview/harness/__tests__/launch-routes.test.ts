import { AUTO_ACCOUNT_ID, UNPICKED_ACCOUNT_ID } from "../../../shared/agent-accounts";
import type { HarnessComposerAccount, HarnessModelOption } from "../../../shared/harness-conversation";
import { autoModel, autoOffered, launchPick, launchProblem, type LaunchAccount } from "../launch-routes";
import type { AccountModelList, HarnessListStatus } from "../model-lists";
import { modelEntries } from "../model-routes";

type SignIns = NonNullable<HarnessComposerAccount["signIns"]>;
const account = (id: string, ...signIns: [string, "oauth" | "api_key"][]): HarnessComposerAccount => ({
	id, label: id, email: null, signedIn: signIns.length > 0, signIns: signIns.map(([provider, type]) => ({ provider, type })) as SignIns,
});
const option = (provider: string, id: string, extra: Partial<HarnessModelOption> = {}): HarnessModelOption => ({ provider, id, name: id, ...extra });
const list = (owner: HarnessComposerAccount, models: HarnessModelOption[] | null, status: HarnessListStatus = "ready"): AccountModelList => ({ account: owner, status, models });

const opus = option("anthropic", "opus");
const gpt = option("openai", "gpt");
const mixed = account("mixed", ["anthropic", "oauth"], ["openai", "api_key"]);
const claude = account("claude", ["anthropic", "oauth"]);
const chatgpt = account("chatgpt", ["openai", "oauth"]);
const codex = account("codex", ["openai-codex", "oauth"]);
const billing = account("billing", ["anthropic", "api_key"]);

const pinned = (owner: HarnessComposerAccount): LaunchAccount => ({ stored: owner.id, account: owner });
const auto: LaunchAccount = { stored: AUTO_ACCOUNT_ID, account: null };
const entryOf = (lists: AccountModelList[], id: string) => modelEntries(lists, null).find((entry) => entry.option.id === id)!;

describe("launchPick", () => {
	it("keeps the account that serves the model on the same payment", () => {
		const entry = entryOf([list(claude, [opus]), list(mixed, [opus, gpt])], "opus");
		expect(launchPick(entry, pinned(claude), opus)).toEqual({ model: { provider: "anthropic", id: "opus" } });
	});

	it("takes the only other subscription, but never picks between two", () => {
		const one = entryOf([list(chatgpt, [gpt]), list(claude, [opus]), list(billing, [opus])], "opus");
		expect(launchPick(one, pinned(chatgpt), gpt).accountId).toBe("claude");
		const two = entryOf([list(chatgpt, [gpt]), list(claude, [opus]), list(mixed, [opus])], "opus");
		expect(launchPick(two, pinned(chatgpt), gpt).accountId).toBe(UNPICKED_ACCOUNT_ID);
	});

	it("never moves a launch onto an API key by itself, within one account or to another", () => {
		const lists = [list(mixed, [opus, gpt]), list(chatgpt, null, "failed"), list(billing, [opus])];
		expect(launchPick(entryOf(lists, "gpt"), pinned(mixed), opus)).toEqual({ accountId: UNPICKED_ACCOUNT_ID, model: { provider: "openai", id: "gpt" } });
		expect(launchPick(entryOf([list(billing, [opus])], "opus"), pinned(chatgpt), gpt).accountId).toBe(UNPICKED_ACCOUNT_ID);
	});

	it("goes back from an API key to the same account's subscription without asking", () => {
		expect(launchPick(entryOf([list(mixed, [opus, gpt]), list(claude, [opus])], "opus"), pinned(mixed), gpt)).toEqual({ model: { provider: "anthropic", id: "opus" } });
	});

	it("keeps Auto while a subscription serves the model, and drops it when only a key does", () => {
		expect(launchPick(entryOf([list(claude, [opus]), list(mixed, [opus])], "opus"), auto, gpt)).toEqual({ model: { provider: "anthropic", id: "opus" } });
		expect(launchPick(entryOf([list(billing, [opus])], "opus"), auto, gpt).accountId).toBe(UNPICKED_ACCOUNT_ID);
	});
});

describe("Auto", () => {
	it("is offered for two subscriptions under one provider key, API keys not counted", () => {
		expect(autoOffered(entryOf([list(claude, [opus]), list(billing, [opus])], "opus"))).toBe(false);
		expect(autoOffered(entryOf([list(claude, [opus]), list(mixed, [opus])], "opus"))).toBe(true);
	});

	it("balances under the key most subscriptions have", () => {
		const second = account("codex-2", ["openai-codex", "oauth"]);
		const entry = entryOf([list(chatgpt, [gpt]), list(codex, [option("openai-codex", "gpt")]), list(second, [option("openai-codex", "gpt")])], "gpt");
		expect(autoModel(entry)).toEqual({ provider: "openai-codex", id: "gpt" });
	});
});

describe("launchProblem", () => {
	const check = (lists: AccountModelList[], current: LaunchAccount, model = opus, preview: Parameters<typeof launchProblem>[0]["preview"] = null) =>
		launchProblem({ accounts: lists.map((item) => item.account), lists, entry: modelEntries(lists, current.account ? { accountId: current.account.id, model } : null).find((entry) => entry.option.id === model.id) ?? null, current, model, preview });
	const gone: LaunchAccount = { stored: "deleted", account: null };

	it("names each reason a launch cannot start", () => {
		expect(check([list(account("empty"), null, "loading")], gone)).toBe("no-account");
		expect(check([list(claude, [opus])], gone)).toBe("removed");
		expect(check([list(claude, [opus]), list(account("empty"), null, "loading")], pinned(account("empty")))).toBe("signed-out");
		expect(check([list(claude, [opus])], { stored: UNPICKED_ACCOUNT_ID, account: null })).toBe("unpicked");
		expect(check([list(claude, [opus]), list(chatgpt, [gpt])], pinned(chatgpt))).toBe("not-served");
		expect(check([list(chatgpt, [gpt])], pinned(chatgpt))).toBe("nobody-serves");
		// The same GPT model, but Codex was a subscription and this is an OpenAI API key.
		const key = account("key", ["openai", "api_key"]);
		expect(check([list(key, [gpt])], pinned(key), option("openai-codex", "gpt"))).toBe("other-payer");
		expect(check([list(chatgpt, [gpt])], pinned(chatgpt), option("openai-codex", "gpt"))).toBeNull();
		expect(check([list(claude, [opus])], auto, opus, { ok: false, why: "limits", earliestResetAt: null, message: "", accounts: [] })).toBe("auto");
	});

	it("never calls an unread list a refusal", () => {
		expect(check([list(claude, null, "loading")], pinned(claude))).toBeNull();
		expect(check([list(claude, null, "failed")], pinned(claude))).toBeNull();
		expect(check([list(claude, null, "loading"), list(chatgpt, [gpt])], pinned(chatgpt))).toBe("checking");
		expect(check([list(claude, [opus]), list(mixed, [opus])], auto)).toBeNull();
	});
});
