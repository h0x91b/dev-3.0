import type { HarnessProviderFailure } from "../../../shared/harness-provider-failure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessComposerAccount, HarnessModelOption } from "../../../shared/harness-conversation";
import type { SubagentAccounts, SubagentRoleChoices, SubagentRoute, SubagentSetupItem } from "../../../shared/harness-subagent-roles";
import type { HarnessAccountWorker } from "../account-worker";
import { noteHarnessAccountRefused, _resetUsageReadings } from "../usage-readings";
import type { HarnessUsageReading } from "../../../shared/harness-usage";
import { _setHarnessAutoDeps, harnessAccountOut, pickHarnessAutoAccount, previewHarnessAutoAccount, releaseHarnessAutoReservation } from "../auto-account";
import { type RoutedChat, SubagentRouting } from "../subagent-routing";

const OPUS = { provider: "anthropic", id: "opus" };
const TERRA = { provider: "openai", id: "terra" };
const BEDROCK = { provider: "amazon-bedrock", id: "global.opus" };
const levels = { thinkingLevels: ["low", "high"] as HarnessModelOption["thinkingLevels"] };
const opusOption: HarnessModelOption = { ...OPUS, name: "Opus", images: true, ...levels };
const terraOption: HarnessModelOption = { ...TERRA, name: "Terra", ...levels };
const bedrockOption: HarnessModelOption = { ...BEDROCK, name: "Opus on Bedrock", ...levels };

const account = (id: string, provider: string, type: "oauth" | "api_key" = "oauth", email = `${id}@example.test`): HarnessComposerAccount => ({
	id, label: `Account ${id}`, signedIn: true, signIns: [{ provider, type, email }],
});

const HOUR = 3_600_000;
/** Percent used of the 5-hour and the weekly window; `age`: hours since it was read. The 5-hour one resets an hour after that. */
const used = (short: number, weekly = 10, age = 0): HarnessUsageReading => ({
	capturedAt: Date.now() - age * HOUR,
	windows: [
		{ id: "five_hour", usedPercent: short, resetsAt: Date.now() + (1 - age) * HOUR, windowMinutes: 300 },
		{ id: "seven_day", usedPercent: weekly, resetsAt: Date.now() + 72 * HOUR, windowMinutes: 10_080 },
	],
});

/** On the launch's real Auto, over the accounts, models and readings of `state`. */
function setup(options: { shared?: SubagentRoleChoices; chat?: SubagentRoleChoices } = {}) {
	const state = {
		accounts: [account("claude", "anthropic"), account("gpt", "openai")],
		models: { claude: [opusOption], gpt: [terraOption] } as Record<string, HarnessModelOption[]>,
		shared: options.shared ?? {},
		chosen: {} as SubagentAccounts,
		readings: {} as Record<string, HarnessUsageReading>,
		chatAccount: null as string | null,
		opened: [] as [string, string][],
	};
	_setHarnessAutoDeps({ accounts: async () => ({ accounts: state.accounts }), models: async (id) => state.models[id] ?? [], reading: (id) => state.readings[id] ?? null, subscription: () => null, excluded: async () => new Set() });
	const routing = new SubagentRouting({
		accounts: async () => state.accounts,
		models: async (id) => state.models[id] ?? [],
		worker: async (id, set) => {
			state.opened.push([id, set]);
			return { id } as unknown as HarnessAccountWorker;
		},
		shared: () => state.shared,
		saveShared: async (change) => {
			state.shared = Object.fromEntries(Object.entries({ ...state.shared, ...change }).filter(([, choice]) => choice)) as SubagentRoleChoices;
		},
		chosenAccounts: () => state.chosen,
		saveAccounts: async (change) => (state.chosen = { ...state.chosen, ...change }),
		recheckMs: 5,
		limits: {
			out: harnessAccountOut, noteRefused: noteHarnessAccountRefused, release: releaseHarnessAutoReservation,
			auto: (request, reserveAs) => (reserveAs === null ? previewHarnessAutoAccount(request) : pickHarnessAutoAccount({ ...request, reservationKey: reserveAs })),
		},
	});
	const chatOf = (id: string, choices: SubagentRoleChoices = {}) => {
		const chat = { choices, seen: [] as SubagentSetupItem[][] };
		const routed: RoutedChat = {
			id,
			account: async () => state.chatAccount,
			choices: async () => chat.choices,
			saveChoices: async (change) => (chat.choices = { ...chat.choices, ...change }),
			images: async (refs) => ({ images: refs.map((ref) => ({ data: ref, mimeType: "image/png" })) }),
			setupChanged: (items) => chat.seen.push(items),
		};
		return { chat, routed };
	};
	/** Several ChatGPT subscriptions beside whatever is there, all with the model. */
	const subscriptions = (...ids: string[]) => {
		state.accounts = ids.map((id) => account(id, "openai"));
		for (const id of ids) state.models[id] = [terraOption];
	};
	return { state, routing, subscriptions, ...chatOf("chat-a", options.chat) };
}

