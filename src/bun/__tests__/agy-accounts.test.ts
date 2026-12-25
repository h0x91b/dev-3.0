import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { agyAccountDir, agyAccountHome, completeAgyLogin, getActiveAgySessionEnv, listAgentAccounts, prepareAgyLogin, removeAgentAccount, type AccountPaths } from "../agent-accounts";
import { ENV_UNSET } from "../../shared/agent-accounts";

let root: string;
let paths: AccountPaths;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-agy-accounts-"));
	const realHome = join(root, "real-home");
	mkdirSync(join(realHome, ".gemini", "antigravity-cli"), { recursive: true });
	writeFileSync(join(realHome, ".gemini", "antigravity-cli", "settings.json"), "{}");
	writeFileSync(join(realHome, ".gemini", "GEMINI.md"), "rules");
	writeFileSync(join(realHome, ".gitconfig"), "[user]");
	mkdirSync(join(realHome, ".dev3.0"), { recursive: true });
	paths = {
		accountsDir: join(root, "agent-accounts"),
		claudeHome: join(realHome, ".claude"),
		claudeJson: join(realHome, ".claude.json"),
		codexHome: join(realHome, ".codex"),
		userHome: realHome,
	};
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

/** Writes the login file agy stores under an account's HOME. */
function signIn(id: string, email: string | null, extra: Record<string, unknown> = {}): void {
	const dir = join(agyAccountHome(id, paths), ".gemini", "antigravity-cli");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "antigravity-oauth-token"), JSON.stringify({ token: "SECRET-TOKEN", auth_method: "oauth", ...(email ? { id_token_email: email } : {}), ...extra }));
}

function agyTokenPath(id: string): string {
	return join(agyAccountHome(id, paths), ".gemini", "antigravity-cli", "antigravity-oauth-token");
}

async function addAccount(email: string): Promise<string> {
	const prepared = await prepareAgyLogin(paths);
	signIn(prepared.accountId, email);
	await completeAgyLogin(prepared.accountId, paths);
	return prepared.accountId;
}

describe("agy account home", () => {
	it("is a real owner-only dir at exactly <account dir>/home, and the account dir is named by the id", async () => {
		const { accountId } = await prepareAgyLogin(paths);
		const dir = agyAccountDir(accountId, paths);
		const home = agyAccountHome(accountId, paths);
		expect(basename(dir)).toBe(accountId);
		expect(home).toBe(join(dir, "home"));
		for (const path of [dir, home]) {
			expect(lstatSync(path).isDirectory(), path).toBe(true);
			expect(lstatSync(path).isSymbolicLink(), path).toBe(false);
			expect(statSync(path).mode & 0o777, path).toBe(0o700);
		}
	});

	it("refuses a home that is a symlink", async () => {
		const id = await addAccount("a@example.com");
		const home = agyAccountHome(id, paths);
		rmSync(home, { recursive: true, force: true });
		mkdirSync(join(root, "elsewhere"));
		symlinkSync(join(root, "elsewhere"), home);
		await expect(getActiveAgySessionEnv(id, paths)).rejects.toThrow(/not a directory/);
		expect(lstatSync(home).isSymbolicLink()).toBe(true);
	});

	it("never replaces or removes an entry that already exists, whatever its type", async () => {
		const id = await addAccount("a@example.com");
		const home = agyAccountHome(id, paths);
		rmSync(join(home, ".gitconfig"));
		writeFileSync(join(home, ".gitconfig"), "[account own]");
		symlinkSync(join(root, "missing-target"), join(home, ".dangling"));
		writeFileSync(join(paths.userHome!, ".dangling"), "real home has it too");
		unlinkSync(join(home, ".dev3.0"));
		mkdirSync(join(home, ".dev3.0"));
		writeFileSync(join(home, ".dev3.0", "mine"), "x");
		await getActiveAgySessionEnv(id, paths);
		expect(readFileSync(join(home, ".gitconfig"), "utf-8")).toBe("[account own]");
		expect(lstatSync(join(home, ".gitconfig")).isSymbolicLink()).toBe(false);
		expect(readlinkSync(join(home, ".dangling"))).toBe(join(root, "missing-target"));
		expect(readFileSync(join(home, ".dev3.0", "mine"), "utf-8")).toBe("x");
	});
});

