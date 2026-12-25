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
import { parseHarnessSignIns } from "../../../shared/harness-accounts";
import { listAgentAccounts, type AccountPaths } from "../../agent-accounts";
import type { HarnessSignInHandlers, HarnessSignInResult } from "../account-worker";
import { createHarnessAccountDir, discardHarnessAccountDir, harnessAccount, harnessAccountDir, harnessComposerAccounts, listHarnessAccounts, registerHarnessAccount, removeHarnessAccount, renameHarnessAccount, setDefaultHarnessAccount } from "../accounts";
import { HarnessSignIns, type SignInWorker } from "../sign-in";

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
});

