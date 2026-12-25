import type { HarnessProviderFailure } from "../../../shared/harness-provider-failure";
import { beforeEach, describe, expect, it } from "vitest";
import type { HarnessComposerAccount, HarnessModelOption } from "../../../shared/harness-conversation";
import type { SubagentAccounts, SubagentRoleChoices, SubagentRoute, SubagentSetupItem } from "../../../shared/harness-subagent-roles";
import type { HarnessAccountWorker } from "../account-worker";
import { harnessAccountRefusedUntil, noteHarnessAccountRefused, _resetUsageReadings } from "../usage-readings";
import { harnessAccountOut } from "../auto-account";
import { type AccountLimits, RolePickError, type RoutedChat, SubagentRouting } from "../subagent-routing";

const OPUS = { provider: "anthropic", id: "opus" };
const TERRA = { provider: "openai", id: "terra" };
const levels = { thinkingLevels: ["low", "high"] as HarnessModelOption["thinkingLevels"] };
const opusOption: HarnessModelOption = { ...OPUS, name: "Opus", images: true, ...levels };
const terraOption: HarnessModelOption = { ...TERRA, name: "Terra", ...levels };

const account = (id: string, provider: string, type: "oauth" | "api_key" = "oauth", email = `${id}@example.test`): HarnessComposerAccount => ({
	id, label: `Account ${id}`, signedIn: true, signIns: [{ provider, type, email }],
});

function setup(options: { shared?: SubagentRoleChoices; chat?: SubagentRoleChoices; roomiest?: string; refusals?: Partial<AccountLimits> } = {}) {
	const state = {
		accounts: [account("claude", "anthropic"), account("gpt", "openai")],
		models: { claude: [opusOption], gpt: [terraOption] } as Record<string, HarnessModelOption[]>,
		shared: options.shared ?? {},
		chosen: {} as SubagentAccounts,
		out: new Map<string, { until: number | null; spent: boolean }>(),
		until: [] as (number | null | undefined)[],
		opened: [] as [string, string][],
	};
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
		limits: {
			out: (id) => state.out.get(id) ?? null,
			noteRefused: (id, _provider, untilMs) => {
				state.out.set(id, { until: untilMs ?? null, spent: false });
				state.until.push(untilMs);
			},
			roomiest: async () => options.roomiest ?? null,
			...options.refusals,
		},
	});
	const chatOf = (id: string, choices: SubagentRoleChoices = {}) => {
		const chat = { choices, seen: [] as SubagentSetupItem[][] };
		const routed: RoutedChat = {
			id,
			choices: async () => chat.choices,
			saveChoices: async (change) => (chat.choices = { ...chat.choices, ...change }),
			images: async (refs) => (refs.includes("img-other") ? { error: "img-other is not in this chat" } : { images: refs.map((ref) => ({ data: ref, mimeType: "image/png" })) }),
			setupChanged: (items) => chat.seen.push(items),
		};
		return { chat, routed };
	};
	return { state, routing, ...chatOf("chat-a", options.chat), chatOf };
}

