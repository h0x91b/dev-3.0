import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runScenarioInMemory } from "../fixtures/in-memory";

let observed: unknown;
beforeAll(async () => {
	observed = await runScenarioInMemory("account-provider-gone");
}, IN_MEMORY_LIMIT_MS);

describe("a model whose provider the account no longer has", () => {
	type Paid = string[] | string;
	const gone = () => (observed as {
		pins: Record<"exact" | "otherKey" | "otherSubscription" | "codexToOpenaiKey" | "codexToOpenai" | "openaiToCodex", Paid>;
		defaults: Record<"settingsModel" | "startupModel" | "noModel", Paid>;
		chats: Record<"first" | "next" | "restarted" | "retried" | "signedInAgain" | "keyOfTheSameProvider" | "keyAllowed", Paid>;
		auto: { first: Paid; signedOut: Paid; onKey: { send: Paid; retry: Paid; wake: string }; worker: object; modeKeepsAuto: boolean; byHand: object; codex: Paid; codexToOpenai: Paid; codexToKey: Paid };
		children: Record<string, object>;
		rolePay: Record<string, { payer: string[]; sent: Partial<Record<string, number>>; ends: string[] }>;
		midway: Record<string, object>;
		cleanups: Record<"onPlan" | "onKey", { sent: Paid; answer: string }>;
	});
	const signedOut = (provider: string) => expect.stringMatching(new RegExp(`^nothing: This account is not signed in to ${provider}`));
	const asksAboutKey = expect.stringMatching(/^nothing: This chat was on a subscription, and an API key would now pay for it/);
	const needsPlan = expect.stringMatching(/no (Claude|ChatGPT \(Codex\)) subscription signed in now/);

	it("is never sent on another provider that has the same model id, whether a key or a subscription pays there", () => {
		const { exact, otherKey, otherSubscription } = gone().pins;
		expect({ exact, otherKey, otherSubscription }).toEqual({ exact: ["claude"], otherKey: signedOut("Claude"), otherSubscription: signedOut("acme") });
	});

	it("moves between ChatGPT's two keys onto a subscription, both ways, and never onto an OpenAI API key", () => {
		const { codexToOpenai, openaiToCodex, codexToOpenaiKey } = gone().pins;
		expect({ codexToOpenai, openaiToCodex, codexToOpenaiKey }).toEqual({ codexToOpenai: ["chatgpt"], openaiToCodex: ["codex"], codexToOpenaiKey: signedOut("ChatGPT") });
	});

	it("holds a launch without a dialog to the model that is named; one that names none takes what the account has", () => {
		expect(gone().defaults).toEqual({ settingsModel: signedOut("Claude"), startupModel: signedOut("Claude"), noModel: ["acmeKey"] });
	});

	it("stops a running chat, its restart and its retry until the sign-in is back, and asks before a key at that provider pays", () => {
		// `keyAllowed`: the user said yes. The message sent now goes, and the one a refused restart had left in the queue.
		expect(gone().chats).toEqual({ first: ["claude"], next: signedOut("Claude"), restarted: signedOut("Claude"), retried: signedOut("Claude"), signedInAgain: ["claude"], keyOfTheSameProvider: asksAboutKey, keyAllowed: ["claudeKey", "claudeKey"] });
	});

	it("keeps Auto on a subscription at every turn, even at the same provider, until the user picks the key by hand", () => {
		const { auto } = gone();
		expect(auto).toEqual({
			first: ["claude"], signedOut: needsPlan, onKey: { send: needsPlan, retry: needsPlan, wake: needsPlan },
			worker: { outcome: "error", error: expect.stringContaining("on a subscription only"), sent: 0 },
			modeKeepsAuto: true, byHand: { auto: false, mode: "dev3-ask-changes", send: ["claudeKey"] },
			codex: ["codex"], codexToOpenai: ["chatgpt"], codexToKey: needsPlan,
		});
	});

	it.each([
		["auto", needsPlan],
		["pin", asksAboutKey],
	])("sends no further request of a running turn (%s) once its sign-in becomes a key, and compacts on the plan only", (from, compactedOnKey) => {
		expect(gone().midway[from]).toEqual({ changed: ["claude"], error: expect.stringContaining("no longer on one on this account"), planBack: ["claude"], compacted: ["claude", "claude"], compactedOnKey });
	});

	it("sends nothing on the key after the agent cleaned its context up in a turn", () => {
		const answer = expect.stringMatching(/^Queued 1 edit/);
		expect(gone().cleanups).toEqual({ onPlan: { sent: ["claude", "claude"], answer }, onKey: { sent: ["claude"], answer } });
	});

	it("starts a subagent that waited past its parent's end on the subscription, and still asks for it", () => {
		expect(gone().children.plan).toEqual({
			queued: ["first:running", "second:queued"], sent: ["claude"], second: { outcome: "settled" }, question: { from: "second", ranUnasked: false }, payer: [], ran: true,
			kept: [], heard: ["first", "second"], mode: "dev3-ask-changes",
		});
	});

	it.each([
		["sameProviderKey", { outcome: "aborted", error: expect.stringContaining("The user cancelled") }, ["api-key: api"]],
		["otherKey", { outcome: "error", error: expect.stringContaining("signed out of Claude") }, []],
		["pinOtherKey", { outcome: "error", error: expect.stringContaining("signed out of Claude") }, []],
	])("sends nothing for a waiting subagent, nor for the turn its result wakes, once the subscription is gone (%s), and loses no result", (left, second, payer) => {
		expect(gone().children[left]).toEqual({
			queued: ["first:running", "second:queued"], sent: [], second, question: null, payer, ran: false,
			kept: ["first", "second"], heard: ["first", "second"], mode: "dev3-ask-changes",
		});
	});

	// `sent` counts requests by who paid; the chat's own number depends on how its children's results arrive.
	it("holds a role on a subscription to it under a chat that pays by key", () => {
		expect(gone().rolePay.planUnderKey).toEqual({ payer: [], sent: { acmeKey: expect.any(Number), claude: 2 }, ends: ["first settled", "second settled"] });
	});

	it("asks before a key pays for a waiting role whose sign-in became one, though its chat pays by key", () => {
		expect(gone().rolePay.planUnderKeyQueued).toEqual({ payer: ["api-key: api"], sent: { acmeKey: expect.any(Number), claude: 1 }, ends: ["first settled", expect.stringMatching(/^second aborted: The user cancelled/)] });
	});

	it("sends no further request of a running role once its sign-in becomes a key", () => {
		expect(gone().rolePay.planUnderKeyMidRun).toEqual({ payer: [], sent: { acmeKey: expect.any(Number), claude: 2 }, ends: ["first settled", expect.stringMatching(/^second error: This subagent's role runs on a subscription only, .*no longer on one/)] });
	});

	it("runs a role the user put on a key under a chat on Auto, also once that chat's own subscription is gone", () => {
		const { keyUnderAuto, keyUnderAutoQueued } = gone().rolePay;
		for (const pay of [keyUnderAuto, keyUnderAutoQueued]) {
			expect(pay.sent).toEqual({ claude: expect.any(Number), openaiKey: 2 });
			expect(pay.ends.map((end) => end.split(" ")[1])).toEqual(["settled", "settled"]);
		}
	});
});