const spawn = (childId: string, role: "worker" | "scout" | "vision", rest = {}) => ({ childId, label: `job ${childId}`, role, ...rest });
const claude = { accountId: "claude", model: OPUS, thinkingLevel: null, payment: "subscription" as const };
const gpt = { accountId: "gpt", model: TERRA, thinkingLevel: "high" as const, payment: "subscription" as const };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
beforeEach(() => _resetUsageReadings());
afterEach(() => _setHarnessAutoDeps({}));

describe("a role with a choice", () => {
	it("asks before the work of the subscription it keeps to is paid by API key", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		state.chosen = { openai: { accountId: "gpt", payment: "subscription", pinned: true } };
		state.accounts[1] = account("gpt", "openai", "api_key");
		void routing.prepare(routed, spawn("1", "worker"));
		await settle();
		expect(routing.setup("chat-a")).toMatchObject([{ account: { why: { code: "api-key" }, options: [{ payment: "api" }] } }]);
	});

	it("tells the agent why, and never the account's name", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		state.models.gpt = [];
		const prepared = await routing.prepare(routed, spawn("1", "worker"));
		expect(prepared).toMatchObject({ ok: false, code: "unavailable" });
		expect(!prepared.ok && prepared.message).not.toContain("Account gpt");
	});
});