const spawn = (childId: string, role: "worker" | "scout" | "vision", rest = {}) => ({ childId, label: `job ${childId}`, role, ...rest });
const claude = { accountId: "claude", model: OPUS, thinkingLevel: null, payment: "subscription" as const };
const gpt = { accountId: "gpt", model: TERRA, thinkingLevel: "high" as const, payment: "subscription" as const };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a role with a choice", () => {
	it("runs on the chat's choice over the shared one", async () => {
		const { routing, routed } = setup({ shared: { worker: claude }, chat: { worker: gpt } });
		expect(await routing.prepare(routed, spawn("1", "worker"))).toEqual({
			ok: true, images: [], route: { accountId: "gpt", accountLabel: "Account gpt", model: TERRA, modelLabel: "Terra", thinkingLevel: "high", payment: "subscription", from: "chat" },
		});
	});

	it("follows its model to ChatGPT's other key only onto a subscription", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		const codex = { provider: "openai-codex", id: "terra" };
		state.accounts[1] = account("gpt", "openai-codex");
		state.models.gpt = [{ ...terraOption, ...codex }];
		expect(await routing.prepare(routed, spawn("1", "worker"))).toMatchObject({ ok: true, route: { model: codex, payment: "subscription" } });
		state.accounts[1] = account("gpt", "openai-codex", "api_key");
		void routing.prepare(routed, spawn("2", "worker"));
		await settle();
		expect(routing.setup("chat-a")).toMatchObject([{ account: { why: { code: "api-key" } } }]);
	});

	it("keeps its route when the setting changes while it waits for a slot", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		const prepared = await routing.prepare(routed, spawn("1", "worker"));
		state.shared = { worker: claude };
		if (!prepared.ok) throw new Error("not prepared");
		expect(await routing.open(prepared.route, "worker", "set", "chat")).toMatchObject({ ok: true, worker: { id: "gpt" } });
	});

	it("fails without another account when its own is signed out before the start", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		const prepared = await routing.prepare(routed, spawn("1", "worker"));
		state.accounts[1] = { ...state.accounts[1], signedIn: false, signIns: [] };
		if (!prepared.ok) throw new Error("not prepared");
		expect(await routing.open(prepared.route, "worker", "", "chat")).toMatchObject({ ok: false, code: "unavailable", problem: { code: "signed-out", account: "Account gpt" } });
		// A finished one asked to go on: a reason for its agent, no other account and no question to the user.
		expect(await routing.check(prepared.route, "worker")).toEqual({ ok: false, error: "its account is signed out of OpenAI" });
		expect(routing.setup("chat-a")).toEqual([]);
		expect(state.opened).toEqual([]);
	});

	it("asks before its subscription's work is paid by API key", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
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

	it.each([
		["the model", { models: [] }, "model"],
		["the effort", { models: [{ ...terraOption, thinkingLevels: ["low"] }] }, "effort"],
	])("fails when its account lost %s", async (_what, { models }, code) => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		state.models.gpt = models as HarnessModelOption[];
		expect(await routing.prepare(routed, spawn("1", "worker"))).toMatchObject({ ok: false, problem: { code } });
	});
});

