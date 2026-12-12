import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../rpc-handlers/shared", () => ({ getPushMessage: () => null }));

import { setOwnHarnessEnabled } from "../harness-visibility";
import { createHarnessAccountDir, registerHarnessAccount } from "../harness/accounts";
import { _setHarnessAccountsDeps, harnessAccountsHandlers } from "../rpc-handlers/harness-accounts";

let root = "";

beforeEach(() => {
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
		await expect(harnessAccountsHandlers.listHarnessAccounts()).rejects.toThrow("own harness is off");
		await expect(harnessAccountsHandlers.openHarnessSignIn({ accountId: null })).rejects.toThrow("own harness is off");
		await expect(harnessAccountsHandlers.removeHarnessAccount({ accountId: "x" })).rejects.toThrow("own harness is off");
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
