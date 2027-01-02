import type { HarnessProviderFailure } from "../../../shared/harness-provider-failure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessComposerAccount, HarnessModelOption } from "../../../shared/harness-conversation";
import { followsChat, type HarnessSubagentRole, type StoredRole, type SubagentAccounts, type SubagentRoleChoices, type SubagentRoute, type SubagentSetupItem } from "../../../shared/harness-subagent-roles";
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
function setup(options: { shared?: SubagentRoleChoices; chat?: SubagentRoleChoices; recheckMs?: number } = {}) {
	const state = {
		accounts: [account("claude", "anthropic"), account("gpt", "openai")],
		models: { claude: [opusOption], gpt: [terraOption] } as Record<string, HarnessModelOption[]>,
		shared: options.shared ?? {},
		chosen: {} as SubagentAccounts,
		readings: {} as Record<string, HarnessUsageReading>,
		chatAccount: null as string | null,
		excluded: [] as string[],
		runsOn: null as Awaited<ReturnType<RoutedChat["runsOn"]>>,
		opened: [] as [string, string][],
	};
	_setHarnessAutoDeps({ accounts: async () => ({ accounts: state.accounts }), models: async (id) => state.models[id] ?? [], reading: (id) => state.readings[id] ?? null, subscription: (id) => id, excluded: async () => new Set(state.excluded) });
	const routing = new SubagentRouting({
		accounts: async () => state.accounts,
		models: async (id) => {
			if (!state.accounts.some((each) => each.id === id && each.signedIn)) throw new Error(`No models for ${id}`);
			return state.models[id] ?? [];
		},
		worker: async (id, set) => {
			state.opened.push([id, set]);
			return { id } as unknown as HarnessAccountWorker;
		},
		shared: () => state.shared,
		saveShared: async (change) => {
			state.shared = Object.fromEntries(Object.entries({ ...state.shared, ...change }).filter(([, choice]) => choice)) as SubagentRoleChoices;
		},
		chosenAccounts: () => state.chosen,
		saveAccounts: async (change) => (state.chosen = Object.fromEntries(Object.entries({ ...state.chosen, ...change }).filter(([, kept]) => kept)) as SubagentAccounts),
		recheckMs: options.recheckMs ?? 5,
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
			runsOn: async () => state.runsOn,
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

const spawn = (childId: string, role: HarnessSubagentRole, rest = {}) => ({ childId, label: `job ${childId}`, role, ...rest });
const claude = { accountId: "claude", model: OPUS, thinkingLevel: null, payment: "subscription" as const };
const gpt = { accountId: "gpt", model: TERRA, thinkingLevel: "high" as const, payment: "subscription" as const };
const modelOf = (role?: StoredRole) => (role && !followsChat(role) ? role.model : role);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
beforeEach(() => _resetUsageReadings());
afterEach(() => _setHarnessAutoDeps({}));

describe("a role that follows its chat", () => {
	const offer = (provider: string, ...ids: string[]): HarnessModelOption[] => ids.map((id) => ({ provider, id, name: id, thinkingLevels: ["low", "high"] }));
	const SOL = "gpt-6.2-sol";
	const ASTRA = offer("openai", "gpt-6.3-astra", "gpt-6.1-sol", SOL, "gpt-6.3-sol-healthcare");

	it("keeps a fork on the calling account and model even with a lighter default and a second subscription", async () => {
		const { routing, routed, state, subscriptions } = setup();
		subscriptions("caller", "other");
		state.models.caller = state.models.other = ASTRA;
		const session = { ...gpt, accountId: "caller", model: { provider: "openai", id: ASTRA[0].id } };
		expect(await routing.prepare(routed, spawn("1", "worker", { session, fork: true }))).toMatchObject({ ok: true, route: session });
		state.accounts.shift();
		expect(await routing.prepare(routed, spawn("2", "worker", { session, fork: true }))).toMatchObject({ ok: false });
	});

	it.each([
		["Astra: the newest plain Sol", ASTRA, SOL],
		["a newer Sol its list does not confirm", [...ASTRA, { ...offer("openai", "gpt-6.4-sol")[0], unlisted: true as const }], SOL],
		["Opus: the newest Sonnet, 5.10 after 5.9", offer("anthropic", "claude-opus-5-6", "claude-sonnet-5-9", "claude-sonnet-5-10"), "claude-sonnet-5-10"],
		["Bedrock: a Sonnet of the chat's region", offer("amazon-bedrock", "us.anthropic.claude-opus-5-6", "global.anthropic.claude-sonnet-5-8", "us.anthropic.claude-sonnet-5-6"), "us.anthropic.claude-sonnet-5-6"],
		["Sonnet: the chat's own", offer("anthropic", "claude-sonnet-5-5", "claude-sonnet-5-6"), "claude-sonnet-5-5"],
		["no Sonnet from 5.6 on: the chat's own", offer("anthropic", "claude-opus-5-6", "claude-sonnet-5-5"), "claude-opus-5-6"],
		["another maker: the chat's own", offer("google", "gemini-4-pro", "gemini-4-flash"), "gemini-4-pro"],
	])("runs by default on a lighter model of its chat's account. %s", async (_, models, runs) => {
		const { routing, routed, state } = setup();
		const [{ provider, id }] = models;
		const payment = provider === "openai" || provider === "anthropic" ? "subscription" as const : "api" as const;
		state.accounts = [account("own", provider, payment === "api" ? "api_key" : "oauth")];
		state.models = { own: models };
		state.chosen = { [`session:${provider}:own`]: { accountId: "own", payment: "api", pinned: true } };
		// The chat's effort is one the lighter model lacks.
		models[0].thinkingLevels = ["low", "medium", "high"];
		const session = { accountId: "own", model: { provider, id }, thinkingLevel: "medium" as const, payment };
		expect(await routing.prepare(routed, spawn("1", "scout", { session }))).toMatchObject({ ok: true, route: { accountId: "own", model: { provider, id: runs }, thinkingLevel: runs === id ? "medium" : "high", from: "lower" } });
		expect(await routing.named(routed, { role: "scout", effort: "medium", session })).toMatchObject({ ok: runs === id });
		expect(await routing.prepare(routed, spawn("review", "reviewer", { session }))).toMatchObject({ ok: true, route: { ...session, from: "inherit" } });
		state.shared = { scout: "inherit" };
		expect(await routing.prepare(routed, spawn("2", "scout", { session }))).toMatchObject({ ok: true, route: { model: { id }, thinkingLevel: "medium", from: "inherit" } });
	});

	it("pays for the lighter model by the chat's key only once asked, and goes on when the role changes meanwhile", async () => {
		const made = setup();
		const { routing, routed, state } = made;
		state.accounts = [account("gpt", "openai", "api_key")];
		state.models.gpt = ASTRA;
		const session = { ...gpt, model: { provider: "openai", id: "gpt-6.3-astra" }, payment: "api" as const };
		const jobs = ["1", "2"].map((id) => routing.prepare(routed, spawn(id, "scout", { session })));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ jobs: [{ id: "1" }, { id: "2" }], account: { why: { code: "key", session: true } } }]));
		await routing.setSharedRole("scout", "inherit");
		await vi.waitFor(() => expect(routing.setup("chat-a")[0]?.jobs).toHaveLength(2));
		await routing.answer("chat-a", [{ key: routing.setup("chat-a")[0].key, accountId: "gpt" }], "shared");
		for (const job of jobs) expect(await job).toMatchObject({ ok: true, route: { model: session.model, payment: "api" } });
		expect(await routing.prepare(routed, spawn("3", "worker", { session }))).toMatchObject({ ok: true, route: { model: { id: SOL }, payment: "api" } });
	});

	it("asks again before a key agreed for the lighter model pays for the chat's own", async () => {
		const { routing, routed, state } = setup();
		state.accounts = [account("gpt", "openai", "api_key")];
		state.models.gpt = ASTRA;
		const session = { ...gpt, model: { provider: "openai", id: "gpt-6.3-astra" }, payment: "api" as const };
		const job = routing.prepare(routed, spawn("1", "scout", { session }));
		const why = (code: string) => vi.waitFor(() => expect(routing.setup("chat-a")[0]?.account?.why.code).toBe(code));
		await why("key");
		noteHarnessAccountRefused("gpt", "openai", Date.now() + HOUR);
		const once = () => routing.answer("chat-a", [{ key: routing.setup("chat-a")[0].key, accountId: "gpt", once: true }], "shared");
		await once();
		await why("refused");
		_resetUsageReadings();
		await routing.setSharedRole("scout", "inherit");
		await why("key");
		await once();
		expect(await job).toMatchObject({ ok: true, route: { model: session.model, payment: "api" } });
	});

	it("lets a one-time yes for the lighter model never pay for the chat's own, however often the job goes back to wait", async () => {
		const { routing, routed, state } = setup();
		state.accounts = [account("gpt", "openai", "api_key")];
		state.models.gpt = ASTRA;
		const session = { ...gpt, model: { provider: "openai", id: "gpt-6.3-astra" }, payment: "api" as const };
		const asks = () => vi.waitFor(() => expect(routing.setup("chat-a")[0]?.account?.why.code).toBe("key"));
		const start = (queued?: SubagentRoute) => routing.prepare(routed, spawn("1", "scout", { session, ...(queued ? { queued } : {}) }));
		const answer = (once: boolean) => routing.answer("chat-a", [{ key: routing.setup("chat-a")[0].key, accountId: "gpt", ...(once ? { once } : {}) }], "shared");
		const first = start();
		await asks();
		await answer(true);
		const light = await first;
		if (!light.ok) throw new Error(light.message);
		state.shared = { scout: "inherit" };
		const second = start(light.route);
		await asks();
		await answer(false);
		const own = await second;
		if (!own.ok) throw new Error(own.message);
		expect(own.route.model).toEqual(session.model);
		state.chosen = {};
		const third = start(own.route);
		await asks();
		await answer(true);
		expect(await third).toMatchObject({ ok: true, route: { model: session.model } });
	});

	it("says that the account was removed or lost the lighter model, before the start and after", async () => {
		const { routing, routed, state } = setup();
		state.models.gpt = [...ASTRA];
		const session = { ...gpt, model: { provider: "openai", id: "gpt-6.3-astra" } };
		const prepared = await routing.prepare(routed, spawn("1", "scout", { session }));
		if (!prepared.ok) throw new Error(prepared.message);
		state.models.gpt = ASTRA.map((option) => ({ ...option, unlisted: true as const }));
		expect(await routing.open(prepared.route, "scout", "set", routed.id)).toMatchObject({ ok: false, problem: { code: "model" } });
		// The chat's own model may be missing from the list: the chat runs on it.
		expect(await routing.prepare(routed, spawn("2", "scout", { session }))).toMatchObject({ ok: true, route: { model: session.model } });
		state.accounts[1].signedIn = false;
		expect(await routing.prepare(routed, spawn("3", "scout", { session }))).toMatchObject({ ok: false, problem: { code: "signed-out" } });
		state.accounts.pop();
		expect(await routing.prepare(routed, spawn("4", "scout", { session }))).toMatchObject({ ok: false, problem: { code: "removed" } });
	});

	it("asks before charging Bedrock, then runs Opus 5.6 Medium on the parent's profile only", async () => {
		const { routing, routed, state } = setup();
		const model = { provider: "amazon-bedrock", id: "us.anthropic.claude-opus-5-6" };
		const session = { accountId: "west", model, payment: "api", thinkingLevel: "medium" };
		for (const id of ["east", "west"]) {
			state.accounts.push(account(id, model.provider, "api_key"));
			state.models[id] = [{ ...model, name: "Opus 5.6", thinkingLevels: ["medium", "high"] }];
		}
		state.chosen[model.provider] = { accountId: "east", payment: "api", pinned: true };
		const work = routing.prepare(routed, spawn("1", "scout", { session }));
		await vi.waitFor(() => expect(routing.setup(routed.id)[0]?.account?.options.map((o) => o.accountId)).toEqual(["west"]));
		const [{ key }] = routing.setup(routed.id);
		await routing.answer(routed.id, [{ key, accountId: "west", once: true }], "chat");
		const prepared = await work;
		expect(prepared).toMatchObject({ ok: true, route: { ...session, from: "lower" } });
		if (!prepared.ok) throw new Error(prepared.message);
		await routing.open(prepared.route, "scout", "set", routed.id);
		expect(state.opened).toEqual([["west", "set"]]);
		expect(state.chosen[model.provider].accountId).toBe("east");
	});

	it("ignores a different OpenAI pin and refuses an alias or a key after queuing", async () => {
		const { routing, routed, state, subscriptions } = setup({ shared: { worker: "inherit" } });
		subscriptions("other", "gpt");
		state.chosen.openai = { accountId: "other", payment: "subscription", pinned: true };
		state.chatAccount = "other";
		const prepared = await routing.prepare(routed, spawn("1", "worker", { session: gpt }));
		expect(prepared).toMatchObject({ ok: true, route: { ...gpt, from: "inherit" } });
		if (!prepared.ok) throw new Error(prepared.message);
		state.accounts[1] = account("gpt", "openai-codex");
		state.models.gpt = [{ ...terraOption, provider: "openai-codex" }];
		expect(await routing.open(prepared.route, "worker", "set", routed.id)).toMatchObject({ ok: false, routeAgain: false });
		state.accounts[1] = account("gpt", "openai", "api_key");
		state.models.gpt = [terraOption];
		expect(await routing.check(prepared.route, "worker")).toMatchObject({ ok: false });
		expect(state.opened).toEqual([]);
	});

	const KEY = { ...gpt, payment: "api" as const };
	const all = { worker: "inherit", scout: "inherit", vision: "inherit" } as const;
	const asks = ({ routing }: ReturnType<typeof setup>) => vi.waitFor(() => {
		const [item] = routing.setup("chat-a");
		expect(item).toBeDefined();
		return item;
	});

	it("waits out a limit on the same account, and does not ask twice for the same payment", async () => {
		const made = setup({ shared: all });
		made.state.accounts = [account("gpt", "openai", "api_key"), account("room", "openai")];
		made.state.models.room = [terraOption];
		const work = made.routing.prepare(made.routed, spawn("1", "worker", { session: KEY }));
		const paid = await asks(made);
		expect(paid.account?.why).toMatchObject({ code: "key", session: true });
		noteHarnessAccountRefused("gpt", "openai", Date.now() + HOUR);
		await made.routing.answer("chat-a", [{ key: paid.key, accountId: "gpt", once: true }], "shared");
		await vi.waitFor(() => expect(made.routing.setup("chat-a")).toMatchObject([{ account: { why: { code: "refused" }, options: [], waits: true } }]));
		_resetUsageReadings();
		const prepared = await work;
		expect(prepared).toMatchObject({ ok: true, route: { ...KEY, from: "inherit" } });
		if (!prepared.ok) return;
		noteHarnessAccountRefused("gpt", "openai", Date.now() + HOUR);
		expect(await made.routing.open(prepared.route, "worker", "set", "chat-a")).toMatchObject({ ok: false, routeAgain: true });
		const again = made.routing.prepare(made.routed, spawn("1", "worker", { session: KEY, queued: prepared.route }));
		expect((await asks(made)).account).toMatchObject({ waits: true, options: [] });
		_resetUsageReadings();
		expect(await again).toMatchObject({ ok: true, route: { accountId: "gpt", payment: "api" } });
	});

	it("starts at once when Settings keeps the provider to that key, or gives the role another model", async () => {
		const made = setup({ shared: all, recheckMs: 60_000 });
		made.state.accounts[1] = account("gpt", "openai", "api_key");
		const kept = made.routing.prepare(made.routed, spawn("1", "worker", { session: KEY }));
		await asks(made);
		await made.routing.setAccount("openai", "gpt");
		expect(await kept).toMatchObject({ ok: true, route: { accountId: "gpt" } });
		made.state.chosen = {};
		const changed = made.routing.prepare(made.routed, spawn("2", "worker", { session: KEY }));
		await asks(made);
		await made.routing.setSharedRole("worker", claude);
		expect(await changed).toMatchObject({ ok: true, route: { accountId: "claude", from: "shared" } });
		made.state.shared = all;
		noteHarnessAccountRefused("gpt", "openai", Date.now() + HOUR);
		const late = made.routing.prepare(made.routed, spawn("3", "worker", { session: KEY, queued: { ...KEY, accountLabel: "g", modelLabel: "Terra", from: "inherit" } }));
		await asks(made);
		await made.routing.setSharedRole("worker", claude);
		expect(await late).toMatchObject({ ok: true, route: { accountId: "claude", from: "shared" } });
	});

	it("runs what the parent runs, though its list no longer offers the model", async () => {
		const { routing, routed, state } = setup({ shared: all });
		state.models.gpt = [{ ...terraOption, unlisted: true }];
		expect(await routing.prepare(routed, spawn("1", "worker", { session: gpt }))).toMatchObject({ ok: true, route: gpt });
	});

	it("refuses an effort the session model lacks before anything starts", async () => {
		const { routing, routed, state } = setup({ shared: all });
		expect(await routing.named(routed, { role: "scout", effort: "max", session: gpt })).toMatchObject({ ok: false, error: expect.stringContaining("low, high") });
		Object.defineProperty(state.models, "gpt", { get: () => { throw new Error("worker gone"); } });
		expect(await routing.named(routed, { role: "scout", effort: "high", session: gpt })).toMatchObject({ ok: true });
	});

	it("is the default, over which a saved model stands, and which one chat can take back", async () => {
		const { routing, routed, state, chat } = setup({ shared: { scout: claude } });
		const route = async (role: "worker" | "scout") => {
			const prepared = await routing.prepare(routed, spawn(role, role, { session: gpt }));
			return prepared.ok && [prepared.route.accountId, prepared.route.thinkingLevel, prepared.route.from];
		};
		expect([await route("worker"), await route("scout")]).toEqual([["gpt", "high", "lower"], ["claude", null, "shared"]]);
		chat.choices = { scout: "inherit" };
		expect(await route("scout")).toEqual(["gpt", "high", "inherit"]);
		expect([state.shared, state.chosen]).toEqual([{ scout: claude }, {}]);
	});

	it("asks once which model Vision uses when the chat's reads no images, offering what an account can run now", async () => {
		const made = setup({ chat: { vision: "inherit" } });
		const { routing, routed, state, chat } = made;
		const reads = (id: string, name: string, provider: string): HarnessModelOption => ({ provider, id, name, images: true });
		state.accounts.push(account("spent", "google"), { ...account("out", "xai"), signedIn: false }, account("key", "mistral", "api_key"));
		Object.assign(state.models, { spent: [reads("s", "Spent", "google")], out: [reads("o", "Out", "xai")], key: [reads("p", "Pixtral", "mistral")] });
		noteHarnessAccountRefused("spent", "google", Date.now() + HOUR);
		const jobs = ["1", "2"].map((id) => routing.prepare(routed, spawn(id, "vision", { session: gpt })));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ key: "role:vision", jobs: [{ id: "1" }, { id: "2" }] }]));
		expect(routing.setup("chat-a")[0].images).toEqual({ model: "Terra", usable: [{ model: OPUS, name: "Opus" }, { model: { provider: "mistral", id: "p" }, name: "Pixtral", paid: true }] });
		// A second click, or a second window, finds nothing left to answer.
		await Promise.all([routing.answer("chat-a", [{ key: "role:vision", pick: claude }], "shared"), routing.answer("chat-a", [{ key: "role:vision" }], "shared")]);
		for (const job of jobs) expect(await job).toMatchObject({ ok: true, route: { accountId: "claude", model: OPUS } });
		expect(await routing.prepare(routed, spawn("3", "vision", { session: gpt }))).toMatchObject({ ok: true, route: { accountId: "claude" } });
		expect(state.shared.vision).toMatchObject({ model: OPUS });
		state.shared = {};
		chat.choices = {};
		state.models = { gpt: [terraOption] };
		expect(await routing.prepare(routed, spawn("4", "vision", { session: gpt }))).toMatchObject({ ok: false, problem: { code: "images", none: true } });
	});

	it("keeps an Always for the chat's key to roles that follow the chat, until it is taken back", async () => {
		const made = setup({ shared: { scout: { ...gpt, accountId: "unpicked", byProvider: true } } });
		const { routing, routed, state } = made;
		state.accounts = [account("gpt", "openai", "api_key"), account("sub", "openai")];
		state.models.sub = [terraOption];
		const work = routing.prepare(routed, spawn("1", "worker", { session: KEY }));
		const { key } = await asks(made);
		await routing.answer("chat-a", [{ key, accountId: "gpt" }], "shared");
		expect(await work).toMatchObject({ ok: true, route: { accountId: "gpt", payment: "api" } });
		expect(await routing.prepare(routed, spawn("2", "worker", { session: KEY }))).toMatchObject({ ok: true, route: { accountId: "gpt" } });
		expect(await routing.prepare(routed, spawn("3", "scout", { session: KEY }))).toMatchObject({ ok: true, route: { accountId: "sub", payment: "subscription" } });
		expect((await routing.settings(routed)).chatKeys).toEqual([{ provider: "openai", accountId: "gpt", label: "Account gpt" }]);
		await routing.forgetChatKey("openai", "gpt");
		void routing.prepare(routed, spawn("4", "worker", { session: KEY }));
		expect((await asks(made)).account?.why).toMatchObject({ code: "key", session: true });
	});

	it.each([
		["removed", (state: ReturnType<typeof setup>["state"]) => state.accounts.pop()],
		["signed-out", (state: ReturnType<typeof setup>["state"]) => (state.accounts[1].signedIn = false)],
		["model", (state: ReturnType<typeof setup>["state"]) => (state.models.gpt = [])],
	])("ends the wait for a limit when its account is %s", async (code, change) => {
		const made = setup();
		noteHarnessAccountRefused("gpt", "openai", Date.now() + HOUR);
		const work = made.routing.prepare(made.routed, spawn("1", "worker", { session: gpt }));
		await asks(made);
		change(made.state);
		expect(await work).toMatchObject({ ok: false, problem: { code } });
		expect(made.routing.setup("chat-a")).toEqual([]);
	});

	it("asks about the chat's key again when its Always is taken back during a limit", async () => {
		const made = setup();
		made.state.accounts[1] = account("gpt", "openai", "api_key");
		made.state.chosen = { "session:openai:gpt": { accountId: "gpt", payment: "api", pinned: true } };
		noteHarnessAccountRefused("gpt", "openai", Date.now() + HOUR);
		void made.routing.prepare(made.routed, spawn("1", "worker", { session: KEY }));
		expect((await asks(made)).account).toMatchObject({ why: { code: "refused" }, waits: true });
		await made.routing.forgetChatKey("openai", "gpt");
		_resetUsageReadings();
		await vi.waitFor(() => expect(made.routing.setup("chat-a")).toMatchObject([{ account: { why: { code: "key", session: true }, waits: false } }]));
	});

	it("offers Vision only models with the effort its call names, and says so before it starts when there are none", async () => {
		const { routing, routed, state } = setup();
		state.accounts.push(account("deep", "google"));
		state.models.deep = [{ provider: "google", id: "deep", name: "Deep", images: true, thinkingLevels: ["max"] }];
		const call = { role: "vision" as const, effort: "max" as const, session: gpt };
		expect(await routing.named(routed, call)).toMatchObject({ ok: true });
		void routing.prepare(routed, spawn("1", "vision", { session: gpt, asked: { thinkingLevel: "max" } }));
		await vi.waitFor(() => expect(routing.setup("chat-a")[0]?.images?.usable.map(({ name }) => name)).toEqual(["Deep"]));
		// Two jobs on one card: what is picked must do for both.
		const other = setup();
		Object.assign(other.state, { accounts: state.accounts, models: { ...state.models } });
		const stop = new AbortController();
		for (const asked of [undefined, { thinkingLevel: "max" }]) {
			void other.routing.prepare(other.routed, spawn(asked ? "4" : "3", "vision", { session: gpt, asked }), asked && stop.signal);
			await vi.waitFor(() => expect(other.routing.setup("chat-a")[0]?.jobs).toHaveLength(asked ? 2 : 1));
		}
		expect(other.routing.setup("chat-a")[0].images?.usable.map(({ name }) => name)).toEqual(["Deep"]);
		stop.abort();
		await vi.waitFor(() => expect(other.routing.setup("chat-a")[0].images?.usable.map(({ name }) => name)).toEqual(["Opus", "Deep"]));
		state.models.deep = [];
		expect(await routing.named(routed, call)).toMatchObject({ ok: false, error: expect.stringContaining('effort "max"') });
	});

	it("does not pay for a job sent back to wait by an Always taken back meanwhile", async () => {
		const made = setup();
		made.state.accounts[1] = account("gpt", "openai", "api_key");
		made.state.chosen = { "session:openai:gpt": { accountId: "gpt", payment: "api", pinned: true } };
		const first = await made.routing.prepare(made.routed, spawn("1", "worker", { session: KEY }));
		if (!first.ok) throw new Error(first.message);
		noteHarnessAccountRefused("gpt", "openai", Date.now() + HOUR);
		void made.routing.prepare(made.routed, spawn("1", "worker", { session: KEY, queued: first.route }));
		expect((await asks(made)).account?.waits).toBe(true);
		await made.routing.forgetChatKey("openai", "gpt");
		_resetUsageReadings();
		await vi.waitFor(() => expect(made.routing.setup("chat-a")).toMatchObject([{ account: { why: { code: "key", session: true }, waits: false } }]));
	});

	it("asks again before a job in line for a slot spends by an Always taken back meanwhile, and not one paid for by itself", async () => {
		const made = setup();
		const { routing, routed, state } = made;
		state.accounts[1] = account("gpt", "openai", "api_key");
		const start = async (id: string, once: boolean) => {
			const work = routing.prepare(routed, spawn(id, "worker", { session: KEY }));
			await routing.answer("chat-a", [{ key: (await asks(made)).key, accountId: "gpt", ...(once ? { once } : {}) }], "shared");
			const prepared = await work;
			if (!prepared.ok) throw new Error(prepared.message);
			return prepared.route;
		};
		const once = await start("1", true);
		const always = await start("2", false);
		expect(await routing.open(always, "worker", "set", "chat-a")).toMatchObject({ ok: true });
		await routing.forgetChatKey("openai", "gpt");
		expect(await routing.open(always, "worker", "set", "chat-a")).toMatchObject({ ok: false, code: "unasked" });
		expect(await routing.open(once, "worker", "set", "chat-a")).toMatchObject({ ok: true });
		// A no to a newer job is none to the one in line.
		const newer = routing.prepare(routed, spawn("3", "worker", { session: KEY }));
		await routing.answer("chat-a", [{ key: (await asks(made)).key }], "shared");
		expect(await newer).toMatchObject({ ok: false, code: "cancelled" });
		// It does cover one its account turned away.
		expect(await routing.prepare(routed, spawn("4", "worker", { session: KEY, queued: once }))).toMatchObject({ ok: false, code: "cancelled" });
		void routing.prepare(routed, spawn("2", "worker", { session: KEY, queued: always }));
		expect((await asks(made)).account?.why).toMatchObject({ code: "key", session: true });
	});

	it("asks about a key its chat has left on a card of its own, whose no does not refuse the chat's key", async () => {
		const made = setup();
		const { routing, routed, state } = made;
		state.accounts[1] = account("gpt", "openai", "api_key");
		const goesOn: SubagentRoute = { ...KEY, accountLabel: "Account gpt", modelLabel: "Terra", from: "lower" };
		state.runsOn = { accountId: "claude", provider: "anthropic", payment: "subscription" };
		const old = routing.prepare(routed, spawn("1", "worker", { goesOn }));
		const left = await asks(made);
		expect(left.account?.why).toMatchObject({ code: "key", moved: true });
		await routing.answer("chat-a", [{ key: left.key }], "shared");
		expect(await old).toMatchObject({ ok: false, code: "cancelled" });
		state.runsOn = { accountId: "gpt", provider: "openai", payment: "api" };
		void routing.prepare(routed, spawn("2", "worker", { session: KEY }));
		expect((await asks(made)).account?.why).not.toHaveProperty("moved");
		// It leaves while the question is open: the card changes with it.
		state.runsOn = { accountId: "gpt", provider: "openai", payment: "subscription" };
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ account: { why: { moved: true } }, jobs: [{ id: "2" }] }]));
	});

	it.each([["leaves the key", false], ["comes back to it", true]])("takes no yes to a card whose chat %s before any recheck, and asks anew", async (_, left) => {
		const made = setup({ recheckMs: HOUR });
		const { routing, routed, state } = made;
		state.accounts[1] = account("gpt", "openai", "api_key");
		const onKey = { accountId: "gpt", provider: "openai", payment: "api" as const };
		const away = { accountId: "claude", provider: "anthropic", payment: "subscription" as const };
		for (const once of [true, false]) {
			state.runsOn = left ? away : onKey;
			const job = routing.prepare(routed, spawn(`once ${once}`, "worker", { session: KEY }));
			const shown = await asks(made);
			expect(!!(shown.account?.why as { moved?: true }).moved).toBe(left);
			state.runsOn = left ? onKey : away;
			await routing.answer("chat-a", [{ key: shown.key, accountId: "gpt", ...(once ? { once } : {}) }], "shared");
			expect(state.chosen).toEqual({});
			const updated = await asks(made);
			expect(updated).toMatchObject({ jobs: [{ id: `once ${once}` }] });
			expect(!!(updated.account?.why as { moved?: true }).moved).toBe(!left);
			// The card that is true now takes the answer.
			await routing.answer("chat-a", [{ key: updated.key, accountId: "gpt", ...(once ? { once } : {}) }], "shared");
			expect(await job).toMatchObject({ ok: true, route: { accountId: "gpt", payment: "api" } });
		}
		expect(state.chosen).toHaveProperty("session:openai:gpt");
	});

	it("takes no yes to a chat's key it leaves while a move in the same answer is checked", async () => {
		const made = setup({ recheckMs: HOUR, shared: { scout: claude } });
		const { routing, routed, state } = made;
		state.accounts[1] = account("gpt", "openai", "api_key");
		state.accounts.push(account("aws", "amazon-bedrock", "api_key"));
		state.runsOn = { accountId: "gpt", provider: "openai", payment: "api" };
		void routing.prepare(routed, spawn("1", "worker", { session: KEY }));
		const { key } = await asks(made);
		noteHarnessAccountRefused("claude", "anthropic", Date.now() + HOUR);
		const moves = routing.prepare(routed, spawn("2", "scout"));
		await vi.waitFor(() => expect(routing.setup("chat-a")[1]?.moves).toBeDefined());
		Object.defineProperty(state.models, "aws", { get: () => {
			state.runsOn = { accountId: "claude", provider: "anthropic", payment: "subscription" };
			return [bedrockOption];
		} });
		await routing.answer("chat-a", [{ key, accountId: "gpt" }, { key: "account:anthropic", pick: { model: BEDROCK, thinkingLevel: null }, accountId: "aws", payment: "api" }], "shared");
		expect(await moves).toMatchObject({ ok: true, route: { accountId: "aws", payment: "api" } });
		expect(state.chosen).toEqual({});
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ jobs: [{ id: "1" }], account: { why: { moved: true } } }]));
	});

	it("does not ask for a Vision model that was saved while a second job still looked for one", async () => {
		const { routing, routed, state } = setup();
		void routing.prepare(routed, spawn("1", "vision", { session: gpt }));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toHaveLength(1));
		let reads = 0;
		let list = (_: HarnessModelOption[]) => {};
		const late = new Promise<HarnessModelOption[]>((resolve) => (list = resolve));
		Object.defineProperty(state.models, "claude", { configurable: true, get: () => (reads++ ? [opusOption] : late) });
		const second = routing.prepare(routed, spawn("2", "vision", { session: gpt }));
		await vi.waitFor(() => expect(reads).toBe(1));
		await routing.answer("chat-a", [{ key: "role:vision", pick: claude }], "shared");
		list([opusOption]);
		expect(await second).toMatchObject({ ok: true, route: { accountId: "claude" } });
	});

	it("follows a role changed just before its question would appear", async () => {
		const made = setup();
		made.state.accounts[1] = account("gpt", "openai", "api_key");
		let reads = 0;
		const routed = { ...made.routed, choices: async () => (reads++ ? { worker: claude } : {}) };
		expect(await made.routing.prepare(routed, spawn("1", "worker", { session: KEY }))).toMatchObject({ ok: true, route: { accountId: "claude" } });
	});

	it("says why a job an older dev3 held cannot inherit", async () => {
		const { routing, routed } = setup();
		expect(await routing.prepare(routed, spawn("1", "worker"))).toMatchObject({ ok: false, problem: { code: "no-session" } });
	});
});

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