describe("one account per provider", () => {
	const two = (over: Parameters<typeof setup>[0] = {}) => {
		const made = setup(over);
		made.state.accounts.push(account("gpt2", "openai"));
		made.state.models.gpt2 = [terraOption];
		return made;
	};
	const auto = { ...gpt, accountId: "auto", thinkingLevel: null };
	const asked = async ({ routing, routed }: ReturnType<typeof setup>, role: "worker" | "scout" = "worker", id = "1") => {
		const waiting = routing.prepare(routed, spawn(id, role));
		await settle();
		return { waiting, item: routing.setup("chat-a")[0] };
	};

	it.each([
		["that roles saved before agree on", { shared: { worker: gpt, scout: gpt } }],
		["another role saved before names, for one on Auto", { shared: { worker: auto, scout: gpt } }],
	])("is the one %s, unasked", async (_what, over) => {
		const { routing, routed } = two(over as Parameters<typeof setup>[0]);
		expect(await routing.prepare(routed, spawn("1", "worker"))).toMatchObject({ ok: true, route: { accountId: "gpt" } });
	});

	it("is the only subscription for a role on Auto", async () => {
		const { routing, routed } = setup({ shared: { worker: auto } });
		expect(await routing.prepare(routed, spawn("1", "worker"))).toMatchObject({ ok: true, route: { accountId: "gpt" } });
	});

	it("is asked once when the roles saved before differ, starting on Worker's, and then runs them all", async () => {
		const made = two({ shared: { scout: gpt, worker: { ...gpt, accountId: "gpt2" } } });
		const { waiting, item } = await asked(made, "scout");
		expect(item).toMatchObject({ key: "account:openai", account: { why: { code: "choose" }, suggested: "gpt2", options: [{ accountId: "gpt" }, { accountId: "gpt2" }] } });
		await made.routing.answer("chat-a", [{ key: "account:openai", accountId: "gpt2" }], "shared");
		expect(await waiting).toMatchObject({ ok: true, route: { accountId: "gpt2", from: "shared" } });
		expect(made.state.chosen).toEqual({ openai: { accountId: "gpt2", accountLabel: "Account gpt2", payment: "subscription" } });
		// An older dev3 reads the roles alone: it runs them on the same account.
		expect(made.state.shared).toMatchObject({ scout: { accountId: "gpt2", byProvider: true }, worker: { accountId: "gpt2", byProvider: true } });
		expect(await made.routing.prepare(made.routed, spawn("2", "worker"))).toMatchObject({ ok: true, route: { accountId: "gpt2" } });
	});

	it("starts on what Auto would take when several subscriptions could", async () => {
		const { item } = await asked(two({ shared: { worker: auto }, roomiest: "gpt2" }));
		expect(item.account).toMatchObject({ why: { code: "choose" }, suggested: "gpt2" });
	});

	it("asks one question for every subagent of the provider, and leaves other providers working", async () => {
		const { routing, routed } = two({ shared: { worker: auto, scout: auto, vision: claude } });
		for (const [id, role] of [["1", "worker"], ["2", "scout"], ["3", "worker"]] as const) void routing.prepare(routed, spawn(id, role));
		expect(await routing.prepare(routed, spawn("4", "vision"))).toMatchObject({ ok: true, route: { accountId: "claude" } });
		await settle();
		expect(routing.setup("chat-a").map(({ key, jobs }) => [key, jobs.length])).toEqual([["account:openai", 3]]);
	});

	it("asks in a chat whose own choice named another account, and keeps its model and effort", async () => {
		const made = two({ shared: { worker: gpt }, chat: { worker: { ...gpt, accountId: "gpt2", thinkingLevel: "low" } } });
		const { waiting, item } = await asked(made);
		expect(item.account).toMatchObject({ why: { code: "differs", account: "Account gpt2" }, suggested: "gpt2" });
		await made.routing.answer("chat-a", [{ key: item.key, accountId: "gpt" }], "shared");
		expect(await waiting).toMatchObject({ ok: true, route: { accountId: "gpt", thinkingLevel: "low", from: "chat" } });
		expect(made.chat.choices.worker).toMatchObject({ accountId: "gpt", thinkingLevel: "low" });
	});

	it("asks again when an older dev3 gave a role another account", async () => {
		const made = two({ shared: { worker: { ...gpt, accountId: "gpt2" } } });
		made.state.chosen = { openai: { accountId: "gpt", payment: "subscription" } };
		expect((await asked(made)).item.account?.why).toEqual({ code: "differs", account: "Account gpt2", accountId: "gpt2", provider: "openai" });
	});

	it("never takes a key unasked, and takes it once the user agreed", async () => {
		const made = setup({ shared: { worker: { ...gpt, accountId: "unpicked", byProvider: true } } });
		made.state.accounts[1] = account("gpt", "openai", "api_key");
		const { waiting, item } = await asked(made);
		expect(item.account).toMatchObject({ why: { code: "key", account: "Account gpt" }, options: [{ payment: "api" }] });
		await made.routing.answer("chat-a", [{ key: item.key, accountId: "gpt" }], "shared");
		expect(await waiting).toMatchObject({ ok: true, route: { payment: "api" } });
		expect(await made.routing.prepare(made.routed, spawn("2", "worker"))).toMatchObject({ ok: true, route: { payment: "api" } });
	});

	it("asks when the account's subscription became a key", async () => {
		const made = two({ shared: { worker: gpt } });
		made.state.accounts[1] = account("gpt", "openai", "api_key");
		expect((await asked(made)).item.account?.why.code).toBe("api-key");
	});

	describe("that cannot work now", () => {
		const spent = async (accounts: Partial<Record<string, boolean>> = { gpt: true }) => {
			const made = two({ shared: { worker: gpt, scout: claude } });
			for (const id of Object.keys(accounts)) made.state.out.set(id, { until: 5_000, spent: true });
			return { made, ...(await asked(made)) };
		};

		it("holds only its own subagents, and one answer moves them for good", async () => {
			const { made, waiting, item } = await spent();
			expect(item.account).toMatchObject({ why: { code: "limit", account: "Account gpt", until: 5_000 }, options: [{ accountId: "gpt2" }] });
			expect(await made.routing.prepare(made.routed, spawn("2", "scout"))).toMatchObject({ ok: true });
			await made.routing.answer("chat-a", [{ key: item.key, accountId: "gpt2" }], "shared");
			expect(await waiting).toMatchObject({ ok: true, route: { accountId: "gpt2" } });
			expect(made.state.chosen.openai?.accountId).toBe("gpt2");
		});

		it("saves nothing for just this time", async () => {
			const { made, waiting, item } = await spent();
			await made.routing.answer("chat-a", [{ key: item.key, accountId: "gpt2", once: true }], "shared");
			expect(await waiting).toMatchObject({ ok: true, route: { accountId: "gpt2", from: "attempt" } });
			expect([made.state.chosen, made.state.shared.worker?.accountId]).toEqual([{}, "gpt"]);
		});

		it("offers no key in place of a subscription, and fails at once with nobody else to ask about", async () => {
			const made = setup({ shared: { worker: gpt } });
			made.state.accounts.push(account("paid", "openai", "api_key"));
			made.state.models.paid = [terraOption];
			made.state.out.set("gpt", { until: 5_000, spent: true });
			expect(await made.routing.prepare(made.routed, spawn("1", "worker"))).toMatchObject({ ok: false, problem: { code: "limit", until: 5_000 } });
		});

		it("starts nothing the user turned down, until they write", async () => {
			const { made, waiting, item } = await spent();
			await made.routing.answer("chat-a", [{ key: item.key }], "shared");
			expect(await waiting).toMatchObject({ ok: false, code: "cancelled" });
			expect(await made.routing.prepare(made.routed, spawn("2", "worker"))).toMatchObject({ ok: false, code: "cancelled" });
		});

		it("gives way to one chosen in the settings meanwhile", async () => {
			const { made, waiting } = await spent();
			expect(await made.routing.setAccount("openai", "gpt2")).toBeNull();
			expect(await waiting).toMatchObject({ ok: true, route: { accountId: "gpt2" } });
		});

		it("is told apart when its slot comes: another account may still do it, with what it was to run", async () => {
			const made = two({ shared: { worker: gpt } });
			const prepared = await made.routing.prepare(made.routed, spawn("1", "worker", { asked: { thinkingLevel: "low" } }));
			if (!prepared.ok) throw new Error("not prepared");
			made.state.out.set("gpt", { until: null, spent: true });
			expect(await made.routing.open(prepared.route, "worker", "", "chat")).toMatchObject({ ok: false, routeAgain: true });
			const again = made.routing.prepare(made.routed, spawn("1", "worker", { asked: { thinkingLevel: "low" }, queued: prepared.route }));
			await settle();
			await made.routing.answer("chat-a", [{ key: "account:openai", accountId: "gpt2" }], "shared");
			expect(await again).toMatchObject({ ok: true, route: { accountId: "gpt2", thinkingLevel: "low", asked: ["effort"] } });
		});
	});

	it("is shown only where there is something to choose", async () => {
		const one = await setup({ shared: { worker: gpt } }).routing.settings({ choices: async () => ({}) });
		expect(one.providers).toEqual([]);
		const { routing, routed } = two({ shared: { worker: gpt } });
		expect((await routing.settings(routed)).providers).toEqual([{ provider: "openai", chosen: "gpt", suggested: "gpt", options: [{ accountId: "gpt", label: "Account gpt", payment: "subscription" }, { accountId: "gpt2", label: "Account gpt2", payment: "subscription" }] }]);
	});

	it("survives a role changed in the settings: what the roles agreed on is kept first", async () => {
		const { routing, routed, state } = two({ shared: { worker: gpt } });
		await routing.setSharedRole("worker", null);
		expect(state.chosen.openai?.accountId).toBe("gpt");
		await routing.setSharedRole("scout", await routing.choiceFrom({ model: TERRA, thinkingLevel: null }, "scout"));
		expect(await routing.prepare(routed, spawn("1", "scout"))).toMatchObject({ ok: true, route: { accountId: "gpt" } });
	});
});

