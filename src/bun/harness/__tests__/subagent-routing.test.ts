import type { HarnessProviderFailure } from "../../../shared/harness-provider-failure";
import { beforeEach, describe, expect, it } from "vitest";
import type { HarnessComposerAccount, HarnessModelOption } from "../../../shared/harness-conversation";
import type { SubagentRoleChoices, SubagentRoute, SubagentSetupItem } from "../../../shared/harness-subagent-roles";
import type { HarnessAccountWorker } from "../account-worker";
import { harnessAccountRefusedUntil, isHarnessAccountRefused, noteHarnessAccountRefused, _resetUsageReadings } from "../usage-readings";
import { type AutoAccounts, RolePickError, type RoutedChat, SubagentRouting } from "../subagent-routing";

const OPUS = { provider: "anthropic", id: "opus" };
const TERRA = { provider: "openai", id: "terra" };
const levels = { thinkingLevels: ["low", "high"] as HarnessModelOption["thinkingLevels"] };
const opusOption: HarnessModelOption = { ...OPUS, name: "Opus", images: true, ...levels };
const terraOption: HarnessModelOption = { ...TERRA, name: "Terra", ...levels };

const account = (id: string, provider: string, type: "oauth" | "api_key" = "oauth", email = `${id}@example.test`): HarnessComposerAccount => ({
	id, label: `Account ${id}`, email, signedIn: true, signIns: [{ provider, type, email }],
});

function setup(options: { shared?: SubagentRoleChoices; chat?: SubagentRoleChoices; auto?: AutoAccounts["pick"]; refusals?: Pick<AutoAccounts, "noteRefused" | "isRefused"> } = {}) {
	const state = {
		accounts: [account("claude", "anthropic"), account("gpt", "openai")],
		models: { claude: [opusOption], gpt: [terraOption] } as Record<string, HarnessModelOption[]>,
		shared: options.shared ?? {},
		refused: new Set<string>(),
		until: [] as (number | null | undefined)[],
		released: [] as string[],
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
		saveShared: async (change) => (state.shared = { ...state.shared, ...change }),
		auto: {
			pick: options.auto ?? (async () => ({ ok: false, why: "no-account", earliestResetAt: null })),
			release: (key) => state.released.push(key),
			noteRefused: (id, provider, untilMs) => {
				state.refused.add(`${id}:${provider}`);
				state.until.push(untilMs);
			},
			isRefused: (id, provider) => state.refused.has(`${id}:${provider}`),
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
		expect(await routing.prepare(routed, spawn("2", "worker"))).toMatchObject({ ok: false, problem: { code: "signed-out" } });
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
		expect(state.opened).toEqual([]);
	});

	it("never moves subscription work to an API key", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		state.accounts[1] = account("gpt", "openai", "api_key");
		expect(await routing.prepare(routed, spawn("1", "worker"))).toMatchObject({ ok: false, problem: { code: "api-key" } });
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

describe("Auto", () => {
	const auto = { accountId: "auto", model: TERRA, thinkingLevel: null, payment: "subscription" as const };

	it("runs on the account the shared policy names, and pins it", async () => {
		const { routing, routed } = setup({ shared: { worker: auto }, auto: async () => ({ ok: true, accountId: "gpt" }) });
		expect(await routing.prepare(routed, spawn("1", "worker"))).toMatchObject({ ok: true, route: { accountId: "gpt", auto: true } });
	});

	it("refuses an account that pays by API key, whoever named it", async () => {
		const { routing, routed, state } = setup({ shared: { worker: auto }, auto: async () => ({ ok: true, accountId: "gpt" }) });
		state.accounts[1] = account("gpt", "openai", "api_key");
		expect(await routing.prepare(routed, spawn("1", "worker"))).toMatchObject({ ok: false, problem: { code: "api-key" } });
		expect(state.released).toEqual(["1"]);
	});

	it.each([["limits", "auto-limits"], ["no-reading", "auto-no-data"], ["unread-models", "auto-no-data"], ["no-account", "auto-none"]] as const)("says why it found nobody: %s", async (why, code) => {
		const { routing, routed } = setup({ shared: { worker: auto }, auto: async () => ({ ok: false, why, earliestResetAt: null }) });
		expect(await routing.prepare(routed, spawn("1", "worker"))).toMatchObject({ ok: false, problem: { code } });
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
		await routing.answer("chat-a", [{ key: "role:worker", pick: null }, { key: "role:scout", pick: claude }], "shared");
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
		await Promise.all([routing.answer("chat-a", [{ key: "role:worker", pick: gpt }], "shared"), routing.answer("chat-a", [{ key: "role:worker", pick: null }], "shared")]);
		expect(await waiting).toMatchObject({ ok: true, route: { accountId: "gpt" } });
	});

	it("leaves another chat's sheet alone", async () => {
		const { routing, routed, chatOf } = setup();
		void routing.prepare(routed, spawn("1", "worker"));
		void routing.prepare(chatOf("chat-b").routed, spawn("2", "worker"));
		await settle();
		await routing.answer("chat-a", [{ key: "role:worker", pick: null }], "shared");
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
		expect(routing.setup("chat-a")).toMatchObject([{ key: "attempt:1", replaces: { problem: { code: "refused" }, current: { accountId: "gpt" } } }]);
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
		const kept = () => setup({ refusals: { noteRefused: noteHarnessAccountRefused, isRefused: isHarnessAccountRefused } });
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
