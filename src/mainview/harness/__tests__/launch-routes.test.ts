import { UNPICKED_ACCOUNT_ID } from "../../../shared/agent-accounts";
import type { HarnessComposerAccount, HarnessModelOption } from "../../../shared/harness-conversation";
import { launchPick, launchRoute, type LaunchAccount } from "../launch-routes";
import type { AccountModelList, HarnessListStatus } from "../model-lists";
import { modelEntries } from "../model-routes";

type SignIns = NonNullable<HarnessComposerAccount["signIns"]>;
const account = (id: string, ...signIns: [string, "oauth" | "api_key"][]): HarnessComposerAccount => ({
	id, label: id, signedIn: signIns.length > 0, signIns: signIns.map(([provider, type]) => ({ provider, type })) as SignIns,
});
const option = (provider: string, id: string, extra: Partial<HarnessModelOption> = {}): HarnessModelOption => ({ provider, id, name: id, ...extra });
const list = (owner: HarnessComposerAccount, models: HarnessModelOption[] | null, status: HarnessListStatus = "ready"): AccountModelList => ({ account: owner, status, models });

const opus = option("anthropic", "opus");
const opusRef = { provider: "anthropic", id: "opus" };
const gpt = option("openai", "gpt");
const mixed = account("mixed", ["anthropic", "oauth"], ["openai", "api_key"]);
const claude = account("claude", ["anthropic", "oauth"]);
const chatgpt = account("chatgpt", ["openai", "oauth"]);
account("codex", ["openai-codex", "oauth"]);
const billing = account("billing", ["anthropic", "api_key"]);

const pinned = (owner: HarnessComposerAccount): LaunchAccount => ({ stored: owner.id, account: owner, auto: false });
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

	it("leaves an unnamed launch to its provider's setting: a subscription on Auto, a key only where that key is set", () => {
		const entry = entryOf([list(billing, [opus]), list(claude, [opus])], "opus");
		const unnamed = (bySettings: LaunchAccount["bySettings"], owner: HarnessComposerAccount | null): LaunchAccount => ({ stored: undefined, account: owner, auto: !owner, bySettings });
		expect(launchPick(entry, unnamed({}, null), null)).toEqual({ model: opusRef });
		expect(launchRoute(entry, unnamed({ anthropic: { accountId: "billing", key: true } }, billing), opus)?.billing).toBe("api:anthropic");
		expect(launchRoute(entry, unnamed({ anthropic: { accountId: "billing" } }, billing), opus)).toBeNull();
	});
});