describe("a model and effort the call names", () => {
	const LUNA = { provider: "openai", id: "gpt-6.1-luna" };
	const lunaOption: HarnessModelOption = { ...LUNA, name: "GPT-6.1 Luna", thinkingLevels: ["low", "xhigh"] };
	const named = () => {
		const made = setup({ shared: { worker: claude, vision: claude } });
		made.state.models.gpt = [terraOption, lunaOption];
		return made;
	};

	it("runs on them, says they were asked for, and leaves the role as it was", async () => {
		const { routing, routed, state } = named();
		const found = await routing.named(routed, { role: "worker", model: "luna-6.1", effort: "xhigh" });
		expect(found).toEqual({ ok: true, asked: { model: LUNA, modelLabel: "GPT-6.1 Luna", thinkingLevel: "xhigh" } });
		const before = structuredClone(state.shared);
		expect(await routing.prepare(routed, spawn("1", "worker", found.ok ? { asked: found.asked } : {}))).toMatchObject({ ok: true, route: { accountId: "gpt", model: LUNA, thinkingLevel: "xhigh", from: "call", asked: ["model", "effort"] } });
		expect(state.shared).toEqual(before);
		expect(await routing.prepare(routed, spawn("2", "worker"))).toMatchObject({ ok: true, route: { model: OPUS } });
	});

	it("needs no choice for the role, whose question would be about another model", async () => {
		const { routing, routed } = named();
		expect(await routing.prepare(routed, spawn("1", "scout", { asked: { model: LUNA } }))).toMatchObject({ ok: true, route: { model: LUNA } });
	});

	it("gives the role's effort up for the model's own default when the model lacks it", async () => {
		const { routing, routed, state } = named();
		state.shared = { worker: { ...claude, thinkingLevel: "high" } };
		expect(await routing.prepare(routed, spawn("1", "worker", { asked: { model: LUNA } }))).toMatchObject({ ok: true, route: { thinkingLevel: null, asked: ["model"] } });
	});

	it.each([
		["a name no model has", { role: "worker", model: "luna-6.2" }, ["no model", "GPT-6.1 Luna"]],
		["a maker's name alone", { role: "worker", model: "openai" }, ["fits several", "Terra", "GPT-6.1 Luna"]],
		["an effort the model lacks", { role: "worker", model: "luna", effort: "medium" }, ["no effort \"medium\"", "low, xhigh"]],
		["an effort the role's model lacks", { role: "worker", effort: "max" }, ["Opus", "low, high"]],
		["a model that sees nothing, for Vision", { role: "vision", model: "luna" }, ["takes no images", "Opus"]],
	] as const)("starts nothing on %s, and says what there is", async (_what, call, words) => {
		const { routing, routed } = named();
		const found = await routing.named(routed, call as Parameters<typeof routing.named>[1]);
		expect(found.ok).toBe(false);
		for (const word of words) expect(!found.ok && found.error).toContain(word);
		expect(!found.ok && found.error).not.toContain("Account");
	});

	it("comes back on a restart, and a new name replaces the failed one's", async () => {
		const { routing, routed } = named();
		const route: SubagentRoute = { accountId: "gpt", accountLabel: "Account gpt", model: LUNA, modelLabel: "GPT-6.1 Luna", thinkingLevel: "xhigh", payment: "subscription", from: "call", asked: ["model", "effort"] };
		expect(await routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route } }))).toMatchObject({ ok: true, route });
		expect(await routing.prepare(routed, spawn("3", "worker", { replaces: { id: "1", route }, asked: { model: TERRA } }))).toMatchObject({ ok: true, route: { model: TERRA, asked: ["model"] } });
	});
});

