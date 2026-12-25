/**
 * dev3 harness accounts (H4d): their own registry and dirs, apart from every terminal agent's accounts,
 * and the host's sign-in sessions. No real credential anywhere: fake keys and a fake runtime only.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountOwnName } from "../../../shared/harness-account-label";
import type { HarnessSignInProvider, HarnessSignInState } from "../../../shared/harness-accounts";
import { harnessApiKeyOptions, harnessSignInDetail, harnessSignInChoices, harnessSignInLabel, harnessSignInName, parseHarnessSignIns } from "../../../shared/harness-accounts";
import { listAgentAccounts, type AccountPaths } from "../../agent-accounts";
import type { HarnessSignInHandlers, HarnessSignInResult } from "../account-worker";
import {
	createHarnessAccountDir,
	discardHarnessAccountDir,
	harnessAccount,
	harnessAccountDir,
	harnessAccountEffortDefaults,
	harnessComposerAccounts,
	listHarnessAccounts,
	readHarnessContextLimits,
	readPiCompactionReserve,
	withContextLimits,
	registerHarnessAccount,
	removeHarnessAccount,
	renameHarnessAccount,
	setDefaultHarnessAccount,
	writeHarnessContextLimits,
} from "../accounts";
import type { WorkerToHost } from "../protocol";
import { HarnessSignIns, type SignInWorker, signInFailure } from "../sign-in";
import { runSignIn, type SignInRuntime, signInProviders, toSignInEvent } from "../sign-in-runner";

let tmp = "";
let root = "";
let piPaths: AccountPaths;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "dev3-harness-accounts-"));
	root = join(tmp, "dev3", "harness-accounts");
	piPaths = {
		accountsDir: join(tmp, "dev3", "agent-accounts"),
		claudeHome: join(tmp, "home", ".claude"),
		claudeJson: join(tmp, "home", ".claude.json"),
		codexHome: join(tmp, "home", ".codex"),
		ompAgentHome: join(tmp, "home", ".omp", "agent"),
		piAgentHome: join(tmp, "home", ".pi", "agent"),
	};
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

/** Everything under a dir, as relative paths: proves what a step wrote. */
function tree(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

function signedInAccount(label = "Claude"): string {
	const id = createHarnessAccountDir(root);
	writeFileSync(join(harnessAccountDir(root, id), "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "sk-fake" } }));
	registerHarnessAccount(id, label, root);
	return id;
}

describe("the registry", () => {
	it("registers, renames, defaults and removes accounts in its own root", () => {
		const a = signedInAccount("First");
		const b = signedInAccount("Second");
		expect(listHarnessAccounts(root)).toMatchObject({
			defaultId: a,
			accounts: [
				{ id: a, label: "First", signIns: [{ provider: "anthropic", type: "api_key" }] },
				{ id: b, label: "Second" },
			],
		});
		renameHarnessAccount(b, "  Work  ", root);
		setDefaultHarnessAccount(b, root);
		expect(listHarnessAccounts(root).defaultId).toBe(b);
		expect(listHarnessAccounts(root).accounts[1].label).toBe("Work");
		removeHarnessAccount(b, root);
		expect(existsSync(harnessAccountDir(root, b))).toBe(false);
		expect(listHarnessAccounts(root)).toMatchObject({ defaultId: a, accounts: [{ id: a }] });
	});

	it("keeps apart a name dev3 gave and one the user typed, in a file an older dev3 reads and may rewrite", () => {
		const id = signedInAccount("ChatGPT");
		const own = () => accountOwnName(listHarnessAccounts(root).accounts[0]);
		const file = join(root, "accounts.json");
		const olderDev3Rewrites = () => {
			const { version, defaultId, accounts } = JSON.parse(readFileSync(file, "utf8"));
			writeFileSync(file, JSON.stringify({ version, defaultId, accounts: accounts.map(({ id: key, label, createdAt }: Record<string, unknown>) => ({ id: key, label, createdAt })) }));
		};
		expect(own()).toBeNull();
		expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ version: 1, defaultId: id, accounts: [{ id, label: "ChatGPT" }] });
		// Also the state of every account made before dev3 kept who named it.
		olderDev3Rewrites();
		expect(own()).toBeNull();
		renameHarnessAccount(id, "Work", root);
		olderDev3Rewrites();
		expect(own()).toBe("Work");
		renameHarnessAccount(id, "ChatGPT", root);
		expect(own()).toBe("ChatGPT");
		renameHarnessAccount(id, "", root);
		expect(own()).toBeNull();
		expect(listHarnessAccounts(root).accounts[0].label).toBe("Claude");
	});

	it("refuses an id that is not a plain path segment", () => {
		expect(() => harnessAccountDir(root, "../agent-accounts")).toThrow("Invalid harness account id");
	});

	it("discards an unregistered dir but never a registered account", () => {
		const loose = createHarnessAccountDir(root);
		const kept = signedInAccount();
		discardHarnessAccountDir(loose, root);
		discardHarnessAccountDir(kept, root);
		expect(existsSync(harnessAccountDir(root, loose))).toBe(false);
		expect(existsSync(harnessAccountDir(root, kept))).toBe(true);
	});

	it("sweeps a day-old abandoned sign-in dir when a new one starts, but nothing recent or registered", () => {
		const abandoned = createHarnessAccountDir(root);
		const recent = createHarnessAccountDir(root);
		const kept = signedInAccount();
		const dayAgo = (Date.now() - 25 * 60 * 60 * 1000) / 1000;
		utimesSync(harnessAccountDir(root, abandoned), dayAgo, dayAgo);
		utimesSync(harnessAccountDir(root, kept), dayAgo, dayAgo);
		createHarnessAccountDir(root);
		expect(existsSync(harnessAccountDir(root, abandoned))).toBe(false);
		expect(existsSync(harnessAccountDir(root, recent))).toBe(true);
		expect(existsSync(harnessAccountDir(root, kept))).toBe(true);
	});

	it("an unreadable registry deletes nothing and is never rewritten; only a missing one is empty", () => {
		expect(listHarnessAccounts(root)).toEqual({ accounts: [], defaultId: null });
		const kept = signedInAccount();
		const dayAgo = (Date.now() - 3 * 24 * 60 * 60 * 1000) / 1000;
		utimesSync(harnessAccountDir(root, kept), dayAgo, dayAgo);
		for (const broken of ['{ "version": 2, ', '{ "version": 2, "accounts": [] }', "[]"]) {
			writeFileSync(join(root, "accounts.json"), broken);
			expect(() => createHarnessAccountDir(root)).toThrow("Cannot read the dev3 harness accounts file");
			expect(() => listHarnessAccounts(root)).toThrow("nothing was changed");
			expect(() => registerHarnessAccount(kept, "x", root)).toThrow("Cannot read");
			expect(() => discardHarnessAccountDir(kept, root)).toThrow("Cannot read");
			expect(readFileSync(join(root, "accounts.json"), "utf8")).toBe(broken);
			expect(existsSync(join(harnessAccountDir(root, kept), "auth.json"))).toBe(true);
		}
	});

	it("reads only provider ids and types from auth.json, never a value", () => {
		expect(parseHarnessSignIns({ anthropic: { type: "oauth", access: "x" }, google: { type: "api_key", key: "y" }, junk: { type: "?" } })).toEqual([
			{ provider: "anthropic", type: "oauth" },
			{ provider: "google", type: "api_key" },
		]);
		expect(parseHarnessSignIns(null)).toEqual([]);
	});

	it("reads a sign-in's email from a field pi stored or from the OAuth token's claims, never from an API key", () => {
		const jwt = (claims: unknown) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
		expect(
			parseHarnessSignIns({
				"openai-codex": { type: "oauth", access: jwt({ "https://api.openai.com/profile": { email: "me@example.com" } }) },
				other: { type: "oauth", access: "opaque", email: "you@example.com" },
				plain: { type: "oauth", access: jwt({ email: "not-an-email" }) },
				google: { type: "api_key", key: "y", email: "key@example.com" },
			}),
		).toEqual([
			{ provider: "openai-codex", type: "oauth", email: "me@example.com" },
			{ provider: "other", type: "oauth", email: "you@example.com" },
			{ provider: "plain", type: "oauth" },
			{ provider: "google", type: "api_key" },
		]);
	});
});

describe("isolation from terminal agents' accounts", () => {
	it("a dev3 harness account writes nothing where pi's accounts or ~/.pi live", async () => {
		signedInAccount();
		expect(tree(piPaths.accountsDir)).toEqual([]);
		expect(tree(join(tmp, "home"))).toEqual([]);
		expect((await listAgentAccounts(piPaths)).pi.accounts).toEqual([]);
	});

	it("a pi account is invisible to the harness, and the harness refuses its id", async () => {
		mkdirSync(join(piPaths.accountsDir, "pi", "pi-1"), { recursive: true });
		writeFileSync(join(piPaths.accountsDir, "pi", "pi-1", "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "sk-fake" } }));
		writeFileSync(join(piPaths.accountsDir, "pi-accounts.json"), JSON.stringify({ version: 1, activeId: "pi-1", accounts: [{ id: "pi-1", label: "pi", logins: [], createdAt: 1 }] }));
		expect((await listAgentAccounts(piPaths)).pi.accounts.map((a) => a.id)).toEqual(["pi-1"]);
		expect(harnessComposerAccounts(root)).toEqual({ accounts: [], activeId: null });
		await expect(harnessAccount("pi-1", root)).rejects.toThrow("Unknown dev3 harness account");
		expect(tree(root)).toEqual([]);
	});

	it("the composer gets dev3 harness accounts, with the agent dir under its own root", async () => {
		const id = signedInAccount("Claude");
		const unsigned = createHarnessAccountDir(root);
		registerHarnessAccount(unsigned, "Empty", root);
		expect(harnessComposerAccounts(root)).toEqual({
			accounts: [
				{ id, label: "Claude", named: "auto", signedIn: true, signIns: [{ provider: "anthropic", type: "api_key" }] },
				{ id: unsigned, label: "Empty", named: "auto", signedIn: false, signIns: [] },
			],
			activeId: id,
		});
		expect(await harnessAccount(id, root)).toEqual({ id, agentDir: join(root, id) });
	});
});

describe("provider labels", () => {
	const providers: HarnessSignInProvider[] = [
		{ id: "google", name: "Google", apiKey: { name: "Gemini API key" } },
		{ id: "github-copilot", name: "GitHub Copilot", oauth: { name: "GitHub Copilot", label: null, subscription: true } },
		{ id: "openai", name: "OpenAI", oauth: { name: "OpenAI (ChatGPT subscription)", label: "Sign in with ChatGPT", subscription: true } },
		{ id: "anthropic", name: "Anthropic", oauth: { name: "Anthropic (Claude Pro/Max)", label: null, subscription: true } },
	];

	it("names a sign-in by what the user subscribes to, and lists subscriptions first", () => {
		expect(harnessSignInChoices(providers).map((p) => p.id)).toEqual(["anthropic", "openai", "github-copilot", "google"]);
		expect(providers.map(harnessSignInLabel)).toEqual(["Google", "GitHub Copilot", "ChatGPT (OpenAI)", "Claude"]);
	});

	it("names a sign-in on an account the way its button did, so the two ChatGPT sign-ins and an OpenAI key tell apart", () => {
		expect(harnessSignInName({ provider: "openai", type: "oauth" })).toBe("ChatGPT (OpenAI)");
		expect(harnessSignInName({ provider: "openai-codex", type: "oauth" })).toBe("ChatGPT (Codex)");
		expect(harnessSignInName({ provider: "openai", type: "api_key" })).toBe("OpenAI");
		expect(harnessSignInName({ provider: "anthropic", type: "oauth" })).toBe("Claude");
		expect(harnessSignInName({ provider: "newcomer", type: "oauth" })).toBe("newcomer");
	});

	it("offers only known subscriptions, keeps an unknown one's API key, and hides the runtime's own gateway", () => {
		const choices = harnessSignInChoices([
			...providers,
			{ id: "radius", name: "Radius", oauth: { name: "Radius", label: null, subscription: true }, apiKey: { name: "Radius API key" } },
			{ id: "newcomer", name: "Newcomer", oauth: { name: "Newcomer OAuth", label: null, subscription: true }, apiKey: { name: "Newcomer API key" } },
			{ id: "oauth-only", name: "OAuth only", oauth: { name: "OAuth only", label: null, subscription: true } },
		]);
		expect(choices.map((p) => p.id)).toEqual(["anthropic", "openai", "github-copilot", "google", "newcomer"]);
		expect(choices.find((p) => p.id === "newcomer")).toEqual({ id: "newcomer", name: "Newcomer", apiKey: { name: "Newcomer API key" } });
	});

	it("drops a detail line that only repeats the button", () => {
		expect(providers.map(harnessSignInDetail)).toEqual([null, null, "OpenAI (ChatGPT subscription)", "Anthropic (Claude Pro/Max)"]);
	});

	it("tells apart two API-key providers that share a key name", () => {
		const options = harnessApiKeyOptions([
			...providers,
			{ id: "cloudflare-workers-ai", name: "Cloudflare Workers AI", apiKey: { name: "Cloudflare API key" } },
			{ id: "cloudflare-ai-gateway", name: "Cloudflare AI Gateway", apiKey: { name: "Cloudflare API key" } },
		]);
		expect(options.map((o) => o.label)).toEqual(["Cloudflare API key (Cloudflare AI Gateway)", "Cloudflare API key (Cloudflare Workers AI)", "Gemini API key"]);
	});
});

describe("the worker side of a sign-in", () => {
	function fakeRuntime(login: SignInRuntime["login"]): SignInRuntime {
		return {
			getProviders: () => [
				{ id: "anthropic", name: "Anthropic", auth: { oauth: { name: "Anthropic (Claude Pro/Max)", isSubscription: true }, apiKey: { name: "Anthropic API key", login: () => {} } } },
				{ id: "ambient", name: "Ambient", auth: { apiKey: { name: "env only" } } },
			],
			login,
			logout: async () => {},
		};
	}

	it("lists providers that can sign in, dropping ambient-only ones", () => {
		expect(signInProviders(fakeRuntime(async () => ({})))).toEqual([
			{ id: "anthropic", name: "Anthropic", oauth: { name: "Anthropic (Claude Pro/Max)", label: null, subscription: true }, apiKey: { name: "Anthropic API key" } },
		]);
	});

	it("relays prompts and events, and resolves a prompt with the user's answer", async () => {
		const posts: WorkerToHost[] = [];
		let answered = "";
		const handle = runSignIn(
			fakeRuntime(async (_id, _type, interaction) => {
				interaction.notify({ type: "auth_url", url: "https://fake.example/authorize", instructions: "go" });
				interaction.notify({ type: "unknown-thing" });
				answered = await interaction.prompt({ type: "manual_code", message: "Paste the code" });
				return {};
			}),
			{ loginId: "L", providerId: "anthropic", method: "oauth", deviceId: "d" },
			(m) => posts.push(m),
		);
		await vi.waitFor(() => expect(posts.some((m) => m.type === "sign-in-prompt")).toBe(true));
		const prompt = posts.find((m) => m.type === "sign-in-prompt") as Extract<WorkerToHost, { type: "sign-in-prompt" }>;
		handle.answer(prompt.prompt.id, "fake-code", false);
		await handle.done;
		expect(answered).toBe("fake-code");
		expect(posts.map((m) => m.type)).toEqual(["sign-in-event", "sign-in-prompt", "sign-in-done"]);
		expect(posts[posts.length - 1]).toEqual({ type: "sign-in-done", loginId: "L", ok: true });
	});

	it("closes a prompt the flow no longer wants, and a cancel ends the sign-in as cancelled", async () => {
		const posts: WorkerToHost[] = [];
		const handle = runSignIn(
			fakeRuntime(async (_id, _type, interaction) => {
				const step = new AbortController();
				const pending = interaction.prompt({ type: "manual_code", message: "Paste", signal: step.signal }).catch(() => "callback");
				step.abort();
				expect(await pending).toBe("callback");
				return interaction.prompt({ type: "secret", message: "key" });
			}),
			{ loginId: "L", providerId: "anthropic", method: "api_key", deviceId: "d" },
			(m) => posts.push(m),
		);
		await vi.waitFor(() => expect(posts.filter((m) => m.type === "sign-in-prompt")).toHaveLength(2));
		handle.cancel();
		await handle.done;
		expect(posts.map((m) => m.type)).toEqual(["sign-in-prompt", "sign-in-prompt-closed", "sign-in-prompt", "sign-in-prompt-closed", "sign-in-done"]);
		expect(posts[posts.length - 1]).toMatchObject({ type: "sign-in-done", ok: false, cancelled: true });
	});

	it("keeps only plain fields of an event", () => {
		expect(toSignInEvent({ type: "device_code", userCode: "AB-CD", verificationUri: "https://fake.example/device", intervalSeconds: 5 })).toEqual({
			type: "device_code",
			userCode: "AB-CD",
			verificationUri: "https://fake.example/device",
		});
		expect(toSignInEvent({ type: "auth_url" })).toBeNull();
	});
});

describe("sign-in sessions on the host", () => {
	const PROVIDERS: HarnessSignInProvider[] = [{ id: "anthropic", name: "Anthropic", oauth: { name: "Anthropic (Claude Pro/Max)", label: null, subscription: true }, apiKey: { name: "Anthropic API key" } }];

	/** A worker whose sign-in asks for one secret and writes a fake credential into the account's auth.json. */
	function fakeWorker(agentDir: string, outcome: "ok" | "fail" = "ok") {
		let handlers: HarnessSignInHandlers | null = null;
		let resolve: ((r: HarnessSignInResult) => void) | null = null;
		const answers: unknown[] = [];
		const worker: SignInWorker & { answers: unknown[]; terminated: boolean } = {
			answers,
			terminated: false,
			signInProviders: async () => PROVIDERS,
			signIn: (_loginId, request, h) => {
				handlers = h;
				h.onEvent({ type: "progress", message: "Starting" });
				h.onPrompt({ id: "p1", type: "secret", message: "Enter the key" });
				return new Promise((r) => {
					resolve = (result) => {
						if (result.ok) writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ [request.providerId]: { type: request.method, key: "sk-fake" } }));
						r(result);
					};
				});
			},
			answerSignIn: (_loginId, _promptId, answer) => {
				answers.push(answer);
				handlers?.onPromptClosed("p1");
				resolve?.("cancel" in answer ? { ok: false, cancelled: true } : outcome === "ok" ? { ok: true } : { ok: false, error: "Bad key" });
			},
			cancelSignIn: () => resolve?.({ ok: false, cancelled: true }),
			terminate: async () => {
				worker.terminated = true;
			},
		};
		return worker;
	}

	function sessions(outcome: "ok" | "fail" = "ok") {
		const pushed: HarnessSignInState[] = [];
		const workers: ReturnType<typeof fakeWorker>[] = [];
		let changed = 0;
		const signIns = new HarnessSignIns({
			root,
			worker: (account) => {
				const worker = fakeWorker(account.agentDir, outcome);
				workers.push(worker);
				return worker;
			},
			push: (state) => pushed.push(state),
			accountsChanged: () => {
				changed += 1;
			},
		});
		return { signIns, pushed, workers, changed: () => changed };
	}

	async function ready(signIns: HarnessSignIns, accountId: string | null): Promise<HarnessSignInState> {
		const opened = await signIns.open(accountId);
		await vi.waitFor(() => expect(signIns.get(opened.sessionId)?.phase).toBe("choose"));
		return signIns.get(opened.sessionId)!;
	}

	it("registers a new account only when its first sign-in succeeds, named after it", async () => {
		const { signIns, pushed, workers, changed } = sessions();
		const session = await ready(signIns, null);
		expect(listHarnessAccounts(root).accounts).toEqual([]);
		signIns.start(session.sessionId, "anthropic", "api_key");
		expect(signIns.get(session.sessionId)).toMatchObject({ phase: "running", progress: "Starting", prompt: { id: "p1", type: "secret" } });
		signIns.answer(session.sessionId, "p1", "sk-fake");
		await vi.waitFor(() => expect(signIns.get(session.sessionId)?.phase).toBe("succeeded"));
		expect(listHarnessAccounts(root).accounts).toMatchObject([{ id: session.accountId, label: "Anthropic API key", signIns: [{ provider: "anthropic", type: "api_key" }] }]);
		expect(changed()).toBe(1);
		await signIns.close(session.sessionId);
		expect(workers[0].terminated).toBe(true);
		expect(existsSync(harnessAccountDir(root, session.accountId))).toBe(true);
		// No pushed state carries the answer.
		expect(JSON.stringify(pushed)).not.toContain("sk-fake");
	});

	it("discards a new account whose session closes without a sign-in", async () => {
		const { signIns } = sessions("fail");
		const session = await ready(signIns, null);
		signIns.start(session.sessionId, "anthropic", "api_key");
		signIns.answer(session.sessionId, "p1", "sk-wrong");
		await vi.waitFor(() => expect(signIns.get(session.sessionId)).toMatchObject({ phase: "failed", error: "Bad key" }));
		expect(signIns.reset(session.sessionId).phase).toBe("choose");
		await signIns.close(session.sessionId);
		expect(existsSync(harnessAccountDir(root, session.accountId))).toBe(false);
		expect(listHarnessAccounts(root).accounts).toEqual([]);
	});

	it("a declined prompt goes back to choosing; an existing account is never discarded", async () => {
		const id = signedInAccount();
		const { signIns } = sessions();
		const session = await ready(signIns, id);
		expect(session.isNew).toBe(false);
		signIns.start(session.sessionId, "anthropic", "oauth");
		signIns.answer(session.sessionId, "p1", null);
		await vi.waitFor(() => expect(signIns.get(session.sessionId)?.phase).toBe("choose"));
		await signIns.close(session.sessionId);
		expect(existsSync(harnessAccountDir(root, id))).toBe(true);
	});

	it("refuses an unknown account, a provider it does not offer, and a second sign-in at once", async () => {
		const { signIns } = sessions();
		await expect(signIns.open("nope")).rejects.toThrow("Unknown dev3 harness account");
		const session = await ready(signIns, null);
		expect(() => signIns.start(session.sessionId, "google", "api_key")).toThrow("has no api_key sign-in");
		signIns.start(session.sessionId, "anthropic", "api_key");
		expect(() => signIns.start(session.sessionId, "anthropic", "oauth")).toThrow("already running");
		await signIns.closeAll();
	});

	it("ends a session nobody closes after its time cap", async () => {
		vi.useFakeTimers();
		try {
			const pushed: HarnessSignInState[] = [];
			let worker: ReturnType<typeof fakeWorker> | null = null;
			const signIns = new HarnessSignIns({
				root,
				worker: (account) => (worker = fakeWorker(account.agentDir)),
				push: (s) => pushed.push(s),
				accountsChanged: () => {},
				maxSessionMs: 1_000,
			});
			const session = await signIns.open(null);
			await vi.advanceTimersByTimeAsync(1_500);
			expect(signIns.get(session.sessionId)).toBeNull();
			expect(worker!.terminated).toBe(true);
			expect(existsSync(harnessAccountDir(root, session.accountId))).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	it("closing a running sign-in cancels it and waits for its flow to clean up before the worker goes", async () => {
		const order: string[] = [];
		const signIns = new HarnessSignIns({
			root,
			worker: (account) => {
				const worker = fakeWorker(account.agentDir);
				const cancel = worker.cancelSignIn;
				worker.cancelSignIn = (loginId) => {
					order.push("cancel");
					// The flow's own finally (closing its callback server) runs a moment later.
					setTimeout(() => {
						order.push("flow cleaned up");
						cancel(loginId);
					}, 20);
				};
				worker.terminate = async () => {
					order.push("terminate");
				};
				return worker;
			},
			push: () => {},
			accountsChanged: () => {},
		});
		const session = await ready(signIns, null);
		signIns.start(session.sessionId, "anthropic", "oauth");
		await signIns.close(session.sessionId);
		expect(order).toEqual(["cancel", "flow cleaned up", "terminate"]);
		expect(existsSync(harnessAccountDir(root, session.accountId))).toBe(false);
	});

	it("a sign-in that ignores the cancel is cut off after the grace period", async () => {
		let terminated = false;
		const signIns = new HarnessSignIns({
			root,
			worker: (account) => {
				const worker = fakeWorker(account.agentDir);
				worker.cancelSignIn = () => {};
				worker.terminate = async () => {
					terminated = true;
				};
				return worker;
			},
			push: () => {},
			accountsChanged: () => {},
			cancelGraceMs: 30,
		});
		const session = await ready(signIns, null);
		signIns.start(session.sessionId, "anthropic", "oauth");
		await signIns.close(session.sessionId);
		expect(terminated).toBe(true);
	});

	it("a device id it cannot write leaves the session free to start again", async () => {
		const { signIns } = sessions();
		const session = await ready(signIns, null);
		mkdirSync(join(root, "device-id"));
		expect(() => signIns.start(session.sessionId, "anthropic", "api_key")).toThrow();
		expect(signIns.get(session.sessionId)?.phase).toBe("choose");
		rmSync(join(root, "device-id"), { recursive: true });
		expect(signIns.start(session.sessionId, "anthropic", "api_key").phase).toBe("running");
		await signIns.closeAll();
	});

	it("a sign-in whose account cannot be registered ends failed, not stuck running", async () => {
		const { signIns } = sessions();
		const session = await ready(signIns, null);
		signIns.start(session.sessionId, "anthropic", "api_key");
		writeFileSync(join(root, "accounts.json"), "{ broken");
		signIns.answer(session.sessionId, "p1", "sk-fake");
		await vi.waitFor(() => expect(signIns.get(session.sessionId)).toMatchObject({ phase: "failed", error: expect.stringContaining("Cannot read") }));
		rmSync(join(root, "accounts.json"));
		expect(signIns.reset(session.sessionId).phase).toBe("choose");
		await signIns.closeAll();
	});

	it("closes every session on an account before the account goes", async () => {
		const id = signedInAccount();
		const { signIns, workers } = sessions();
		const onIt = await ready(signIns, id);
		const other = await ready(signIns, null);
		await signIns.closeForAccount(id);
		expect(signIns.get(onIt.sessionId)).toBeNull();
		expect(signIns.get(other.sessionId)).not.toBeNull();
		expect(workers[0].terminated).toBe(true);
		await signIns.closeAll();
	});

	it("tells a provider's failure in dev3's words, and spots a taken callback port", () => {
		expect(signInFailure("Port 1455 is in use, probably by an unfinished login in another pi session or by the Codex CLI.")).toEqual({
			error: "Port 1455 is in use, probably by an unfinished login in another dev3 session or by the Codex CLI.",
			busyPort: 1455,
		});
		expect(signInFailure("listen EADDRINUSE: address already in use 127.0.0.1:53692").busyPort).toBe(53692);
		expect(signInFailure("Bad API key")).toEqual({ error: "Bad API key", busyPort: null });
	});

	it("keeps one device id per install", async () => {
		const { signIns } = sessions();
		const session = await ready(signIns, null);
		signIns.start(session.sessionId, "anthropic", "api_key");
		const first = readFileSync(join(root, "device-id"), "utf8");
		expect(first).toMatch(/^[0-9a-f-]{36}$/);
		await signIns.closeAll();
	});
});

describe("context limits (H10c)", () => {
	it("keeps them in dev3's own file in the account dir, cleaned, and reads none when absent or broken", () => {
		const id = signedInAccount();
		expect(readHarnessContextLimits(id, root)).toEqual({});
		const stored = writeHarnessContextLimits(id, { soft: 0.5, hard: "x" as never, models: { "anthropic/m": { hard: 0.9 }, "no-slash": { soft: 0.2 } } }, root);
		expect(stored).toEqual({ soft: 0.5, models: { "anthropic/m": { hard: 0.9 } } });
		expect(readHarnessContextLimits(id, root)).toEqual(stored);
		expect(tree(harnessAccountDir(root, id))).toEqual(["auth.json", "dev3-context-limits.json"]);
		writeFileSync(join(harnessAccountDir(root, id), "dev3-context-limits.json"), "{broken");
		expect(readHarnessContextLimits(id, root)).toEqual({});
	});

	it("reads the reserveTokens the account's own pi settings set, globally and per model", () => {
		const id = signedInAccount();
		expect(readPiCompactionReserve(id, root)).toEqual({ global: null, models: {} });
		writeFileSync(
			join(harnessAccountDir(root, id), "settings.json"),
			JSON.stringify({ compaction: { reserveTokens: 4096, modelOverrides: { "anthropic/a": { reserveTokens: 1000 }, "anthropic/b": { keepRecentTokens: 5 } } } }),
		);
		expect(readPiCompactionReserve(id, root)).toEqual({ global: 4096, models: { "anthropic/a": 1000 } });
	});

	it("gives each listing the points it really runs on, from the account's limits and its own pi settings", () => {
		const id = signedInAccount();
		const astra = { provider: "openai", id: "gpt-6.3-astra", name: "Astra", contextWindow: 600_000, chatgptAstra: true as const };
		const others = [{ provider: "openai", id: "sol", name: "Sol", contextWindow: 600_000 }, { ...astra, provider: "vercel", chatgptAstra: undefined }];
		const points = () => withContextLimits([...others, astra], id, root)[2].limits;
		expect(withContextLimits([...others, astra], id, root).map((model) => model.limits)).toEqual([{ window: 600_000, cleanupAt: 480_000, compactAt: 570_000 }, { window: 600_000, cleanupAt: 220_000, compactAt: 300_000 }, { window: 600_000, cleanupAt: 350_000, compactAt: 400_000 }]);
		writeHarnessContextLimits(id, { models: { "openai/gpt-6.3-astra": { soft: 0.3, hard: 0.5 } } }, root);
		expect(points()).toEqual({ window: 600_000, cleanupAt: 180_000, compactAt: 300_000 });
		const pi = (compaction: object) => writeFileSync(join(harnessAccountDir(root, id), "settings.json"), JSON.stringify({ compaction }));
		pi({ reserveTokens: 100_000 });
		expect(points()?.compactAt).toBe(500_000);
		pi({ reserveTokens: 100_000, enabled: false });
		expect(points()?.compactAt).toBeNull();
	});

	it("gives a 1M Claude its default points on any provider, and the account's own percents where the user set some", () => {
		const id = signedInAccount();
		const models = [["anthropic", "claude-opus-5-6", 1_000_000], ["amazon-bedrock", "us.anthropic.claude-opus-5-5", 1_000_000], ["anthropic", "claude-haiku-4-5", 200_000]].map(([provider, model, contextWindow]) => ({ provider: String(provider), id: String(model), contextWindow: Number(contextWindow) }));
		const listed = () => withContextLimits(models, id, root);
		const points = { window: 1_000_000, cleanupAt: 550_000, compactAt: 600_000 };
		expect(listed().map((model) => model.limits)).toEqual([points, points, { window: 200_000, cleanupAt: 160_000, compactAt: 183_616 }]);
		expect(listed()[1].context?.standard).toEqual({ target: 100_000, cleanup: 550_000, compact: 600_000, ceiling: 1_000_000 });
		writeHarnessContextLimits(id, { soft: 0.7, hard: 0.9 }, root);
		expect(listed().map((model) => model.limits)).toEqual([{ window: 1_000_000, cleanupAt: 700_000, compactAt: 900_000 }, { window: 1_000_000, cleanupAt: 700_000, compactAt: 900_000 }, { window: 200_000, cleanupAt: 140_000, compactAt: 180_000 }]);
		expect(listed()[0].context?.standard).toEqual({ target: 350_000, cleanup: 700_000, compact: 900_000, ceiling: 1_000_000 });
	});

	it("tells each model what the user's own token limits may reach, and the pi settings they meet", () => {
		const id = signedInAccount();
		writeFileSync(join(harnessAccountDir(root, id), "settings.json"), JSON.stringify({ compaction: { modelOverrides: { "openai/sol": { reserveTokens: 50_000 } } } }));
		const astra = { provider: "openai", id: "gpt-6.3-astra", contextWindow: 600_000, chatgptAstra: true as const, most: { tokens: 872_000, from: "listed" as const } };
		const [capped, sol, unknown] = withContextLimits([astra, { provider: "openai", id: "sol", contextWindow: 400_000 }, { provider: "x", id: "y" }], id, root);
		expect(capped.context).toEqual({ standard: { target: 160_000, cleanup: 350_000, compact: 400_000, ceiling: 600_000 }, most: 872_000, mostFrom: "listed", pi: { off: false, reserve: null } });
		expect(capped).not.toHaveProperty("most");
		expect(sol.context).toMatchObject({ most: 400_000, mostFrom: "window", pi: { off: false, reserve: 50_000 } });
		expect(unknown.context).toBeUndefined();
	});
});

describe("harnessAccountEffortDefaults", () => {
	it("reads pi's default and per-model effort from the account's settings, skipping what pi would not run", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-effort-defaults-"));
		try {
			expect(harnessAccountEffortDefaults(dir)).toEqual({ global: null, models: {} });
			writeFileSync(join(dir, "settings.json"), JSON.stringify({ defaultThinkingLevel: "high", modelThinkingLevels: { "openai/gpt-a": "low", "openai/gpt-b": "turbo" } }));
			expect(harnessAccountEffortDefaults(dir)).toEqual({ global: "high", models: { "openai/gpt-a": "low" } });
			writeFileSync(join(dir, "settings.json"), "{ not json");
			expect(harnessAccountEffortDefaults(dir)).toEqual({ global: null, models: {} });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
