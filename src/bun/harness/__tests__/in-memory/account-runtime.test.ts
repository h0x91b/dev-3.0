import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExtendedRuntime } from "../../account-dir";
import { holdToSubscription } from "../../account-model";
import { applyAnthropicFloor } from "../../anthropic-catalog";
import { applyBedrockFloor } from "../../bedrock-catalog";
import { applyChatgptCatalogs, type ChatgptCatalogState } from "../../chatgpt-catalog";
import { ModelRuntime } from "../fixtures/pi-model-runtime";

type Runtime = Awaited<ReturnType<typeof ModelRuntime.create>>;

const HOUR = 3_600_000;
const oauth = (access: string) => ({ type: "oauth", access, refresh: `refresh-${access}`, expires: Date.now() + HOUR });
const key = (value: string) => ({ type: "api_key", key: value });
const custom = (apiKey: string, ids: string[]) => ({ providers: { own: { api: "openai-completions", baseUrl: "http://127.0.0.1:1", apiKey, models: ids.map((id) => ({ id })) } } });

let dir: string;
let lists: ChatgptCatalogState;
const write = (name: string, value: unknown, at = dir) => writeFileSync(join(at, name), JSON.stringify(value));

const addModels = async (runtime: Runtime): Promise<void> => {
	await applyChatgptCatalogs(runtime, lists, { refresh: false });
	applyAnthropicFloor(runtime);
	applyBedrockFloor(runtime);
};

/** As a turn builds it. */
async function built(at = dir): Promise<Runtime> {
	const runtime = await createExtendedRuntime(ModelRuntime, at, addModels);
	await runtime.getAvailable();
	return runtime;
}

/** pi's own way: a full pass at creation, and one more once dev3's models are in. */
async function reference(): Promise<Runtime> {
	const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json") });
	await addModels(runtime);
	await runtime.refresh({ allowNetwork: false });
	return runtime;
}

async function state(runtime: Runtime) {
	return {
		models: runtime.getModels(),
		available: runtime.getAvailableSnapshot(),
		error: runtime.getError(),
		signIns: await runtime.listCredentials(),
		providers: await Promise.all(runtime.getProviders().map(async ({ id }) => ({
			id,
			status: runtime.getProviderAuthStatus(id),
			configured: runtime.hasConfiguredAuth(id),
			oauth: runtime.isUsingOAuth(id),
			subscription: runtime.isUsingSubscription(id),
			auth: await runtime.getAuth(id).catch((error: Error) => error.message),
		}))),
	};
}

/** What the next turn would send for `provider`, after proving that everything else is what pi's own way gives. */
async function next(provider: string) {
	const runtime = await built();
	expect(await state(runtime)).toEqual(await state(await reference()));
	const auth = await runtime.getAuth(provider).catch(() => undefined);
	return { pays: auth?.auth.apiKey, source: auth?.source, status: runtime.getProviderAuthStatus(provider), oauth: runtime.isUsingOAuth(provider), offered: runtime.getAvailableSnapshot().filter((model) => model.provider === provider).map((model) => model.id) };
}

