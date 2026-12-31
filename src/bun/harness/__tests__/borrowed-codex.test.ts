import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { borrowCodexSignIn, canBorrowCodex, endBorrowOnOwnSignIn, harnessAccountDir, listHarnessAccounts, removeHarnessAccount } from "../accounts";
import { borrowedCredential, withBorrowed } from "../borrowed-codex";
import { imageGenSignIn } from "../image-gen-accounts";
import { chatgptToken } from "./fixtures/fake-codex-auth";

const MINUTE = 60_000;
const REFRESH = "codex-refresh-secret";
const codexHomeBefore = process.env.CODEX_HOME;
let dir = "";
let root = "";
let codex = "";
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-borrowed-"));
	root = join(dir, "accounts");
	codex = join(dir, "codex");
	mkdirSync(codex);
	process.env.CODEX_HOME = codex;
});
afterEach(() => {
	if (codexHomeBefore === undefined) delete process.env.CODEX_HOME;
	else process.env.CODEX_HOME = codexHomeBefore;
	rmSync(dir, { recursive: true, force: true });
});

const token = (minutes: number, user = "user-1") => chatgptToken("codex", "acc-1", user, Date.now() + minutes * MINUTE);
const codexHas = (access: string, more: object = {}) => writeFileSync(join(codex, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { access_token: access, refresh_token: REFRESH }, ...more }));
const everythingStored = () => readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8")).join("\n");

it("offers only a ChatGPT sign-in with an hour left that Codex keeps in its file, and never beside an account of dev3's own", () => {
	expect(canBorrowCodex(root)).toBe(false);
	codexHas(token(61));
	expect(canBorrowCodex(root)).toBe(true);
	writeFileSync(join(codex, "config.toml"), 'cli_auth_credentials_store = "keyring"\n');
	expect(canBorrowCodex(root)).toBe(false);
	rmSync(join(codex, "config.toml"));
	codexHas(token(59));
	expect(canBorrowCodex(root)).toBe(false);
	codexHas(chatgptToken("no end"));
	expect(canBorrowCodex(root)).toBe(false);
	// An API key costs money, also beside tokens left from an earlier sign-in.
	codexHas(token(600), { auth_mode: "apikey", OPENAI_API_KEY: "sk-paid" });
	expect(canBorrowCodex(root)).toBe(false);
	codexHas(token(600), { auth_mode: undefined, OPENAI_API_KEY: "sk-paid" });
	expect(canBorrowCodex(root)).toBe(false);

	codexHas(token(600));
	expect(borrowCodexSignIn(root)).not.toBeNull();
	expect(borrowCodexSignIn(root)).toBeNull();
});

it("keeps no token of Codex's, never renews it, and leaves its file byte for byte as it was, removal included", async () => {
	const access = token(600);
	codexHas(access);
	const before = readFileSync(join(codex, "auth.json"));
	const id = borrowCodexSignIn(root)!;
	const agentDir = harnessAccountDir(root, id);
	expect(listHarnessAccounts(root)).toMatchObject({ defaultId: id, accounts: [{ signIns: [{ provider: "openai-codex", type: "oauth", borrowed: { from: "codex" } }] }] });
	expect(imageGenSignIn(root, id)).toEqual({ token: access, accountId: "acc-1" });

	const own = { read: async () => undefined, list: async () => [], modify: async () => { throw new Error("written"); }, delete: async () => {} };
	const renewed = await withBorrowed(own, agentDir).modify("openai-codex", async () => { throw new Error("renewed"); });
	expect(renewed).toMatchObject({ access, refresh: "" });
	expect(everythingStored()).not.toContain(REFRESH);
	expect(everythingStored()).not.toContain(access);

	removeHarnessAccount(id, root);
	expect(readFileSync(join(codex, "auth.json")).equals(before)).toBe(true);
	expect(readdirSync(codex)).toEqual(["auth.json"]);
});

it("ends with the token or when another person signs in to Codex, and gives way to dev3's own sign-in", () => {
	codexHas(token(600));
	const id = borrowCodexSignIn(root)!;
	const agentDir = harnessAccountDir(root, id);
	const ended = () => {
		const [account] = listHarnessAccounts(root).accounts;
		return account.signIns.length === 0 && account.borrowed?.endsAt === null && borrowedCredential(agentDir)?.access === "" && imageGenSignIn(root, id) === null;
	};
	expect(ended()).toBe(false);
	codexHas(token(4));
	expect(ended()).toBe(true);
	codexHas(token(600, "user-2"));
	expect(ended()).toBe(true);
	codexHas(token(500));
	expect(ended()).toBe(false);

	writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ "openai-codex": { type: "oauth", access: "own", refresh: "own-refresh", expires: Date.now() + 600 * MINUTE } }));
	endBorrowOnOwnSignIn(id, root);
	expect(borrowedCredential(agentDir)).toBeNull();
	expect(listHarnessAccounts(root).accounts[0].signIns).toMatchObject([{ provider: "openai-codex" }]);
	expect(listHarnessAccounts(root).accounts[0].borrowed).toBeUndefined();
});
