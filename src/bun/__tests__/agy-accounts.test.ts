import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
	LoginNotReadyError,
	agyAccountDir,
	agyAccountHome,
	completeAgyLogin,
	discardStagedLogin,
	effectiveAccountId,
	getActiveAgySessionEnv,
	listAgentAccounts,
	otherAccountsEnvCleanup,
	prepareAgyLogin,
	removeAgentAccount,
	setActiveAgyAccount,
	setAgentAccountEnvText,
	stagedLoginHasIdentity,
	type AccountPaths,
} from "../agent-accounts";
import { AGY_ACCOUNT_ENV_KEYS, ENV_UNSET } from "../../shared/agent-accounts";
import { taskSessionEnv } from "../task-session-env";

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

	it("tightens a wider mode the dirs already had", async () => {
		const id = await addAccount("a@example.com");
		chmodSync(agyAccountDir(id, paths), 0o755);
		chmodSync(agyAccountHome(id, paths), 0o755);
		await getActiveAgySessionEnv(id, paths);
		expect(statSync(agyAccountDir(id, paths)).mode & 0o777).toBe(0o700);
		expect(statSync(agyAccountHome(id, paths)).mode & 0o777).toBe(0o700);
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

	it("links every real-home entry except .gemini, and .gemini holds links except antigravity-cli", async () => {
		const { accountId } = await prepareAgyLogin(paths);
		const home = agyAccountHome(accountId, paths);
		expect(readlinkSync(join(home, ".gitconfig"))).toBe(join(paths.userHome!, ".gitconfig"));
		expect(readlinkSync(join(home, ".dev3.0"))).toBe(join(paths.userHome!, ".dev3.0"));
		const state = join(home, ".gemini");
		expect(lstatSync(state).isDirectory() && !lstatSync(state).isSymbolicLink()).toBe(true);
		expect(readlinkSync(join(state, "GEMINI.md"))).toBe(join(paths.userHome!, ".gemini", "GEMINI.md"));
		const cli = join(state, "antigravity-cli");
		expect(lstatSync(cli).isDirectory() && !lstatSync(cli).isSymbolicLink()).toBe(true);
		expect(existsSync(join(cli, "settings.json"))).toBe(false);
	});

	it("picks up a new real-home entry on the next launch and leaves the account's own antigravity-cli alone", async () => {
		const id = await addAccount("a@example.com");
		const tokenFile = join(agyAccountHome(id, paths), ".gemini", "antigravity-cli", "antigravity-oauth-token");
		const before = readFileSync(tokenFile, "utf-8");
		writeFileSync(join(paths.userHome!, ".zshrc"), "export A=1");
		writeFileSync(join(paths.userHome!, ".gemini", "extra.json"), "{}");
		await getActiveAgySessionEnv(id, paths);
		expect(readlinkSync(join(agyAccountHome(id, paths), ".zshrc"))).toBe(join(paths.userHome!, ".zshrc"));
		expect(readlinkSync(join(agyAccountHome(id, paths), ".gemini", "extra.json"))).toBe(join(paths.userHome!, ".gemini", "extra.json"));
		expect(readFileSync(tokenFile, "utf-8")).toBe(before);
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

	it("unsets the markers and leaves HOME alone on the system login once an account exists", async () => {
		const a = await addAccount("a@example.com");
		await getActiveAgySessionEnv(a, paths);
		const env = await getActiveAgySessionEnv(null, paths);
		expect(Object.keys(env).sort()).toEqual([...AGY_ACCOUNT_ENV_KEYS].sort());
		expect(Object.values(env).every((value) => value === ENV_UNSET)).toBe(true);
		expect("HOME" in env).toBe(false);
	});

	it("changes nothing while no managed account exists", async () => {
		expect(await getActiveAgySessionEnv(undefined, paths)).toEqual({});
		expect(await getActiveAgySessionEnv(null, paths)).toEqual({});
		expect(existsSync(join(paths.accountsDir, "agy"))).toBe(false);
	});

	it("follows the default account, and null overrides it with the system login", async () => {
		const a = await addAccount("a@example.com");
		expect((await getActiveAgySessionEnv(undefined, paths)).DEV3_AGY_ACCOUNT_ID).toBe(a);
		await setActiveAgyAccount(null, paths);
		expect((await getActiveAgySessionEnv(undefined, paths)).DEV3_AGY_ACCOUNT_ID).toBe(ENV_UNSET);
		expect((await getActiveAgySessionEnv(a, paths)).DEV3_AGY_ACCOUNT_ID).toBe(a);
		expect(effectiveAccountId("agy", undefined, paths)).toBeNull();
		expect(effectiveAccountId("agy", a, paths)).toBe(a);
		expect(effectiveAccountId("agy", "gone", paths)).toBeNull();
	});

	it("adds the account's own env vars, and refuses the ones dev3 owns", async () => {
		const a = await addAccount("a@example.com");
		setAgentAccountEnvText("agy", a, "WRAPPER_PROFILE=work", paths);
		expect((await getActiveAgySessionEnv(a, paths)).WRAPPER_PROFILE).toBe("work");
		expect(() => setAgentAccountEnvText("agy", a, "HOME=/x", paths)).toThrow(/reserved/);
		expect(() => setAgentAccountEnvText("agy", a, "agy_cli_force_file_token_storage=0", paths)).toThrow(/set by dev3/);
		expect(() => setAgentAccountEnvText("agy", a, "DEV3_AGY_ACCOUNT_ID=x", paths)).toThrow(/reserved/);
		expect((await listAgentAccounts(paths)).agy.accounts[0].envKeys).toEqual(["WRAPPER_PROFILE"]);
	});

	it("clears an account's env key on a launch of another account", async () => {
		const a = await addAccount("a@example.com");
		await addAccount("b@example.com");
		setAgentAccountEnvText("agy", a, "WRAPPER_PROFILE=work", paths);
		expect(otherAccountsEnvCleanup(paths).WRAPPER_PROFILE).toBe(process.env.WRAPPER_PROFILE ?? ENV_UNSET);
	});
});

describe("the tmux session env of an agy launch", () => {
	it("drops the account's HOME and markers, so no later pane of the task inherits them", async () => {
		const a = await addAccount("a@example.com");
		const env = { ...(await getActiveAgySessionEnv(a, paths)), DEV3_TASK_ID: "t", PATH: "/bin" };
		const session = taskSessionEnv(env as Record<string, string>);
		expect(session).toEqual({ DEV3_TASK_ID: "t", PATH: "/bin", DEV3_AGY_ACCOUNT_LOGIN: ENV_UNSET });
	});

	it("keeps a HOME that is the user's own", () => {
		expect(taskSessionEnv({ HOME: "/my/home", A: "1" })).toEqual({ HOME: "/my/home", A: "1" });
		expect(taskSessionEnv({ HOME: "/my/home", DEV3_AGY_ACCOUNT_DIR: "/acct/agy/x" })).toEqual({ HOME: "/my/home", DEV3_AGY_ACCOUNT_DIR: "/acct/agy/x" });
	});

	it("leaves the unset markers of a system-login launch in place", () => {
		const env = Object.fromEntries(AGY_ACCOUNT_ENV_KEYS.map((key) => [key, ENV_UNSET]));
		expect(taskSessionEnv(env)).toEqual(env);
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

	it("shows an account whose token file is missing, or has no email, as not signed in", async () => {
		const id = await addAccount("a@example.com");
		signIn(id, null);
		expect((await listAgentAccounts(paths)).agy.accounts[0].identity).toBeNull();
		rmSync(join(agyAccountHome(id, paths), ".gemini", "antigravity-cli", "antigravity-oauth-token"));
		expect((await listAgentAccounts(paths)).agy.accounts[0].identity).toBeNull();
	});

	it("runs the sign-in with the account env plus the login flag, in the account's home", async () => {
		const prepared = await prepareAgyLogin(paths);
		expect(prepared.launch.command).toBe("agy");
		expect(prepared.launch.env).toEqual({
			HOME: agyAccountHome(prepared.accountId, paths),
			AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
			DEV3_AGY_ACCOUNT_DIR: agyAccountDir(prepared.accountId, paths),
			DEV3_AGY_ACCOUNT_ID: prepared.accountId,
			DEV3_AGY_ACCOUNT_LOGIN: "1",
		});
		expect(prepared.launch.cwd).toBe(agyAccountHome(prepared.accountId, paths));
	});

	it("is not an account until the token file names an email", async () => {
		const { accountId } = await prepareAgyLogin(paths);
		expect(stagedLoginHasIdentity("agy", accountId, paths)).toBe(false);
		await expect(completeAgyLogin(accountId, paths)).rejects.toBeInstanceOf(LoginNotReadyError);
		signIn(accountId, "a@example.com");
		expect(stagedLoginHasIdentity("agy", accountId, paths)).toBe(true);
		expect((await completeAgyLogin(accountId, paths)).identity?.email).toBe("a@example.com");
		expect(statSync(join(agyAccountHome(accountId, paths), ".gemini", "antigravity-cli", "antigravity-oauth-token")).mode & 0o777).toBe(0o600);
	});

	it("refuses a second account with the same email, in any letter case", async () => {
		await addAccount("a@example.com");
		const second = await prepareAgyLogin(paths);
		signIn(second.accountId, "A@Example.com");
		await expect(completeAgyLogin(second.accountId, paths)).rejects.toThrow(/already added/);
		expect((await listAgentAccounts(paths)).agy.accounts).toHaveLength(1);
	});

	it("signs an existing account in again through a fresh staging dir, and the new token replaces the old one", async () => {
		const id = await addAccount("a@example.com");
		const again = await prepareAgyLogin(paths, { accountId: id });
		expect(again.accountId).not.toBe(id);
		expect(stagedLoginHasIdentity("agy", again.accountId, paths)).toBe(false);
		signIn(again.accountId, "a@example.com", { token: "NEW" });
		expect(stagedLoginHasIdentity("agy", again.accountId, paths)).toBe(true);
		const account = await completeAgyLogin(again.accountId, paths);
		expect(account.id).toBe(id);
		expect(readFileSync(agyTokenPath(id), "utf-8")).toContain("NEW");
		expect(statSync(agyTokenPath(id)).mode & 0o777).toBe(0o600);
		expect(existsSync(agyAccountDir(again.accountId, paths))).toBe(false);
		expect((await listAgentAccounts(paths)).agy.accounts).toHaveLength(1);
		await expect(prepareAgyLogin(paths, { accountId: "unknown" })).rejects.toThrow(/Unknown agy account/);
	});

	it("leaves the account's token untouched when a re-login signs in as another registered account", async () => {
		const a = await addAccount("a@example.com");
		await addAccount("b@example.com");
		const before = readFileSync(agyTokenPath(a), "utf-8");
		const again = await prepareAgyLogin(paths, { accountId: a });
		signIn(again.accountId, "b@example.com", { token: "B-TOKEN" });
		await expect(completeAgyLogin(again.accountId, paths)).rejects.toThrow(/already added/);
		expect(readFileSync(agyTokenPath(a), "utf-8")).toBe(before);
		expect(discardStagedLogin("agy", again.accountId, paths)).toBe(true);
		expect(existsSync(agyAccountDir(again.accountId, paths))).toBe(false);
		expect(readFileSync(agyTokenPath(a), "utf-8")).toBe(before);
	});

	it("refuses a re-login as a different Google account and leaves the token untouched", async () => {
		const a = await addAccount("a@example.com");
		const before = readFileSync(agyTokenPath(a), "utf-8");
		const again = await prepareAgyLogin(paths, { accountId: a });
		signIn(again.accountId, "other@example.com", { token: "OTHER" });
		await expect(completeAgyLogin(again.accountId, paths)).rejects.toThrow("This sign-in is for other@example.com, but the account is a@example.com");
		expect(readFileSync(agyTokenPath(a), "utf-8")).toBe(before);
	});

	it("accepts a re-login for an account whose own token is missing", async () => {
		const a = await addAccount("a@example.com");
		unlinkSync(agyTokenPath(a));
		const again = await prepareAgyLogin(paths, { accountId: a });
		signIn(again.accountId, "other@example.com", { token: "NEW" });
		expect((await completeAgyLogin(again.accountId, paths)).identity?.email).toBe("other@example.com");
		expect(readFileSync(agyTokenPath(a), "utf-8")).toContain("NEW");
	});

	it("gives a re-login terminal the account's saved env, but keeps it out of the copyable command", async () => {
		const id = await addAccount("a@example.com");
		setAgentAccountEnvText("agy", id, "MY_VAR=secret-value", paths);
		const again = await prepareAgyLogin(paths, { accountId: id });
		expect(again.launch.env.MY_VAR).toBe("secret-value");
		expect(again.loginCommand).not.toContain("secret-value");
		expect((await prepareAgyLogin(paths)).launch.env.MY_VAR).toBeUndefined();
	});

	it("quotes the paths of the copyable sign-in command", async () => {
		const prepared = await prepareAgyLogin(paths);
		expect(prepared.loginCommand).toContain(`HOME='${agyAccountHome(prepared.accountId, paths)}'`);
		expect(prepared.loginCommand.endsWith(" agy")).toBe(true);
	});

	it("is switched off on Windows: no sign-in, and no account env on a launch", async () => {
		const id = await addAccount("a@example.com");
		const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
		try {
			await expect(prepareAgyLogin(paths)).rejects.toThrow(/not supported on Windows/);
			expect(await getActiveAgySessionEnv(id, paths)).toEqual({});
			expect((await listAgentAccounts(paths)).agy.supported).toBe(false);
		} finally {
			platform.mockRestore();
		}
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

	it("does not walk into a .gemini the account home holds as a link", async () => {
		const id = await addAccount("a@example.com");
		const home = agyAccountHome(id, paths);
		const elsewhere = join(root, "elsewhere-gemini");
		mkdirSync(elsewhere);
		writeFileSync(join(elsewhere, "keep.json"), "keep");
		rmSync(join(home, ".gemini"), { recursive: true, force: true });
		symlinkSync(elsewhere, join(home, ".gemini"));
		await removeAgentAccount("agy", id, paths);
		expect(readFileSync(join(elsewhere, "keep.json"), "utf-8")).toBe("keep");
		expect(existsSync(join(paths.userHome!, ".gemini", "keep.json"))).toBe(false);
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