beforeEach(() => {
	vi.stubEnv("PI_OFFLINE", "1");
	for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_OAUTH_TOKEN", "DEV3_TEST_OWN_KEY"]) vi.stubEnv(name, undefined);
	vi.stubGlobal("fetch", async () => { throw new Error("no network in this test"); });
	dir = mkdtempSync(join(tmpdir(), "dev3-account-runtime-"));
	lists = { "openai-codex": { cache: { models: [], fetchedAt: Date.now() } } };
	write("auth.json", {});
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

describe("the runtime of the next turn, after the account changed", () => {
	it("follows a sign-in, a renewed token, a key in the subscription's place and a sign-out", async () => {
		expect(await next("anthropic")).toMatchObject({ pays: undefined, status: { configured: false }, offered: [] });
		write("auth.json", { anthropic: oauth("sk-ant-oat-first") });
		const first = await next("anthropic");
		expect(first).toMatchObject({ pays: "sk-ant-oat-first", source: "OAuth", oauth: true, status: { configured: true, source: "stored" } });
		expect(first.offered.length).toBeGreaterThan(0);
		write("auth.json", { anthropic: oauth("sk-ant-oat-other") });
		expect(await next("anthropic")).toMatchObject({ pays: "sk-ant-oat-other", oauth: true });
		write("auth.json", { anthropic: key("sk-ant-paid") });
		expect(await next("anthropic")).toMatchObject({ pays: "sk-ant-paid", oauth: false });
		write("auth.json", { openai: key("sk-openai") });
		expect(await next("anthropic")).toMatchObject({ pays: undefined, status: { configured: false }, offered: [] });
	});

	it("follows a custom provider, its key, its models and its removal", async () => {
		write("models.json", custom("one", ["a"]));
		expect(await next("own")).toMatchObject({ pays: "one", offered: ["a"], status: { configured: true, source: "models_json_key" } });
		write("models.json", custom("two", ["a", "b"]));
		expect(await next("own")).toMatchObject({ pays: "two", offered: ["a", "b"] });
		write("models.json", custom("$DEV3_TEST_OWN_KEY", ["a"]));
		expect((await next("own")).offered).toEqual([]);
		vi.stubEnv("DEV3_TEST_OWN_KEY", "from-env");
		expect(await next("own")).toMatchObject({ pays: "from-env", offered: ["a"] });
		rmSync(join(dir, "models.json"));
		expect((await next("own")).offered).toEqual([]);
	});

	it("follows the account's live ChatGPT list and the list pi stored itself", async () => {
		const jwt = `h.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fake" } })).toString("base64url")}.s`;
		write("auth.json", { "openai-codex": oauth(jwt), anthropic: key("k") });
		const all = (await next("openai-codex")).offered;
		lists = { "openai-codex": { cache: { models: [{ slug: all[0], displayName: "Only one" }], fetchedAt: Date.now() } } };
		expect((await next("openai-codex")).offered).not.toEqual(all);
		const [model] = (await built()).getModels("anthropic");
		write("models-store.json", { anthropic: { models: [{ ...model, id: "claude-stored-only" }], lastModified: Date.now() + HOUR, checkedAt: Date.now() } });
		expect((await next("anthropic")).offered).toContain("claude-stored-only");
		write("models-store.json", {});
		expect((await next("anthropic")).offered).not.toContain("claude-stored-only");
	});

	it("reads only its own account's files", async () => {
		const other = join(dir, "other");
		mkdirSync(other);
		write("auth.json", { anthropic: oauth("sk-ant-oat-mine") });
		write("auth.json", { anthropic: key("sk-ant-theirs") }, other);
		const pays = async (at: string) => (await (await built(at)).getAuth("anthropic"))?.auth.apiKey;
		expect([await pays(dir), await pays(other), await pays(dir)]).toEqual(["sk-ant-oat-mine", "sk-ant-theirs", "sk-ant-oat-mine"]);
	});
});

describe("one turn's runtime", () => {
	it("keeps a turn's subscription-only hold to that turn", async () => {
		write("auth.json", { anthropic: key("sk-ant-paid") });
		const [held, free] = [await built(), await built()];
		holdToSubscription(held as never, "Auto runs this chat");
		const model = free.getModels("anthropic")[0];
		await expect(held.getAuth(model)).rejects.toThrow("on a subscription only");
		expect((await free.getAuth(model))?.auth.apiKey).toBe("sk-ant-paid");
		expect((await (await built()).getAuth(model))?.auth.apiKey).toBe("sk-ant-paid");
	});

	it("reads the sign-ins once, and leaves pi's own refresh to what an extension adds later", async () => {
		write("auth.json", { anthropic: key("k") });
		const refresh = vi.spyOn(ModelRuntime.prototype, "refresh");
		const passes = vi.spyOn(ModelRuntime.prototype, "getAvailable");
		const runtime = await built();
		expect({ refreshes: refresh.mock.calls.length, passes: passes.mock.calls.length }).toEqual({ refreshes: 0, passes: 1 });
		runtime.registerProvider("late", { api: "openai-completions", baseUrl: "http://127.0.0.1:1", apiKey: "late-key", models: [{ id: "m", name: "m", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 10 }] });
		expect(refresh).toHaveBeenCalledTimes(1);
		await refresh.mock.results[0].value;
		expect(runtime.getAvailableSnapshot().some((model) => model.provider === "late")).toBe(true);
	});

	it("gives pi's refresh back when adding the models fails", async () => {
		let seen: Runtime | undefined;
		await expect(createExtendedRuntime(ModelRuntime, dir, (runtime) => { seen = runtime; throw new Error("no list"); })).rejects.toThrow("no list");
		expect(seen?.refresh).toBe(ModelRuntime.prototype.refresh);
	});
});