describe("a role nobody was chosen for", () => {
	it("asks once per role however many subagents wait", async () => {
		const { routing, routed } = setup();
		for (const [id, role] of [["1", "worker"], ["2", "worker"], ["3", "worker"], ["4", "scout"], ["5", "scout"]] as const) void routing.prepare(routed, spawn(id, role));
		await settle();
		expect(routing.setup("chat-a").map(({ key, jobs }) => [key, jobs.map((job) => job.id)])).toEqual([["role:worker", ["1", "2", "3"]], ["role:scout", ["4", "5"]]]);
	});

	it("saves the answer for every chat and starts all that waited", async () => {
		const { routing, routed, state, chat } = setup();
		const waiting = [routing.prepare(routed, spawn("1", "worker")), routing.prepare(routed, spawn("2", "worker"))];
		await settle();
		expect(await routing.answer("chat-a", [{ key: "role:worker", pick: gpt }], "shared")).toEqual({ problems: {} });
		expect((await Promise.all(waiting)).map((each) => each.ok && each.route.accountId)).toEqual(["gpt", "gpt"]);
		expect(state.shared.worker).toMatchObject({ accountId: "gpt", accountLabel: "Account gpt", payment: "subscription" });
		expect(chat.choices).toEqual({});
	});

	it("saves it for this chat alone when asked", async () => {
		const { routing, routed, state, chat } = setup();
		const waiting = routing.prepare(routed, spawn("1", "worker"));
		await settle();
		await routing.answer("chat-a", [{ key: "role:worker", pick: gpt }], "chat");
		expect(await waiting).toMatchObject({ ok: true, route: { from: "chat" } });
		expect([state.shared, chat.choices.worker?.accountId]).toEqual([{}, "gpt"]);
	});

	it("cancels one role only, and does not ask about it again until the user writes", async () => {
		const { routing, routed } = setup();
		const worker = routing.prepare(routed, spawn("1", "worker"));
		const scout = routing.prepare(routed, spawn("2", "scout"));
		await settle();
		await routing.answer("chat-a", [{ key: "role:worker" }, { key: "role:scout", pick: claude }], "shared");
		expect(await worker).toMatchObject({ ok: false, code: "cancelled" });
		expect(await scout).toMatchObject({ ok: true });
		expect(await routing.prepare(routed, spawn("3", "worker"))).toMatchObject({ ok: false, code: "cancelled" });
		routing.userSpoke("chat-a");
		void routing.prepare(routed, spawn("4", "worker"));
		await settle();
		expect(routing.setup("chat-a")).toHaveLength(1);
	});

	it("saves nothing while one of the answers cannot do its role", async () => {
		const { routing, routed, state } = setup();
		void routing.prepare(routed, spawn("1", "vision"));
		void routing.prepare(routed, spawn("2", "worker"));
		await settle();
		const { problems } = await routing.answer("chat-a", [{ key: "role:vision", pick: gpt }, { key: "role:worker", pick: gpt }], "shared");
		expect(problems).toEqual({ "role:vision": { code: "images", model: "Terra" } });
		expect([state.shared, routing.setup("chat-a").length]).toEqual([{}, 2]);
	});

	it("answers a double click once", async () => {
		const { routing, routed } = setup();
		const waiting = routing.prepare(routed, spawn("1", "worker"));
		await settle();
		await Promise.all([routing.answer("chat-a", [{ key: "role:worker", pick: gpt }], "shared"), routing.answer("chat-a", [{ key: "role:worker" }], "shared")]);
		expect(await waiting).toMatchObject({ ok: true, route: { accountId: "gpt" } });
	});

	it("leaves another chat's sheet alone", async () => {
		const { routing, routed, chatOf } = setup();
		void routing.prepare(routed, spawn("1", "worker"));
		void routing.prepare(chatOf("chat-b").routed, spawn("2", "worker"));
		await settle();
		await routing.answer("chat-a", [{ key: "role:worker" }], "shared");
		expect([routing.setup("chat-a").length, routing.setup("chat-b").length]).toEqual([0, 1]);
	});

	it("takes a choice made in the settings meanwhile", async () => {
		const { routing, routed, state } = setup();
		const waiting = routing.prepare(routed, spawn("1", "worker"));
		await settle();
		state.shared = { worker: gpt };
		await routing.roleChosen(null);
		expect(await waiting).toMatchObject({ ok: true, route: { accountId: "gpt", from: "shared" } });
	});

	it("leaves the sheet when its only subagent is stopped", async () => {
		const { routing, routed, chat } = setup();
		const stop = new AbortController();
		const waiting = routing.prepare(routed, spawn("1", "worker"), stop.signal);
		await settle();
		stop.abort();
		expect(await waiting).toMatchObject({ ok: false, code: "cancelled" });
		expect(chat.seen[chat.seen.length - 1]).toEqual([]);
	});
});

