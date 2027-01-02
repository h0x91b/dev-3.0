import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
const pushed = vi.hoisted(() => [] as string[]);
vi.mock("../rpc-handlers/shared", () => ({
	getPushMessage: () => (name: string) => pushed.push(name),
	setFocusMode: () => {},
	log: { info: () => {}, warn: () => {}, error: () => {} },
}));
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
import { createHarnessAccountDir, registerHarnessAccount } from "../harness/accounts";
import { loadSettings } from "../settings";
import { settingsConfigHandlers } from "../rpc-handlers/settings-config";
import { _setHarnessAccountsDeps, harnessAccountsHandlers } from "../rpc-handlers/harness-accounts";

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
		await expect(harnessAccountsHandlers.listHarnessAccounts()).rejects.toThrow("is off");
		await expect(harnessAccountsHandlers.openHarnessSignIn({ accountId: null })).rejects.toThrow("is off");
		await expect(harnessAccountsHandlers.removeHarnessAccount({ accountId: "x" })).rejects.toThrow("is off");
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

	it("keeps each provider's own choice, a key only when the key was named, and no older snapshot brings another back", async () => {
		setOwnHarnessEnabled(true);
		const write = vi.spyOn(Bun, "write").mockImplementation(async (target, data) => {
			writeFileSync(String(target), String(data));
			return 0;
		});
		const add = (auth: object) => {
			const id = createHarnessAccountDir(root);
			writeFileSync(join(root, id, "auth.json"), JSON.stringify(auth));
			registerHarnessAccount(id, "Claude", root);
			return id;
		};
		const key = { type: "api_key", key: "k" };
		const paid = add({ anthropic: key });
		const both = add({ anthropic: { type: "oauth", access: "a" }, openai: key });
		const { setHarnessProviderAccount, listHarnessAccounts } = harnessAccountsHandlers;
		// An earlier default that is a key is no choice of the key.
		expect((await listHarnessAccounts()).providers).toEqual({ anthropic: { accountId: "auto" } });
		const before = await loadSettings();
		await setHarnessProviderAccount({ provider: "openai", accountId: both, key: true });
		const { providers, defaultId } = await setHarnessProviderAccount({ provider: "anthropic", accountId: both });
		expect([providers, defaultId]).toEqual([{ anthropic: { accountId: both }, openai: { accountId: both, key: true } }, paid]);
		await settingsConfigHandlers.saveGlobalSettings(before);
		expect((await listHarnessAccounts()).providers).toEqual(providers);

		await expect(setHarnessProviderAccount({ provider: "anthropic", accountId: paid })).rejects.toThrow("subscription");
		await expect(setHarnessProviderAccount({ provider: "anthropic", accountId: "auto", key: true })).rejects.toThrow("never");
		await expect(setHarnessProviderAccount({ provider: "anthropic", accountId: "gone" })).rejects.toThrow();
		write.mockRestore();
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

	it("removes only the Bedrock sign-in from an account with others while dev3 Agent is off, and never an account without one", async () => {
		setOwnHarnessEnabled(false);
		const other = { type: "api_key", key: "kept" };
		const add = (auth: object) => {
			const id = createHarnessAccountDir(root);
			writeFileSync(join(root, id, "auth.json"), JSON.stringify(auth));
			registerHarnessAccount(id, "Mixed", root);
			return id;
		};
		const mixed = add({ anthropic: other, "amazon-bedrock": { type: "api_key", env: { AWS_PROFILE: "work" } } });
		const keyOnly = add({ anthropic: other });
		await harnessAccountsHandlers.removeBedrockAccount({ accountId: mixed });
		await harnessAccountsHandlers.removeBedrockAccount({ accountId: keyOnly });
		for (const id of [mixed, keyOnly]) expect(JSON.parse(readFileSync(join(root, id, "auth.json"), "utf8"))).toEqual({ anthropic: other });
	});
});
