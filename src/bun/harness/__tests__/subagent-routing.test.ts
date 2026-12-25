import type { HarnessProviderFailure } from "../../../shared/harness-provider-failure";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessComposerAccount, HarnessModelOption } from "../../../shared/harness-conversation";
import type { SubagentAccounts, SubagentRoleChoices, SubagentRoute, SubagentSetupItem } from "../../../shared/harness-subagent-roles";
import type { HarnessAccountWorker } from "../account-worker";
import { noteHarnessAccountRefused, _resetUsageReadings } from "../usage-readings";
import { harnessAccountOut } from "../auto-account";
import { type AccountLimits, type RoutedChat, SubagentRouting } from "../subagent-routing";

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
		recheckMs: 5,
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
});

describe("one account per provider", () => {
	const asked = async ({ routing, routed }: ReturnType<typeof setup>, role: "worker" | "scout" = "worker", id = "1") => {
		const waiting = routing.prepare(routed, spawn(id, role));
		await settle();
		return { waiting, item: routing.setup("chat-a")[0] };
	};

	it("never takes a key unasked, and takes it once the user agreed", async () => {
		const made = setup({ shared: { worker: { ...gpt, accountId: "unpicked", byProvider: true } } });
		made.state.accounts[1] = account("gpt", "openai", "api_key");
		const { waiting, item } = await asked(made);
		expect(item.account).toMatchObject({ why: { code: "key", account: "Account gpt" }, options: [{ payment: "api" }] });
		await made.routing.answer("chat-a", [{ key: item.key, accountId: "gpt" }], "shared");
		expect(await waiting).toMatchObject({ ok: true, route: { payment: "api" } });
		expect(await made.routing.prepare(made.routed, spawn("2", "worker"))).toMatchObject({ ok: true, route: { payment: "api" } });
	});

	it("takes no yes for its subagents from the key its own chat runs on", async () => {
		const made = setup({ shared: { worker: { ...claude, accountId: "unpicked", byProvider: true } } });
		made.state.accounts[0] = account("claude", "anthropic", "api_key");
		const { item } = await asked(made);
		expect(item.account).toMatchObject({ why: { code: "key", accountId: "claude" }, options: [{ payment: "api" }] });
		expect(made.state.opened).toEqual([]);
	});

	describe("that cannot work now", () => {
		it("asks only while it cannot: the wait ends on the user's own account once its limit resets, and a stop closes the card", async () => {
			const made = setup({ shared: { worker: gpt } });
			made.state.accounts.push(account("spare", "openai"));
			made.state.models.spare = [terraOption];
			made.state.out.set("gpt", { until: 5_000, spent: true });
			const { waiting, item } = await asked(made);
			expect(item.account).toMatchObject({ why: { code: "limit" }, options: [{ accountId: "spare" }] });
			const stop = new AbortController();
			const stopped = made.routing.prepare(made.routed, spawn("2", "worker"), stop.signal);
			await settle();
			stop.abort();
			expect(await stopped).toMatchObject({ ok: false, code: "cancelled" });
			expect(made.routing.setup("chat-a")[0].jobs.map((job) => job.id)).toEqual(["1"]);
			made.state.out.clear();
			expect(await waiting).toMatchObject({ ok: true, route: { accountId: "gpt", payment: "subscription" } });
			await vi.waitFor(() => expect(made.chat.seen[made.chat.seen.length - 1]).toEqual([]));
			expect(made.state.chosen).toEqual({});
		});

		it("offers no key in place of a subscription, and fails at once with nobody else to ask about", async () => {
			const made = setup({ shared: { worker: gpt } });
			made.state.accounts.push(account("paid", "openai", "api_key"));
			made.state.models.paid = [terraOption];
			made.state.out.set("gpt", { until: 5_000, spent: true });
			expect(await made.routing.prepare(made.routed, spawn("1", "worker"))).toMatchObject({ ok: false, problem: { code: "limit", until: 5_000 } });
		});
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

	describe("with the refusals dev3 keeps", () => {
		const kept = () => setup({ refusals: { noteRefused: noteHarnessAccountRefused, out: harnessAccountOut } });
		beforeEach(() => _resetUsageReadings());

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
});

