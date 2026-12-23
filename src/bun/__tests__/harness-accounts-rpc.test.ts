import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
const pushed = vi.hoisted(() => [] as string[]);
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => (name: string) => pushed.push(name) }));
const runner = vi.hoisted(() => ({ signOut: null as null | (() => Promise<void>), terminated: 0, retired: [] as string[], onRetire: null as null | (() => void) }));
vi.mock("../harness/runner", async (importOriginal) => ({
	...(await importOriginal<typeof import("../harness/runner")>()),
	harnessSignInWorker: () => ({
		signOut: () => (runner.signOut ? runner.signOut() : Promise.reject(new Error("no sign-out worker in this test"))),
		terminate: async () => void (runner.terminated += 1),
	}),
	retireHarnessAccountWorker: (accountId: string) => {
		runner.onRetire?.();
		runner.retired.push(accountId);
	},
}));

const monitor = vi.hoisted(() => ({ pushed: 0 }));
vi.mock("../rate-limit-monitor", () => ({ pushDev3AgentLimits: () => void monitor.pushed++ }));

import { setOwnHarnessEnabled } from "../harness-visibility";
import { readAllAccountLimits } from "../harness/account-limits";
import { createHarnessAccountDir, harnessAccountDir, registerHarnessAccount } from "../harness/accounts";
import { USAGE_LIMITS_EVENT } from "../harness/protocol";
import { usageSink } from "../harness/usage-readings";
import { _setHarnessAccountsDeps, harnessAccountsHandlers, lookUpMissingHarnessEmails } from "../rpc-handlers/harness-accounts";

let root = "";

beforeEach(() => {
	pushed.length = 0;
	monitor.pushed = 0;
	Object.assign(runner, { signOut: null, terminated: 0, retired: [], onRetire: null });
	root = join(mkdtempSync(join(tmpdir(), "harness-accounts-rpc-")), "harness-accounts");
	_setHarnessAccountsDeps({
		root,
		worker: () => {
			throw new Error("no worker in this test");
		},
	});
});

afterEach(() => {
	setOwnHarnessEnabled(false);
	rmSync(join(root, ".."), { recursive: true, force: true });
});

