import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAccountDir, getActiveClaudeConfigDir, getActiveClaudeSessionEnv, importCurrentClaudeAccount, listAgentAccounts, prepareClaudeLogin, registerStagedClaudeAccount, removeAgentAccount, setActiveClaudeAccount, STAGED_LOGIN_MARKER, sweepAbandonedStagedLogins, discardStagedLogin, type AccountPaths } from "../agent-accounts";
import { ENV_UNSET } from "../../shared/agent-accounts";

let root: string;
let paths: AccountPaths;

function makeDir(name: string): string {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	return dir;
}

/** A managed account created the way the app does, from a fake system login. */
async function managedAccount() {
	mkdirSync(paths.claudeHome, { recursive: true });
	writeFileSync(paths.claudeJson, JSON.stringify({ oauthAccount: { emailAddress: "main@example.com", accountUuid: "u1" } }));
	writeFileSync(join(paths.claudeHome, ".credentials.json"), "{}");
	return importCurrentClaudeAccount(paths);
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-agent-accounts-sel-"));
	paths = {
		accountsDir: join(root, "agent-accounts"),
		claudeHome: join(root, ".claude"),
		claudeJson: join(root, ".claude.json"),
		codexHome: join(root, ".codex"),
	};
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("Claude account selection never falls back silently", () => {
	it("throws for an explicit unknown account, also with an empty registry", async () => {
		await expect(getActiveClaudeSessionEnv("nope", paths)).rejects.toThrow("Unknown Claude account: nope");
		await expect(getActiveClaudeConfigDir("nope", paths)).rejects.toThrow("Unknown Claude account: nope");
		await managedAccount();
		await expect(getActiveClaudeSessionEnv("nope", paths)).rejects.toThrow("Unknown Claude account: nope");
	});

	it("null forces the system login with no CLAUDE_CONFIG_DIR; no default stays system", async () => {
		const account = await managedAccount();
		await setActiveClaudeAccount(account.id, paths);
		const env = await getActiveClaudeSessionEnv(null, paths);
		expect(env.CLAUDE_CONFIG_DIR).toBe(ENV_UNSET);
		await setActiveClaudeAccount(null, paths);
		expect((await getActiveClaudeSessionEnv(undefined, paths)).CLAUDE_CONFIG_DIR).toBe(ENV_UNSET);
		expect(await getActiveClaudeConfigDir(undefined, paths)).toBeNull();
	});
});

/** A staged sign-in as the app creates it: a seeded dir with no identity and the abandoned-login marker. */
async function stagedLogin() {
	mkdirSync(paths.claudeHome, { recursive: true });
	writeFileSync(paths.claudeJson, JSON.stringify({ hasCompletedOnboarding: true }));
	return prepareClaudeLogin(paths);
}

describe("a slot the user's own tool replaced with a link to its folder", () => {
	/** A managed account whose dir was then swapped for a link, as a wrapper might do. */
	async function linkedAccount(target: string) {
		const { accountId } = await stagedLogin();
		registerStagedClaudeAccount(accountId, paths);
		const slot = claudeAccountDir(accountId, paths);
		rmSync(slot, { recursive: true });
		symlinkSync(target, slot, "dir");
		return { id: accountId, slot };
	}

	it("removal unlinks the slot and leaves every file of the target alone", async () => {
		const target = makeDir("keep-me");
		mkdirSync(join(target, "projects"));
		writeFileSync(join(target, "history.jsonl"), "precious");
		writeFileSync(join(target, "projects", "t.jsonl"), "transcript");
		const { id, slot } = await linkedAccount(target);
		await setActiveClaudeAccount(id, paths);
		await removeAgentAccount("claude", id, paths);
		expect((await listAgentAccounts(paths)).claude.accounts).toHaveLength(0);
		expect(existsSync(slot)).toBe(false);
		expect(readFileSync(join(target, "history.jsonl"), "utf-8")).toBe("precious");
		expect(readFileSync(join(target, "projects", "t.jsonl"), "utf-8")).toBe("transcript");
	});

	it("staged-login discard and sweep never delete through a link", async () => {
		const dir = makeDir("sweep-target");
		writeFileSync(join(dir, STAGED_LOGIN_MARKER), JSON.stringify({ createdAt: 1 }));
		writeFileSync(join(dir, "keep.txt"), "keep");
		mkdirSync(join(paths.accountsDir, "claude"), { recursive: true });
		symlinkSync(dir, join(paths.accountsDir, "claude", "orphan-link"), "dir");
		expect(sweepAbandonedStagedLogins("claude", 10, Date.now(), paths)).toBe(1);
		expect(readFileSync(join(dir, "keep.txt"), "utf-8")).toBe("keep");
		symlinkSync(dir, join(paths.accountsDir, "claude", "orphan-link-2"), "dir");
		expect(discardStagedLogin("claude", "orphan-link-2", paths)).toBe(true);
		expect(readFileSync(join(dir, "keep.txt"), "utf-8")).toBe("keep");
	});
});