describe("a wait for the account the user keeps to", () => {
	it("says so and offers another once that account is signed out", async () => {
		const { routing, routed, state, subscriptions } = setup({ shared: { worker: gpt } });
		subscriptions("mine", "other");
		await routing.setAccount("openai", "mine");
		noteHarnessAccountRefused("mine", "openai", Date.now() + HOUR);
		void routing.prepare(routed, spawn("1", "worker"));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ account: { why: { code: "refused" }, waits: true } }]));
		state.accounts[0].signedIn = false;
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ account: { why: { code: "signed-out" }, waits: false, options: [{ accountId: "other" }] } }]));
	});

	it("asks about the key left over when the subscription every job waits for is removed", async () => {
		const { routing, routed, state, subscriptions } = setup({ shared: { worker: gpt } });
		subscriptions("sub");
		state.accounts.push(account("paid", "openai", "api_key"));
		state.models.paid = [terraOption];
		noteHarnessAccountRefused("sub", "openai", Date.now() + HOUR);
		for (const id of ["1", "2", "3"]) void routing.prepare(routed, spawn(id, "worker"));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ jobs: [{}, {}, {}], account: { waits: true } }]));
		state.accounts.shift();
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ jobs: [{}, {}, {}], account: { why: { code: "key" }, waits: false, options: [{ accountId: "paid" }] } }]));
	});

	it("never offers one job the key that only another job's model needs", async () => {
		const { routing, routed, state, subscriptions } = setup({ shared: { worker: gpt, scout: { ...gpt, model: { provider: "openai", id: "pro" } } } });
		subscriptions("mine", "other");
		state.accounts.push(account("paid", "openai", "api_key"));
		state.models.paid = [terraOption, { ...terraOption, id: "pro", name: "Pro" }];
		await routing.setAccount("openai", "mine");
		noteHarnessAccountRefused("mine", "openai", Date.now() + HOUR);
		const worker = routing.prepare(routed, spawn("1", "worker"));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toHaveLength(1));
		const scout = routing.prepare(routed, spawn("2", "scout"));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([
			{ jobs: [{ id: "1" }], account: { waits: true, options: [{ accountId: "other" }] } },
			{ jobs: [{ id: "2" }], account: { waits: false, options: [{ accountId: "paid", payment: "api" }] } },
		]));
		await routing.answer("chat-a", [{ key: routing.setup("chat-a")[1].key, accountId: "paid", once: true }], "shared");
		expect(await scout).toMatchObject({ ok: true, route: { accountId: "paid" } });
		_resetUsageReadings();
		expect(await worker).toMatchObject({ ok: true, route: { accountId: "mine", payment: "subscription" } });
	});

	it.each([["this time", { once: true as const }, ["gpt"]], ["always, though it is at its limit", {}, ["gpt", "other"]]])("takes no yes to a provider's key once there is a subscription: %s", async (_, answer, added) => {
		const { routing, routed, state } = setup({ shared: { worker: gpt }, recheckMs: HOUR });
		state.accounts = [account("paid", "openai", "api_key")];
		for (const id of ["paid", ...added]) state.models[id] = [terraOption];
		const job = routing.prepare(routed, spawn("1", "worker"));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ account: { why: { code: "key" } } }]));
		if (added.length > 1) for (const id of added) noteHarnessAccountRefused(id, "openai", Date.now() + HOUR);
		state.accounts.push(...added.map((id) => account(id, "openai")));
		const yes = () => routing.answer("chat-a", [{ key: "account:openai", accountId: "paid", ...answer }], "shared");
		await yes();
		expect(state.chosen).toEqual({});
		if (added.length > 1) {
			// Both are at a limit: the new card offers the same key, and a second click on the old one does not take it.
			await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ account: { waits: true, options: [{ accountId: "paid" }] } }]));
			await yes();
			expect(routing.setup("chat-a")).toMatchObject([{ jobs: [{ id: "1" }] }]);
			expect(state.chosen).toEqual({});
			_resetUsageReadings();
			await routing.answer("chat-a", [{ key: routing.setup("chat-a")[0].key, pick: { model: TERRA, thinkingLevel: null }, accountId: "gpt", payment: "subscription" }], "shared");
		}
		expect(await job).toMatchObject({ ok: true, route: { accountId: "gpt", payment: "subscription" } });
	});

	it("takes a yes to a key at once when the only subscription with the model is at its limit and kept out of Auto", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt }, recheckMs: HOUR });
		state.accounts = [account("lacks", "openai"), account("kept", "openai"), account("paid", "openai", "api_key")];
		state.models.kept = state.models.paid = [terraOption];
		state.models.lacks = [{ ...terraOption, id: "other" }];
		state.excluded = ["kept"];
		noteHarnessAccountRefused("kept", "openai", Date.now() + HOUR);
		const job = routing.prepare(routed, spawn("1", "worker"));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ account: { why: { code: "auto-excluded" }, options: [{ accountId: "paid" }] } }]));
		await routing.answer("chat-a", [{ key: "account:openai", accountId: "paid", once: true }], "shared");
		expect(await job).toMatchObject({ ok: true, route: { accountId: "paid", payment: "api" } });
	});

	it("answers only the card that was clicked, and a no to it ends no job of another", async () => {
		const own = (id: string) => ({ own: { id, name: id, choice: { model: { provider: "openai", id }, thinkingLevel: null } } });
		const option = (id: string) => ({ ...terraOption, id, name: id });
		for (const answer of [{ accountId: "paid", once: true as const }, {}]) {
			const { routing, routed, state, subscriptions } = setup();
			subscriptions("mine");
			state.accounts.push(account("paid", "openai", "api_key"));
			state.models = { mine: [option("b"), option("c")], paid: [option("a"), option("b"), option("c")] };
			await routing.setAccount("openai", "mine");
			noteHarnessAccountRefused("mine", "openai", Date.now() + HOUR);
			const ended: string[] = [];
			for (const id of ["a", "b", "c"]) {
				void routing.prepare(routed, spawn(id, "worker", own(id))).then((end) => ended.push(`${id}:${end.ok ? end.route.payment : end.code}`));
				await vi.waitFor(() => expect(routing.setup("chat-a").flatMap(({ jobs }) => jobs)).toContainEqual(expect.objectContaining({ id })));
			}
			state.models.mine = [option("c")];
			const cardOf = (id: string) => routing.setup("chat-a").find(({ jobs }) => jobs.length === 1 && jobs[0].id === id);
			await vi.waitFor(() => expect(cardOf("b")?.account?.waits).toBe(false));
			await routing.answer("chat-a", [{ key: cardOf("b")?.key ?? "", ...answer }], "shared");
			await settle();
			expect(ended).toEqual([answer.once ? "b:api" : "b:cancelled"]);
			state.models.mine = [];
			await vi.waitFor(() => expect(cardOf("c")?.account).toMatchObject({ why: { code: "model" }, waits: false }));
			_resetUsageReadings();
		}
	});

	it("still asks about the key of the Vision model just picked, while another chat is slow and after a no to another card", async () => {
		const pixtral = { provider: "mistral", id: "p" };
		const { routing, routed, state } = setup({ chat: { worker: { ...claude, model: pixtral } } });
		state.accounts = [account("gpt", "openai"), account("key", "mistral", "api_key")];
		state.models = { gpt: [terraOption], key: [{ ...pixtral, name: "Pixtral", images: true }] };
		const slow: RoutedChat = { ...routed, id: "chat-b", setupChanged: () => {}, choices: () => new Promise((resolve) => setTimeout(() => resolve({}), 30)) };
		const cards = () => routing.setup("chat-a").map(({ key }) => key);
		for (const scope of ["shared", "chat"] as const) {
			state.shared = {};
			const job = routing.prepare(routed, spawn(scope, "vision", { session: gpt }));
			if (scope === "shared") void routing.prepare(slow, spawn("b", "vision", { session: gpt }));
			else void routing.prepare(routed, spawn("w", "worker"));
			await vi.waitFor(() => expect([cards(), routing.setup("chat-b")]).toEqual(scope === "shared" ? [["role:vision"], [expect.anything()]] : [["role:vision", "account:mistral"], expect.anything()]));
			if (scope === "chat") await routing.answer("chat-a", [{ key: "account:mistral" }], "chat");
			await routing.answer("chat-a", [{ key: "role:vision", pick: { model: pixtral, thinkingLevel: null } }], scope);
			await vi.waitFor(() => expect(cards()).toEqual(["account:mistral"]));
			await routing.answer("chat-a", [{ key: "account:mistral", accountId: "key", once: true }], "shared");
			expect(await job).toMatchObject({ ok: true, route: { accountId: "key" } });
		}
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
		expect([state.shared.worker, chat.choices]).toEqual([gpt, {}]);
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
		expect([modelOf(state.shared.worker), state.chosen]).toEqual([TERRA, {}]);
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

	it("goes on with an account whose AWS session expired, but not with one whose key was rejected", async () => {
		const { routing, state } = setup();
		bedrock(state, "aws");
		const rejected: HarnessProviderFailure = { kind: "sign-in", provider: "amazon-bedrock", credential: "api_key", phase: "before-reply" };
		routing.failed(paid, { failure: { ...rejected, session: "aws-sso" } });
		expect(await routing.open(paid, "worker", "", "chat-a")).toMatchObject({ ok: true });
		routing.failed(paid, { failure: rejected });
		expect(await routing.open(paid, "worker", "", "chat-a")).toMatchObject({ ok: false });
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

describe("a subagent whose provider is at its limit", () => {
	const limited = async (options: Parameters<typeof setup>[0] = { shared: { worker: gpt } }, rest = {}) => {
		const made = setup(options);
		made.state.accounts.push(account("aws", "amazon-bedrock", "api_key"));
		made.state.models.aws = [bedrockOption];
		const refused: SubagentRoute = { ...gpt, accountLabel: "Account gpt", modelLabel: "Terra", from: "shared", auto: true };
		made.routing.failed(refused, { failure: { kind: "usage-limit", provider: "openai", credential: "oauth", phase: "before-reply" } });
		const work = made.routing.prepare(made.routed, spawn("1", "worker", { queued: refused, ...rest }));
		await vi.waitFor(() => expect(made.routing.setup("chat-a")).toMatchObject([{ key: "account:openai", account: { waits: true, options: [] }, moves: { out: [{ accountId: "gpt", provider: "openai" }] } }]));
		return { ...made, work };
	};
	const opus = { model: OPUS, thinkingLevel: null };
	const onBedrock = { key: "account:openai", pick: { model: BEDROCK, thinkingLevel: null } };

	it("moves to another provider's account for this start, and saves nothing", async () => {
		const { routing, state, chat, work } = await limited();
		await routing.answer("chat-a", [{ key: "account:openai", pick: opus, accountId: "claude", payment: "subscription" }], "shared");
		expect(await work).toMatchObject({ ok: true, route: { accountId: "claude", model: OPUS, from: "attempt" } });
		expect([state.shared, chat.choices, state.chosen]).toEqual([{ worker: gpt }, {}, {}]);
	});

	it("keeps the model where the role's own choice is when told to, and never the paid account", async () => {
		const { routing, routed, state, chat, work } = await limited({ shared: { worker: gpt }, chat: { worker: gpt } });
		await routing.answer("chat-a", [{ ...onBedrock, accountId: "aws", payment: "api", keep: "chat" }], "shared");
		expect(await work).toMatchObject({ ok: true, route: { accountId: "aws", payment: "api" } });
		expect([state.shared.worker, modelOf(chat.choices.worker), state.chosen]).toEqual([gpt, BEDROCK, {}]);
		void routing.prepare(routed, spawn("2", "worker"));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ key: "account:amazon-bedrock", account: { why: { code: "key" } } }]));
	});

	it("never pays by key without the user's word for that key", async () => {
		const { routing, state, work } = await limited();
		state.accounts[0] = account("claude", "anthropic", "api_key");
		expect(await routing.answer("chat-a", [{ key: "account:openai", pick: opus, accountId: "claude", payment: "subscription" }], "shared")).toMatchObject({ problems: { "account:openai": { code: "api-key" } } });
		await routing.answer("chat-a", [{ key: "account:openai" }], "shared");
		expect(await work).toMatchObject({ ok: false, code: "cancelled" });
	});

	it("says that keeping the model is what fails, when the account subagents keep to lacks it", async () => {
		const { routing, state, work } = await limited();
		state.accounts.push(account("other", "anthropic"));
		state.chosen.anthropic = { accountId: "other", payment: "subscription", pinned: true };
		const answer = { key: "account:openai", pick: opus, accountId: "claude", payment: "subscription" as const };
		expect(await routing.answer("chat-a", [{ ...answer, keep: "shared" }], "shared")).toMatchObject({ problems: { "account:openai": { code: "model", accountId: "other", keeping: true } } });
		expect(state.shared).toEqual({ worker: gpt });
		await routing.answer("chat-a", [answer], "shared");
		expect(await work).toMatchObject({ ok: true, route: { accountId: "claude" } });
	});

	it("keeps the pick for a restarted one's role only when told to", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		const failed: SubagentRoute = { ...gpt, accountLabel: "Account gpt", modelLabel: "Terra", from: "shared" };
		routing.failed(failed, { error: "You have hit your usage limit" });
		const work = routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: failed } }));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ key: "attempt:1", keeps: { roles: ["worker"], scope: "shared" } }]));
		await routing.answer("chat-a", [{ key: "attempt:1", pick: opus, keep: "shared" }], "chat");
		expect(await work).toMatchObject({ ok: true, route: { accountId: "claude" } });
		expect(state.shared.worker).toMatchObject({ model: OPUS });
	});

	const subscription = { key: "account:openai", pick: opus, accountId: "claude", payment: "subscription" as const };
	const paid = { ...onBedrock, accountId: "aws", payment: "api" as const };

	it("starts on the key that was picked, whatever account the kept model gets later", async () => {
		const codex = { provider: "openai-codex", id: "terra" };
		const { routing, routed, state } = setup({ shared: { worker: { ...gpt, model: codex, byProvider: true } } });
		const plan = { ...terraOption, ...codex };
		state.accounts = [account("gpt", "openai-codex"), { ...account("both", "openai-codex"), signIns: [{ provider: "openai-codex", type: "oauth" }, { provider: "openai", type: "api_key" }] }];
		state.models = { gpt: [plan], both: [plan, terraOption] };
		state.chosen.openai = { accountId: "gpt", payment: "subscription", pinned: true };
		for (const id of ["gpt", "both"]) noteHarnessAccountRefused(id, "openai-codex", Date.now() + HOUR);
		const work = routing.prepare(routed, spawn("1", "worker"));
		await vi.waitFor(() => expect(routing.setup("chat-a")[0]?.moves).toBeDefined());
		await routing.answer("chat-a", [{ key: "account:openai", pick: { model: TERRA, thinkingLevel: null }, accountId: "both", payment: "api", keep: "shared" }], "shared");
		expect(await work).toMatchObject({ ok: true, route: { accountId: "both", payment: "api" } });
	});

	it("moves and keeps only the jobs the user saw", async () => {
		const { routing, routed, state, work } = await limited({ shared: { worker: gpt, scout: gpt } });
		void routing.prepare(routed, spawn("2", "scout"));
		await vi.waitFor(() => expect(routing.setup("chat-a")[0]?.jobs).toHaveLength(2));
		await routing.answer("chat-a", [{ ...paid, jobs: ["1"], keep: "shared" }], "shared");
		expect(await work).toMatchObject({ ok: true, route: { payment: "api" } });
		expect(routing.setup("chat-a")).toMatchObject([{ jobs: [{ id: "2" }] }]);
		expect(state.shared).toMatchObject({ worker: { model: BEDROCK }, scout: { model: TERRA } });
	});

	it("follows a choice this chat gets, and an account whose limit passes, while the card is open", async () => {
		const { routing, state, chat } = await limited();
		state.readings.claude = used(100);
		await vi.waitFor(() => expect(routing.setup("chat-a")[0].moves?.out).toHaveLength(2));
		delete state.readings.claude;
		await vi.waitFor(() => expect(routing.setup("chat-a")[0].moves?.out).toEqual([{ accountId: "gpt", provider: "openai" }]));
		chat.choices = { worker: gpt };
		await routing.roleChosen("chat-a");
		expect(routing.setup("chat-a")[0].keeps?.scope).toBe("chat");
	});

	it("asks before a kept key takes over from the subscription the user moved it to", async () => {
		const { routing, routed, state, work } = await limited();
		state.accounts.push(account("key", "anthropic", "api_key"));
		state.models.key = [opusOption];
		state.chosen.anthropic = { accountId: "key", payment: "api", pinned: true };
		await routing.answer("chat-a", [subscription], "shared");
		const done = await work;
		if (!done.ok) throw new Error(done.message);
		noteHarnessAccountRefused("claude", "anthropic", Date.now() + HOUR);
		const again = routing.prepare(routed, spawn("1", "worker", { queued: done.route }));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ key: "account:anthropic", account: { options: [{ accountId: "key", payment: "api" }] } }]));
		// Refused for a moment as the user says yes: it waits for that key, and nothing else is asked.
		noteHarnessAccountRefused("key", "anthropic", Date.now() + 50);
		await routing.answer("chat-a", [{ key: "account:anthropic", accountId: "key" }], "shared");
		expect(await again).toMatchObject({ ok: true, route: { accountId: "key", payment: "api" } });
		// A Restart is a new start: the key the user keeps to pays for it, as for any other.
		expect(await routing.prepare(routed, spawn("2", "worker", { replaces: { id: "1", route: done.route } }))).toMatchObject({ ok: true, route: { accountId: "key" } });
	});

	it("leaves a follow-up where it is when a new subagent on the same card moves", async () => {
		const { routing, routed, state } = setup({ shared: { worker: { accountId: "unpicked", model: BEDROCK, thinkingLevel: null, payment: "api", byProvider: true } } });
		for (const id of ["aws", "other"]) {
			state.accounts.push(account(id, "amazon-bedrock", "api_key"));
			state.models[id] = [bedrockOption];
		}
		state.chosen["amazon-bedrock"] = { accountId: "aws", payment: "api", pinned: true };
		noteHarnessAccountRefused("aws", "amazon-bedrock", Date.now() + HOUR);
		void routing.prepare(routed, spawn("follow", "worker", { goesOn: { accountId: "aws", accountLabel: "Account aws", model: BEDROCK, modelLabel: "Opus on Bedrock", thinkingLevel: null, payment: "api", from: "shared" } }));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ jobs: [{ id: "follow" }], account: { waits: true } }]));
		expect(routing.setup("chat-a")[0].moves).toBeUndefined();
		const work = routing.prepare(routed, spawn("new", "worker"));
		await vi.waitFor(() => expect(routing.setup("chat-a")[0].jobs).toHaveLength(2));
		expect(routing.setup("chat-a")[0].moves?.jobs).toEqual(["new"]);
		await routing.answer("chat-a", [{ ...subscription, key: "account:amazon-bedrock", jobs: ["follow", "new"] }], "shared");
		expect(await work).toMatchObject({ ok: true, route: { accountId: "claude" } });
		expect(routing.setup("chat-a")).toMatchObject([{ jobs: [{ id: "follow" }] }]);
	});

	it("says where the model is kept for a job left on the card after this chat got its own", async () => {
		const { routing, routed, chat } = await limited({ shared: { worker: gpt, scout: gpt }, chat: { scout: gpt } });
		for (const [id, role] of [["2", "scout"], ["3", "worker"]] as const) void routing.prepare(routed, spawn(id, role));
		await vi.waitFor(() => expect(routing.setup("chat-a")[0]?.jobs).toHaveLength(3));
		await routing.answer("chat-a", [{ ...subscription, jobs: ["1", "2"], keep: "chat" }], "shared");
		expect(chat.choices.worker).toMatchObject({ model: OPUS });
		expect(routing.setup("chat-a")).toMatchObject([{ jobs: [{ id: "3" }], keeps: { roles: ["worker"], scope: "chat" } }]);
	});

	it("offers the same to subagents that follow their chat, and asks before a kept key pays for one that was not on the card", async () => {
		const { routing, routed, state, chat } = setup({ recheckMs: HOUR });
		state.accounts.push(account("aws", "amazon-bedrock", "api_key"));
		state.models.aws = [bedrockOption];
		noteHarnessAccountRefused("gpt", "openai", Date.now() + HOUR);
		const [once, kept, unseen] = ["1", "2", "3"].map((id) => routing.prepare(routed, spawn(id, "worker", { session: gpt })));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ jobs: [{ id: "1" }, { id: "2" }, { id: "3" }], account: { waits: true }, moves: { jobs: ["1", "2", "3"], out: [{ accountId: "gpt", provider: "openai" }] }, keeps: { roles: ["worker"], scope: "shared" } }]));
		const [{ key }] = routing.setup("chat-a");
		await routing.answer("chat-a", [{ ...subscription, key, jobs: ["1"] }], "shared");
		expect(await once).toMatchObject({ ok: true, route: { accountId: "claude", model: OPUS, from: "attempt" } });
		expect([state.shared, chat.choices, state.chosen, routing.setup("chat-a")]).toMatchObject([{}, {}, {}, [{ key, jobs: [{ id: "2" }, { id: "3" }] }]]);
		await routing.answer("chat-a", [{ ...paid, key, jobs: ["2"], keep: "shared" }], "shared");
		expect(await kept).toMatchObject({ ok: true, route: { accountId: "aws", payment: "api" } });
		expect([modelOf(state.shared.worker), state.chosen]).toEqual([BEDROCK, {}]);
		// It follows the role, whose model is another now.
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ key: "account:amazon-bedrock", jobs: [{ id: "3" }], account: { why: { code: "key" } } }]));
		await routing.answer("chat-a", [{ key: "account:amazon-bedrock" }], "shared");
		expect(await unseen).toMatchObject({ ok: false, code: "cancelled" });
	});

	it("keeps a card closed to other answers while its second one is saved, though the first ends meanwhile", async () => {
		const { routing, routed } = setup({ recheckMs: HOUR });
		noteHarnessAccountRefused("gpt", "openai", Date.now() + HOUR);
		const [one, two] = (["worker", "scout"] as const).map((role, i) => routing.prepare(routed, spawn(`${i + 1}`, role, { session: gpt })));
		await vi.waitFor(() => expect(routing.setup("chat-a")[0]?.jobs).toHaveLength(2));
		const [{ key }] = routing.setup("chat-a");
		const answer = (id: string) => routing.answer("chat-a", [{ ...subscription, key, jobs: [id], keep: "chat" }], "shared");
		const [told, saved] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const { choices, saveChoices } = routed;
		const first = answer("1");
		// The first has moved its job and still tells the others of the role; the second saves.
		routed.choices = async () => (await told.promise, choices());
		await one;
		routed.saveChoices = async (change) => (await saved.promise, saveChoices(change));
		const second = answer("2");
		await settle();
		told.resolve();
		await first;
		await routing.answer("chat-a", [{ key }], "shared");
		saved.resolve();
		await second;
		expect(await two).toMatchObject({ ok: true, route: { accountId: "claude" } });
	});

	it("asks about a job the user moved to a provider, though they had said no to an earlier one there", async () => {
		const { routing, routed, state, work } = await limited({ shared: { worker: gpt, scout: { ...gpt, model: OPUS, accountId: "unpicked", byProvider: true } } });
		noteHarnessAccountRefused("claude", "anthropic", Date.now() + 50);
		const refused = routing.prepare(routed, spawn("2", "scout"));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toHaveLength(2));
		await routing.answer("chat-a", [{ key: "account:anthropic" }], "shared");
		expect(await refused).toMatchObject({ ok: false, code: "cancelled" });
		await vi.waitFor(() => expect(harnessAccountOut("claude", "anthropic")).toBeNull());
		await routing.answer("chat-a", [subscription], "shared");
		const done = await work;
		if (!done.ok) throw new Error(done.message);
		state.readings.claude = used(100);
		void routing.prepare(routed, spawn("1", "worker", { queued: done.route }));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ key: "account:anthropic", jobs: [{ id: "1" }] }]));
	});

	it("waits for a kept key at its limit when the subscription a job moved to is gone, and asks before that key pays", async () => {
		const { routing, routed, state } = setup({ shared: { worker: gpt } });
		state.accounts = [account("gpt", "openai"), account("key", "anthropic", "api_key")];
		state.models.key = [opusOption];
		state.chosen.anthropic = { accountId: "key", payment: "api", pinned: true };
		noteHarnessAccountRefused("key", "anthropic", Date.now() + 100);
		const queued: SubagentRoute = { ...claude, accountLabel: "Account claude", modelLabel: "Opus", from: "attempt" };
		const work = routing.prepare(routed, spawn("1", "worker", { queued }));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ account: { waits: true, options: [] } }]));
		await vi.waitFor(() => expect(routing.setup("chat-a")).toMatchObject([{ account: { waits: false, options: [{ accountId: "key", payment: "api" }] } }]));
		await routing.answer("chat-a", [{ key: routing.setup("chat-a")[0].key, accountId: "key", once: true }], "shared");
		expect(await work).toMatchObject({ ok: true, route: { accountId: "key", payment: "api" } });
	});
});