describe("Auto", () => {
	const start = ({ routing, routed }: ReturnType<typeof setup>, id = "1") => routing.prepare(routed, spawn(id, "worker"));
	const item = async ({ routing }: ReturnType<typeof setup>) => vi.waitFor(() => {
		const [first] = routing.setup("chat-a");
		expect(first).toBeDefined();
		return first;
	});

	it("takes the subscription with more room without a question, whatever was chosen before there was Auto", async () => {
		const made = setup({ shared: { worker: { ...gpt, accountId: "busy" } }, chat: { worker: { ...gpt, accountId: "gone" } } });
		made.subscriptions("busy", "free", "spent");
		made.state.chosen = { openai: { accountId: "busy", payment: "subscription" } };
		made.state.readings = { busy: used(70), free: used(20), spent: used(100) };
		expect(await start(made)).toMatchObject({ ok: true, route: { accountId: "free", payment: "subscription", auto: true } });
	});

	it("does not put two that start together on one account", async () => {
		const made = setup({ shared: { worker: gpt } });
		made.subscriptions("one", "two");
		made.state.readings = { one: used(10), two: used(10) };
		const started = await Promise.all([start(made, "1"), start(made, "2")]);
		expect(started.map((each) => each.ok && each.route.accountId).sort()).toEqual(["one", "two"]);
	});

	it("starts on readings of yesterday whose 5 hours have passed, and not on a week that is still full", async () => {
		const made = setup({ shared: { worker: gpt } });
		made.subscriptions("week-full", "rested");
		made.state.readings = { "week-full": used(5, 100, 20), rested: used(100, 60, 20) };
		expect(await start(made)).toMatchObject({ ok: true, route: { accountId: "rested" } });
	});

	it("asks nothing about a measured account whose model list could not be confirmed just now", async () => {
		const made = setup({ shared: { worker: gpt } });
		made.subscriptions("one", "two");
		for (const id of ["one", "two"]) made.state.models[id] = [{ ...terraOption, unconfirmed: true }];
		made.state.readings = { one: used(42), two: used(12) };
		expect(await start(made)).toMatchObject({ ok: true, route: { accountId: "two" } });
	});

	it("goes by the chat's own account when nothing was ever measured, and asks when that is no help", async () => {
		const made = setup({ shared: { worker: gpt } });
		made.subscriptions("one", "two");
		made.state.chatAccount = "two";
		expect(await start(made)).toMatchObject({ ok: true, route: { accountId: "two" } });
		made.state.chatAccount = "claude";
		void start(made, "2");
		expect(await item(made)).toMatchObject({ account: { why: { code: "auto-no-data" }, options: [{ accountId: "one" }, { accountId: "two" }] } });
	});

	it("waits when every subscription is spent, never pays by key by itself, and starts once one opens", async () => {
		const made = setup({ shared: { worker: gpt } });
		made.subscriptions("one", "two");
		made.state.accounts.push(account("paid", "openai", "api_key"));
		made.state.models.paid = [terraOption];
		made.state.readings = { one: used(100), two: used(20, 100) };
		const waiting = start(made);
		expect(await item(made)).toMatchObject({ account: { why: { code: "auto-limits", resetsAt: made.state.readings.one.windows[0].resetsAt }, waits: true, options: [{ accountId: "paid", payment: "api" }] } });
		const stop = new AbortController();
		const stopped = made.routing.prepare(made.routed, spawn("2", "worker"), stop.signal);
		await settle();
		stop.abort();
		expect(await stopped).toMatchObject({ ok: false, code: "cancelled" });
		made.state.readings.one = used(5);
		expect(await waiting).toMatchObject({ ok: true, route: { accountId: "one", payment: "subscription" } });
		await vi.waitFor(() => expect(made.routing.setup("chat-a")).toEqual([]));
		expect(made.state.chosen).toEqual({});
	});

	it("takes a key for one start only when that is what the user said, and later ones once they keep to it", async () => {
		const made = setup({ shared: { worker: gpt } });
		made.state.accounts[1] = account("gpt", "openai", "api_key");
		for (const once of [true, undefined]) {
			const waiting = start(made);
			expect(await item(made)).toMatchObject({ account: { why: { code: "key", accountId: "gpt" }, options: [{ payment: "api" }] } });
			await made.routing.answer("chat-a", [{ key: "account:openai", accountId: "gpt", ...(once ? { once } : {}) }], "shared");
			expect(await waiting).toMatchObject({ ok: true, route: { payment: "api" } });
		}
		expect(await start(made, "3")).toMatchObject({ ok: true, route: { payment: "api" } });
	});

	it("leaves the account the user keeps to only on their word", async () => {
		const made = setup({ shared: { worker: gpt } });
		made.subscriptions("mine", "other");
		made.state.readings = { mine: used(80), other: used(5) };
		await made.routing.setAccount("openai", "mine");
		expect(await start(made)).toMatchObject({ ok: true, route: { accountId: "mine" } });
		made.state.readings.mine = used(100);
		const waiting = start(made, "2");
		expect(await item(made)).toMatchObject({ account: { why: { code: "limit" }, options: [{ accountId: "other" }] } });
		await made.routing.setAccount("openai", "auto");
		expect(await waiting).toMatchObject({ ok: true, route: { accountId: "other", auto: true } });
	});
});

describe("the accounts Settings offers", () => {
	it("include a provider's only account when it is paid, which subagents then keep to until Auto is back", async () => {
		const { routing, routed, state } = setup({ shared: { worker: { accountId: "unpicked", model: BEDROCK, thinkingLevel: null, payment: "api", byProvider: true } } });
		state.accounts.push(account("aws", "amazon-bedrock", "api_key"));
		state.models.aws = [bedrockOption];
		const offered = async () => (await routing.settings(routed)).providers;
		const aws = { provider: "amazon-bedrock", options: [{ accountId: "aws", label: "Account aws", payment: "api" }] };
		expect(await offered()).toEqual([{ ...aws, chosen: null }]);
		await routing.setAccount("amazon-bedrock", "aws");
		expect(await offered()).toEqual([{ ...aws, chosen: "aws" }]);
		expect(await routing.prepare(routed, spawn("1", "worker"))).toMatchObject({ ok: true, route: { accountId: "aws", payment: "api" } });
		await routing.setAccount("amazon-bedrock", "auto");
		void routing.prepare(routed, spawn("2", "worker"));
		await settle();
		expect(routing.setup("chat-a")).toMatchObject([{ account: { why: { code: "key" } } }]);
	});
});