describe("agy launch env", () => {
	it("gives a managed account its own HOME, the file token store and the markers, and never the login flag", async () => {
		const a = await addAccount("a@example.com");
		const b = await addAccount("b@example.com");
		const env = await getActiveAgySessionEnv(b, paths);
		expect(env).toEqual({
			HOME: join(paths.accountsDir, "agy", b, "home"),
			AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
			DEV3_AGY_ACCOUNT_DIR: join(paths.accountsDir, "agy", b),
			DEV3_AGY_ACCOUNT_ID: b,
			DEV3_AGY_ACCOUNT_LOGIN: ENV_UNSET,
		});
		expect(env.HOME).not.toContain(a);
	});
});

describe("agy identity and sign-in", () => {
	it("reads only the email, and never returns the token", async () => {
		const id = await addAccount("a@example.com");
		const state = await listAgentAccounts(paths);
		expect(state.agy.accounts).toHaveLength(1);
		expect(state.agy.accounts[0].identity?.email).toBe("a@example.com");
		expect(state.agy.accounts[0].label).toBe("a@example.com");
		expect(JSON.stringify(state)).not.toContain("SECRET-TOKEN");
		expect(state.agy.activeId).toBe(id);
	});

	it("refuses a re-login as a different Google account and leaves the token untouched", async () => {
		const a = await addAccount("a@example.com");
		const before = readFileSync(agyTokenPath(a), "utf-8");
		const again = await prepareAgyLogin(paths, { accountId: a });
		signIn(again.accountId, "other@example.com", { token: "OTHER" });
		await expect(completeAgyLogin(again.accountId, paths)).rejects.toThrow("This sign-in is for other@example.com, but the account is a@example.com");
		expect(readFileSync(agyTokenPath(a), "utf-8")).toBe(before);
	});

	it("removes the account dir without touching the real home it links to", async () => {
		const id = await addAccount("a@example.com");
		await removeAgentAccount("agy", id, paths);
		expect(existsSync(agyAccountDir(id, paths))).toBe(false);
		expect(readFileSync(join(paths.userHome!, ".gitconfig"), "utf-8")).toBe("[user]");
		expect(existsSync(join(paths.userHome!, ".gemini", "antigravity-cli", "settings.json"))).toBe(true);
		expect((await listAgentAccounts(paths)).agy.accounts).toHaveLength(0);
	});

	it("moves files a tool created in the account home into the real home on removal", async () => {
		const id = await addAccount("a@example.com");
		const home = agyAccountHome(id, paths);
		writeFileSync(join(home, ".newrc"), "rc");
		mkdirSync(join(home, ".cache-new"));
		writeFileSync(join(home, ".cache-new", "x"), "x");
		writeFileSync(join(home, ".gemini", "settings.json"), "{\"a\":1}");
		await removeAgentAccount("agy", id, paths);
		expect(existsSync(agyAccountDir(id, paths))).toBe(false);
		expect(readFileSync(join(paths.userHome!, ".newrc"), "utf-8")).toBe("rc");
		expect(readFileSync(join(paths.userHome!, ".cache-new", "x"), "utf-8")).toBe("x");
		expect(readFileSync(join(paths.userHome!, ".gemini", "settings.json"), "utf-8")).toBe("{\"a\":1}");
	});

	it("refuses to remove when a created file clashes with the real home, and changes nothing", async () => {
		const id = await addAccount("a@example.com");
		const home = agyAccountHome(id, paths);
		writeFileSync(join(home, ".newrc"), "mine");
		writeFileSync(join(home, ".gemini", "settings.json"), "account");
		writeFileSync(join(paths.userHome!, ".gemini", "settings.json"), "real");
		await expect(removeAgentAccount("agy", id, paths)).rejects.toThrow(/~\/\.gemini\/settings\.json/);
		expect(existsSync(agyAccountDir(id, paths))).toBe(true);
		expect(readFileSync(join(home, ".newrc"), "utf-8")).toBe("mine");
		expect(existsSync(join(paths.userHome!, ".newrc"))).toBe(false);
		expect(readFileSync(join(paths.userHome!, ".gemini", "settings.json"), "utf-8")).toBe("real");
		expect((await listAgentAccounts(paths)).agy.accounts).toHaveLength(1);
	});
});