describe("images", () => {
	it("go to vision alone", async () => {
		const { routing, routed } = setup({ shared: { worker: claude, vision: claude } });
		expect(await routing.prepare(routed, spawn("1", "worker", { images: ["img-a"] }))).toMatchObject({ ok: false, code: "images" });
		expect(await routing.prepare(routed, spawn("2", "vision", { images: ["img-a"] }))).toMatchObject({ ok: true, images: [{ data: "img-a" }] });
	});

	it("are checked before the user is asked anything", async () => {
		const { routing, routed } = setup();
		expect(await routing.prepare(routed, spawn("1", "vision", { images: ["img-other"] }))).toMatchObject({ ok: false, code: "images" });
		expect(routing.setup("chat-a")).toEqual([]);
	});

	it("need a model that takes them", async () => {
		const { routing } = setup();
		await expect(routing.choiceFrom(gpt, "vision")).rejects.toThrow(RolePickError);
	});
});

describe("a restarted subagent", () => {
	const failed: SubagentRoute = { ...gpt, accountLabel: "Account gpt", modelLabel: "Terra", from: "shared" };

	it("runs on its own route when that works again", async () => {
		const { routing, routed } = setup({ shared: { worker: claude } });
		expect(await routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: failed } }))).toMatchObject({ ok: true, route: { accountId: "gpt" } });
	});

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

	it.each(["sign-in", "access", "usage-limit"] as const)("asks for a replacement after dev3 classified the end as %s, whatever its words", async (kind) => {
		const { routing, routed, state } = setup();
		routing.failed(failed, { error: "try something else", failure: refusal(kind, { retryAt: "2026-12-23T19:00:00.000Z" }) });
		void routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: failed } }));
		await settle();
		expect(routing.setup("chat-a")).toMatchObject([{ replaces: { problem: { code: "refused" } } }]);
		expect(state.until).toEqual([Date.parse("2026-12-23T19:00:00.000Z")]);
	});

	it.each(["rate-limit", "renewal", "account-changed"] as const)("tries the same account after %s, which passes, even when the words sound final", async (kind) => {
		const { routing, routed } = setup();
		routing.failed(failed, { error: "401 unauthorized", failure: refusal(kind) });
		expect(await routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: failed } }))).toMatchObject({ ok: true, route: { accountId: "gpt" } });
	});

	describe("with the refusals dev3 keeps", () => {
		const HOUR = 3_600_000;
		const kept = () => setup({ refusals: { noteRefused: noteHarnessAccountRefused, out: harnessAccountOut } });
		const until = (id: string) => harnessAccountRefusedUntil(id, failed.model.provider);
		beforeEach(() => _resetUsageReadings());

		it("keeps the exact reset its reply named when the end names none", () => {
			const { routing } = kept();
			const reset = Date.now() + 72 * HOUR;
			noteHarnessAccountRefused("gpt", failed.model.provider, reset);
			routing.failed(failed, { error: "You have hit your usage limit", failure: refusal("usage-limit") });
			routing.failed(failed, { error: "403 forbidden" });
			expect(until("gpt")).toBe(reset);
		});

		it("takes a later reset from another subagent, and refuses only the account that was refused", () => {
			const { routing } = kept();
			const reset = Date.now() + 72 * HOUR;
			routing.failed(failed, { failure: refusal("usage-limit") });
			routing.failed({ ...failed }, { failure: refusal("usage-limit", { retryAt: new Date(reset).toISOString() }) });
			routing.failed({ ...failed }, { failure: refusal("usage-limit", { retryAt: new Date(reset - HOUR).toISOString() }) });
			expect([until("gpt"), until("claude")]).toEqual([reset, null]);
		});

		it("never moves to an API key while its subscription is refused", async () => {
			const { routing, routed, state } = kept();
			state.accounts.push(account("paid", "openai", "api_key"));
			state.models.paid = [terraOption];
			routing.failed(failed, { failure: refusal("usage-limit") });
			void routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: failed } }));
			await settle();
			expect(routing.setup("chat-a")).toMatchObject([{ replaces: { problem: { code: "refused" } } }]);
			expect(state.opened).toEqual([]);
		});
	});

	it("runs on its own route again after a failure that says nothing about the account", async () => {
		const { routing, routed } = setup();
		routing.failed(failed, { error: "the connection was reset" });
		expect(await routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: failed } }))).toMatchObject({ ok: true });
	});
});