describe("a role nobody was chosen for", () => {
	it("asks once per role however many subagents wait", async () => {
		const { routing, routed } = setup();
		for (const [id, role] of [["1", "worker"], ["2", "worker"], ["3", "worker"], ["4", "scout"], ["5", "scout"]] as const) void routing.prepare(routed, spawn(id, role));
		await settle();
		expect(routing.setup("chat-a").map(({ key, jobs }) => [key, jobs.map((job) => job.id)])).toEqual([["role:worker", ["1", "2", "3"]], ["role:scout", ["4", "5"]]]);
	});

	it("answers a double click once", async () => {
		const { routing, routed } = setup();
		const waiting = routing.prepare(routed, spawn("1", "worker"));
		await settle();
		await Promise.all([routing.answer("chat-a", [{ key: "role:worker", pick: gpt }], "shared"), routing.answer("chat-a", [{ key: "role:worker" }], "shared")]);
		expect(await waiting).toMatchObject({ ok: true, route: { accountId: "gpt" } });
	});
});

describe("a restarted subagent", () => {
	const paid: SubagentRoute = { accountId: "aws", accountLabel: "Account aws", model: BEDROCK, modelLabel: "Opus on Bedrock", thinkingLevel: null, payment: "api", from: "attempt" };
	const bedrock = (state: ReturnType<typeof setup>["state"], ...ids: string[]) => {
		for (const id of ids) {
			state.accounts.push(account(id, "amazon-bedrock", "api_key"));
			state.models[id] = [bedrockOption];
		}
	};
	const failed: SubagentRoute = { ...gpt, accountLabel: "Account gpt", modelLabel: "Terra", from: "shared" };

	it("asks for a one-time replacement when the provider refused the account, and changes no setting", async () => {
		const { routing, routed, state, chat } = setup({ shared: { worker: gpt } });
		routing.failed(failed, { error: "You have hit your usage limit" });
		const waiting = routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: failed } }));
		await settle();
		expect(routing.setup("chat-a")).toMatchObject([{ key: "attempt:1", replaces: { problem: { code: "refused" }, current: { model: TERRA } } }]);
		await routing.answer("chat-a", [{ key: "attempt:1", pick: claude }], "shared");
		expect(await waiting).toMatchObject({ ok: true, route: { accountId: "claude", from: "attempt" } });
		expect([state.shared.worker?.accountId, chat.choices]).toEqual(["gpt", {}]);
	});

	const refusal = (kind: HarnessProviderFailure["kind"], rest = {}): HarnessProviderFailure => ({ kind, provider: "openai-codex", credential: "oauth", phase: "before-reply", ...rest });

	it("never moves to an API key while its subscription is refused", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		state.accounts.push(account("paid", "openai", "api_key"));
		state.models.paid = [terraOption];
		routing.failed(failed, { failure: refusal("usage-limit") });
		void routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: failed } }));
		await settle();
		expect(routing.setup("chat-a")).toMatchObject([{ replaces: { problem: { code: "refused" } } }]);
		expect(state.opened).toEqual([]);
	});

	it.each([["the only paid account", ["aws"]], ["one of two", ["aws", "aws-2"]]])("asks before %s pays for the model the user picked, then starts on it", async (_, ids) => {
		const { routing, routed, state } = setup({ shared: { worker: { ...gpt, accountId: "unpicked", byProvider: true } } });
		bedrock(state, ...ids);
		routing.failed(failed, { failure: refusal("usage-limit") });
		const waiting = routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: failed } }));
		await settle();
		await routing.answer("chat-a", [{ key: "attempt:1", pick: { model: BEDROCK, thinkingLevel: null } }], "shared");
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ key: "account:amazon-bedrock", account: { why: { code: "key" }, options: ids.map((accountId) => ({ accountId, label: `Account ${accountId}`, payment: "api" })) } }]));
		const accountId = ids[ids.length - 1];
		await routing.answer("chat-a", [{ key: "account:amazon-bedrock", accountId, once: true }], "shared");
		expect(await waiting).toMatchObject({ ok: true, route: { accountId, model: BEDROCK, payment: "api", from: "attempt" } });
		expect([state.shared.worker?.model, state.chosen]).toEqual([TERRA, {}]);
	});

	it("asks again before the account paid for one start pays for the next restart, until the user keeps to it", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		bedrock(state, "other", "aws");
		const replaces = { id: "1", route: paid };
		for (const once of [true, undefined]) {
			const waiting = routing.prepare(routed, spawn("2", "worker", { replaces }));
			await settle();
			expect(routing.setup("chat-a")).toMatchObject([{ key: "account:amazon-bedrock", account: { why: { code: "key" }, options: [{ accountId: "aws", payment: "api" }, { accountId: "other" }] } }]);
			await routing.answer("chat-a", [{ key: "account:amazon-bedrock", accountId: "aws", ...(once ? { once } : {}) }], "shared");
			expect(await waiting).toMatchObject({ ok: true, route: { accountId: "aws", payment: "api" } });
			// Its slot came later: the answer for this start still counts.
			if (once) expect(await routing.prepare(routed, spawn("2", "worker", { replaces, queued: paid }))).toMatchObject({ ok: true, route: { accountId: "aws" } });
		}
		expect(await routing.prepare(routed, spawn("3", "worker", { replaces }))).toMatchObject({ ok: true, route: { accountId: "aws", payment: "api" } });
	});

	it("asks before a follow-up run is paid by the key of the last one, until the user keeps to it", async () => {
		const { routing, routed, state } = setup();
		bedrock(state, "aws");
		for (const once of [true, undefined]) {
			const waiting = routing.prepare(routed, spawn("2", "worker", { goesOn: paid }));
			await settle();
			expect(routing.setup("chat-a")).toMatchObject([{ key: "account:amazon-bedrock", account: { why: { code: "key" }, options: [{ accountId: "aws", payment: "api" }] } }]);
			await routing.answer("chat-a", [{ key: "account:amazon-bedrock", accountId: "aws", ...(once ? { once } : {}) }], "shared");
			expect(await waiting).toMatchObject({ ok: true, route: { accountId: "aws", model: BEDROCK } });
		}
		expect(await routing.prepare(routed, spawn("3", "worker", { goesOn: paid }))).toMatchObject({ ok: true, route: { accountId: "aws" } });
	});

	it("asks to wait or pay again, and starts by itself, when the subscription the user keeps to is at its limit", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		state.accounts.push(account("key", "openai", "api_key"));
		state.models.key = [terraOption];
		await routing.setAccount("openai", "gpt");
		routing.failed(failed, { failure: refusal("usage-limit") });
		const paidOnce: SubagentRoute = { ...failed, accountId: "key", accountLabel: "Account key", payment: "api", from: "attempt" };
		const waiting = routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: paidOnce } }));
		await settle();
		expect(routing.setup("chat-a")).toMatchObject([{ key: "account:openai", account: { waits: true, options: [{ accountId: "key", payment: "api" }] } }]);
		_resetUsageReadings();
		expect(await waiting).toMatchObject({ ok: true, route: { accountId: "gpt", payment: "subscription" } });
	});

	it("offers the other paid account when the one that paid was refused", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		bedrock(state, "aws", "other");
		routing.failed(paid, { failure: { ...refusal("usage-limit"), provider: "amazon-bedrock", credential: "api_key" } });
		void routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: paid } }));
		await settle();
		expect(routing.setup("chat-a")).toMatchObject([{ key: "account:amazon-bedrock", account: { options: [{ accountId: "other", payment: "api" }] } }]);
	});

	it("does not ask about the key a chat's role was saved with, and never takes it for a subagent that was paid for one start", async () => {
		const { routing, routed, state } = setup({ chat: { worker: { accountId: "aws", model: BEDROCK, thinkingLevel: null, payment: "api" } } });
		bedrock(state, "aws");
		expect(await routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: { ...paid, from: "chat" } } }))).toMatchObject({ ok: true, route: { accountId: "aws" } });
		const own = { id: "k", name: "Reviewer", choice: { model: BEDROCK, thinkingLevel: null } };
		void routing.prepare(routed, spawn("4", "worker", { own, replaces: { id: "3", route: paid } }));
		await settle();
		expect(routing.setup("chat-a")).toMatchObject([{ key: "account:amazon-bedrock", account: { why: { code: "key" } } }]);
	});

	it.each([["a key is left", "auto-none", true], ["nothing is left", "no-account", false]])("says what is missing when its subscription is gone and %s", async (_, code, key) => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		state.accounts = [account("claude", "anthropic"), ...(key ? [account("paid", "openai", "api_key")] : [])];
		state.models.paid = [terraOption];
		void routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: failed } }));
		await settle();
		expect(routing.setup("chat-a")).toMatchObject([{ key: "attempt:1", replaces: { problem: { code } } }]);
	});
});