describe("dev3 harness accounts RPC", () => {
	it("refuses everything while the own harness is off, and writes nothing", async () => {
		setOwnHarnessEnabled(false);
		await expect(harnessAccountsHandlers.listHarnessAccounts()).rejects.toThrow("dev3 Agent is off");
		await expect(harnessAccountsHandlers.openHarnessSignIn({ accountId: null })).rejects.toThrow("dev3 Agent is off");
		await expect(harnessAccountsHandlers.removeHarnessAccount({ accountId: "x" })).rejects.toThrow("dev3 Agent is off");
		expect(existsSync(root)).toBe(false);
	});

	it("lists, renames and removes accounts from its own root while on", async () => {
		setOwnHarnessEnabled(true);
		const id = createHarnessAccountDir(root);
		registerHarnessAccount(id, "Claude", root);
		expect(await harnessAccountsHandlers.listHarnessAccounts()).toMatchObject({ defaultId: id, accounts: [{ id, label: "Claude", signIns: [] }] });
		expect((await harnessAccountsHandlers.renameHarnessAccount({ accountId: id, label: "Work" })).accounts[0].label).toBe("Work");
		expect((await harnessAccountsHandlers.removeHarnessAccount({ accountId: id })).accounts).toEqual([]);
		await expect(harnessAccountsHandlers.signOutHarnessProvider({ accountId: id, providerId: "anthropic" })).rejects.toThrow("Unknown dev3 harness account");
	});

	it("listing looks up a Claude sign-in's missing email once, and pushes a refresh when it lands", async () => {
		setOwnHarnessEnabled(true);
		const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ account: { email: "me@example.com" } })));
		_setHarnessAccountsDeps({ root, worker: () => { throw new Error("no worker in this test"); } }, fetchImpl as unknown as typeof fetch);
		const id = createHarnessAccountDir(root);
		writeFileSync(join(harnessAccountDir(root, id), "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "sk-ant-oat-fake" } }));
		registerHarnessAccount(id, "Claude", root);
		expect((await harnessAccountsHandlers.listHarnessAccounts()).accounts[0].signIns).toEqual([{ provider: "anthropic", type: "oauth" }]);
		await lookUpMissingHarnessEmails();
		expect(pushed).toEqual(["harnessAccountsChanged"]);
		expect((await harnessAccountsHandlers.listHarnessAccounts()).accounts[0].signIns).toEqual([{ provider: "anthropic", type: "oauth", email: "me@example.com" }]);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it("refreshes the list and retires the turn worker even when the sign-out rejects (review 2599 DW1)", async () => {
		setOwnHarnessEnabled(true);
		const id = createHarnessAccountDir(root);
		registerHarnessAccount(id, "Claude", root);
		runner.signOut = () => Promise.reject(new Error("Signed out of fake, but the account is still refused."));
		await expect(harnessAccountsHandlers.signOutHarnessProvider({ accountId: id, providerId: "fake" })).rejects.toThrow("still refused");
		expect(pushed).toEqual(["harnessAccountsChanged"]);
		expect(runner).toMatchObject({ terminated: 1, retired: [id] });
		runner.signOut = async () => {};
		await harnessAccountsHandlers.signOutHarnessProvider({ accountId: id, providerId: "fake" });
		expect(pushed).toEqual(["harnessAccountsChanged", "harnessAccountsChanged"]);
	});

	describe("an account's stored limits", () => {
		const reply = { type: USAGE_LIMITS_EVENT, provider: "anthropic", windows: [{ id: "five_hour", usedPercent: 42, resetsAt: null, windowMinutes: 300 }] };
		const sink = (id: string) => usageSink(id, { root, tracking: () => true, changed: () => {} });
		const signedIn = () => {
			setOwnHarnessEnabled(true);
			const id = createHarnessAccountDir(root);
			registerHarnessAccount(id, "Claude", root);
			writeFileSync(join(harnessAccountDir(root, id), "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "t" } }));
			sink(id)(reply);
			expect(readAllAccountLimits(root)).toHaveLength(1);
			return id;
		};

		it("go with a sign-out, even one that rejects, and off the screen; a turn from before it reports no more", async () => {
			const id = signedIn();
			// A turn that starts just before the worker is retired still runs on the old credential.
			let late = sink(id);
			runner.onRetire = () => {
				late = sink(id);
			};
			runner.signOut = () => Promise.reject(new Error("Signed out of anthropic, but the account is still refused."));
			await expect(harnessAccountsHandlers.signOutHarnessProvider({ accountId: id, providerId: "anthropic" })).rejects.toThrow("still refused");
			expect(readAllAccountLimits(root)).toEqual([]);
			expect(monitor.pushed).toBe(1);
			late(reply);
			expect(readAllAccountLimits(root)).toEqual([]);
		});

		it("go with a sign-in that landed, and off the screen", async () => {
			const id = signedIn();
			_setHarnessAccountsDeps({
				root,
				worker: () => ({
					signInProviders: async () => [{ id: "anthropic", name: "anthropic", oauth: { name: "anthropic", label: null, subscription: true } }],
					signIn: async () => ({ ok: true }),
					answerSignIn: () => {},
					cancelSignIn: () => {},
					terminate: async () => {},
				}),
			});
			const { sessionId } = await harnessAccountsHandlers.openHarnessSignIn({ accountId: id });
			await vi.waitFor(async () => expect((await harnessAccountsHandlers.getHarnessSignIn({ sessionId }))?.phase).toBe("choose"));
			await harnessAccountsHandlers.startHarnessSignIn({ sessionId, providerId: "anthropic", method: "oauth" });
			await vi.waitFor(async () => expect((await harnessAccountsHandlers.getHarnessSignIn({ sessionId }))?.phase).toBe("succeeded"));
			expect(readAllAccountLimits(root)).toEqual([]);
			expect(monitor.pushed).toBe(1);
		});
	});

	it("removing an account first closes a sign-in open on it", async () => {
		setOwnHarnessEnabled(true);
		const id = createHarnessAccountDir(root);
		registerHarnessAccount(id, "Claude", root);
		let terminated = false;
		_setHarnessAccountsDeps({
			root,
			worker: () => ({
				signInProviders: async () => [],
				signIn: () => new Promise(() => {}),
				answerSignIn: () => {},
				cancelSignIn: () => {},
				terminate: async () => {
					terminated = true;
				},
			}),
		});
		const session = await harnessAccountsHandlers.openHarnessSignIn({ accountId: id });
		await harnessAccountsHandlers.removeHarnessAccount({ accountId: id });
		expect(terminated).toBe(true);
		expect(await harnessAccountsHandlers.getHarnessSignIn({ sessionId: session.sessionId })).toBeNull();
	});

	it("a failed worker spawn leaves no new account dir behind", async () => {
		setOwnHarnessEnabled(true);
		await expect(harnessAccountsHandlers.openHarnessSignIn({ accountId: null })).rejects.toThrow("no worker");
		expect(existsSync(root) ? (await harnessAccountsHandlers.listHarnessAccounts()).accounts : []).toEqual([]);
	});
});