describe("the user's own subagent", () => {
	const reviewer = (choice: { model: typeof OPUS; modelLabel?: string; thinkingLevel: "high" | null } | null) => ({ own: { id: "k", name: "Reviewer", choice } });
	const onOpus = reviewer({ model: OPUS, modelLabel: "Opus", thinkingLevel: "high" });

	it("runs on its own model, else on its role's, this chat's choice included", async () => {
		const { routing, routed } = setup({ shared: { scout: claude }, chat: { scout: gpt } });
		expect(await routing.prepare(routed, spawn("1", "scout", onOpus))).toMatchObject({ ok: true, route: { model: OPUS, thinkingLevel: "high", from: "own" } });
		expect(await routing.prepare(routed, spawn("2", "scout", reviewer(null)))).toMatchObject({ ok: true, route: { model: TERRA, from: "chat" } });
	});

	it("takes a model named in the same request over its own, and says so", async () => {
		const { routing, routed } = setup();
		const { asked, ...named } = await routing.named(routed, { role: "scout", ...onOpus, model: "terra", effort: "low" }) as { ok: true; asked: object };
		expect(named.ok).toBe(true);
		expect(await routing.prepare(routed, spawn("1", "scout", { ...onOpus, asked }))).toMatchObject({ ok: true, route: { model: TERRA, thinkingLevel: "low", from: "call", asked: ["model", "effort"] } });
	});

	it("checks an effort named alone on its own model", async () => {
		const { routing, routed } = setup({ shared: { scout: gpt } });
		expect(await routing.named(routed, { role: "scout", ...onOpus, effort: "max" })).toMatchObject({ ok: false, error: expect.stringContaining("Opus") });
	});

	it("does not start when its model is gone, on no other model and under its own name", async () => {
		const { routing, routed, state } = setup({ shared: { scout: gpt } });
		state.models.claude = [];
		expect(await routing.prepare(routed, spawn("1", "scout", onOpus))).toMatchObject({ ok: false, code: "unavailable", problem: { code: "model" }, message: expect.stringMatching(/No "Reviewer" could run/) });
	});
});
