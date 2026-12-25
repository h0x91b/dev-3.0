import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withFileLock } from "../../bun/file-lock";
import { claudeDumpFilePath, claudeLoginDigest, configDirDumpName } from "../../shared/claude-config-dir";
import { parseClaudeIdentity } from "../../shared/agent-accounts";
import { parseClaudeStatusLinePayload } from "../../shared/rate-limits";
import { claudeDumpOwner, resolveOriginalStatusLine, runOriginalStatusLine, STATUSLINE_NESTED_ENV, saveClaudeUsage } from "../commands/statusline";

const fsFaults = vi.hoisted(() => ({ rmSync: null as null | (() => never) }));
vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	return { ...real, rmSync: (...args: Parameters<typeof real.rmSync>) => (fsFaults.rmSync ?? real.rmSync)(...args) };
});

let tmp: string;
let projectDir: string;
let home: string;

function writeSettings(path: string, statusLine: unknown): void {
	mkdirSync(join(path, ".claude"), { recursive: true });
	writeFileSync(join(path, ".claude", "settings.json"), JSON.stringify({ statusLine }));
}

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "dev3-sl-test-"));
	projectDir = join(tmp, "project");
	home = join(tmp, "home");
	mkdirSync(projectDir, { recursive: true });
	mkdirSync(home, { recursive: true });
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("resolveOriginalStatusLine", () => {
	it("prefers project settings.local.json over project settings.json over user settings", () => {
		writeSettings(home, { type: "command", command: "echo user" });
		writeSettings(projectDir, { type: "command", command: "echo project" });
		expect(resolveOriginalStatusLine(projectDir, home, undefined)).toEqual({ command: "echo project" });

		mkdirSync(join(projectDir, ".claude"), { recursive: true });
		writeFileSync(
			join(projectDir, ".claude", "settings.local.json"),
			JSON.stringify({ statusLine: { type: "command", command: "echo local" } }),
		);
		expect(resolveOriginalStatusLine(projectDir, home, undefined)).toEqual({ command: "echo local" });
	});

	it("skips a statusLine that points back at dev3 statusline (recursion guard)", () => {
		for (const command of [
		'"/Users/x/.dev3.0/bin/dev3" statusline',
		"dev3 statusline",
		"~/.dev3.0/bin/dev3 statusline | cat",
		"exec dev3 statusline agy",
		'"C:\\Users\\x\\.dev3.0\\bin\\dev3" statusline',
		"dev3.cmd statusline",
		"(dev3 statusline)",
		'dev3 "statusline"',
		"DEV3.EXE statusline",
		"Dev3.cmd statusline",
		"$(which dev3) statusline",
		"`which dev3` statusline",
		"true; dev3 statusline",
		"x=1 && dev3 statusline",
		]) {
			writeSettings(home, { type: "command", command });
			expect(resolveOriginalStatusLine(projectDir, home, undefined), command).toBeNull();
		}
	});
});

describe("runOriginalStatusLine", () => {
	it("pipes the payload in and returns the trimmed output", () => {
		expect(runOriginalStatusLine({ command: "printf 'seg:'; cat; printf '\\n\\n'" }, "IN", tmp)).toBe("seg:IN");
	});

	// spawnSync waits for pipe EOF (Node, and Bun since 1.4); a background cache refresh that
	// inherits stdout used to hold every render until the 2 s timeout.
	it("does not wait for a background job that inherits stdout", () => {
		const started = Date.now();
		expect(runOriginalStatusLine({ command: "echo seg; (sleep 5 &)" }, "", tmp)).toBe("seg");
		expect(Date.now() - started).toBeLessThan(1500);
	});
});

describe("compiled entry fast path (subprocess)", () => {
	const BUN = /(?:^|\/)bun$/.test(process.execPath) ? process.execPath : "bun";
	const ENTRY = resolve(import.meta.dirname, "../entry.ts");
	const MAIN = resolve(import.meta.dirname, "../main.ts");

	/** One statusLine call in a fresh sandbox home; returns what Claude would show and what was saved. */
	function run(script: string, args: string[], sandbox: string, resets_at: number): { stdout: string; status: number | null; saved: unknown; account: unknown } {
		const sandboxHome = join(tmp, sandbox);
		writeSettings(sandboxHome, { type: "command", command: "printf 'user-line'" });
		writeFileSync(join(sandboxHome, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "dev@example.com" } }));
		const result = spawnSync(BUN, [script, ...args], {
			input: JSON.stringify({ workspace: { current_dir: projectDir }, rate_limits: { five_hour: { used_percentage: 42, resets_at } } }),
			env: { ...process.env, HOME: sandboxHome, USERPROFILE: sandboxHome, DEV3_HOME: join(sandboxHome, ".dev3.0"), CLAUDE_CONFIG_DIR: "", DEV3_TASK_ID: "task-1", [STATUSLINE_NESTED_ENV]: "" },
			encoding: "utf-8",
			timeout: 15_000,
		});
		const saved = (...path: string[]) => {
			const dump = join(sandboxHome, ".dev3.0", "data", "rate-limits", ...path);
			return existsSync(dump) ? (JSON.parse(readFileSync(dump, "utf-8")) as { payload: unknown }).payload : null;
		};
		return { stdout: result.stdout ?? "", status: result.status, saved: saved("sessions", "task-1.json"), account: saved("claude.json") };
	}

	it.each([[["statusline"]], [["statusline", "--capture-only"]]])("%j prints and saves what the full router does", (args) => {
		// 60m29s rounds to "↻1h" until almost a minute has passed, so a slow second run prints the same countdown.
		const resets_at = Math.floor(Date.now() / 1000) + 3629;
		const fast = run(ENTRY, args, "fast", resets_at);
		const full = run(MAIN, args, "full", resets_at);
		expect(fast.status).toBe(0);
		if (args.includes("--capture-only")) expect(fast.stdout).toBe("user-line\n");
		else expect(fast.stdout).toMatch(/^user-line .*5h 42%/);
		expect(fast.saved).toMatchObject({ rate_limits: { five_hour: { used_percentage: 42 } } });
		expect(fast.account).toMatchObject({ rate_limits: { five_hour: { used_percentage: 42 } } });
		expect(fast.stdout.includes("dev@example.com")).toBe(args.includes("--account"));
		expect(fast.saved).toEqual(full.saved);
		expect(fast).toEqual(full);
	}, 30_000);
});

describe("claudeDumpFilePath", () => {
	const base = "/base";

	it("routes the system login to claude.json and managed accounts / pinned dirs to their own files", () => {
		expect(claudeDumpFilePath(null, base)).toBe(join(base, "claude.json"));
		expect(claudeDumpFilePath("acc-123", base)).toBe(join(base, "claude", "acc-123.json"));
		expect(claudeDumpFilePath(null, base, "/work/proj/.claude")).toBe(
			join(base, "claude-config-dirs", `${configDirDumpName("/work/proj/.claude")}.json`),
		);
		expect(claudeDumpFilePath("acc-123", base, "/work/proj/.claude"), "account id wins over config dir").toBe(
			join(base, "claude", "acc-123.json"),
		);
	});
});

describe("claudeDumpOwner", () => {
	const dev3Home = "/u/.dev3.0";
	const accountDir = (id: string) => `${dev3Home}/agent-accounts/claude/${id}`;
	const WIX = "790d55d8-70f4-4e55-b03e-a37e7c16e00b";
	const BASE44 = "43992250-2170-469a-a726-8688c56ad0bc";

	it("attributes usage to the account whose config dir Claude runs on, not a stale account id", () => {
		// A Claude teammate pane: Claude forwards CLAUDE_CONFIG_DIR, while the
		// account id comes from a tmux session created for the task's earlier account.
		const env = { CLAUDE_CONFIG_DIR: accountDir(BASE44), DEV3_AGENT_ACCOUNT_ID: WIX };
		expect(claudeDumpOwner(env, "/u", "/w", dev3Home)).toEqual({ accountId: BASE44, configDir: null });
		expect(claudeDumpOwner({ CLAUDE_CONFIG_DIR: `${accountDir(WIX)}/` }, "/u", "/w", dev3Home)).toEqual({
			accountId: WIX,
			configDir: null,
		});
	});
});

describe("saveClaudeUsage", () => {
	const withWindows = { rate_limits: { five_hour: { used_percentage: 40, resets_at: 1_900_000_000 } } };
	const windowless = { model: { id: "gateway-model" }, cost: { total_api_duration_ms: 1200 } };
	const now = Date.now();
	const dump = (payload: unknown, capturedAt = now) => ({ capturedAt, accountId: "acc-1", payload });

	const write = (reading: ReturnType<typeof dump>, accountTarget: string, sessionTarget: string | null, loginDigest?: string) =>
		saveClaudeUsage(reading, parseClaudeStatusLinePayload(reading.payload, reading.capturedAt), accountTarget, sessionTarget, loginDigest);

	let account: string;
	let session: string;
	beforeEach(() => {
		account = join(tmp, "rate-limits", "claude", "acc-1.json");
		session = join(tmp, "rate-limits", "sessions", "task-1.json");
	});

	function seed(contents: string): void {
		mkdirSync(join(tmp, "rate-limits", "claude"), { recursive: true });
		writeFileSync(account, contents);
	}

	it("keeps an account dump that has windows when the payload has none, but still writes the session dump", async () => {
		const good = JSON.stringify(dump(withWindows));
		seed(good);
		const fresh = dump(windowless, now + 1000);
		await write(fresh, account, session);
		expect(readFileSync(account, "utf-8")).toBe(good);
		expect(readFileSync(session, "utf-8")).toBe(JSON.stringify(fresh));
	});

	const reset = Math.floor(now / 1000) + 600;
	const limits = (short: number, weekly: number, end = reset) => ({
		rate_limits: {
			five_hour: { used_percentage: short, resets_at: end },
			seven_day: { used_percentage: weekly, resets_at: reset + 86400 },
		},
	});

	it("starts fresh after an OAuth account or organization changes in the same folder", async () => {
		const digest = (accountUuid: string, organizationUuid: string) =>
			claudeLoginDigest(parseClaudeIdentity({ oauthAccount: { accountUuid, organizationUuid } }));
		const previous = digest("person-a", "org-a");
		expect(previous).toMatch(/^[a-f0-9]{64}$/);
		for (const login of [digest("person-b", "org-a"), digest("person-a", "org-b")]) {
			seed(JSON.stringify({ ...dump(limits(100, 72)), loginDigest: previous }));
			const fresh = dump(limits(2, 5));
			await write(fresh, account, session, login);
			expect(JSON.parse(readFileSync(account, "utf8"))).toEqual({ ...fresh, loginDigest: login });
			expect(JSON.parse(readFileSync(session, "utf8"))).toEqual(fresh);
		}
	});

	it("keeps the previous quota and timestamp when every window loses but saves the raw session reading", async () => {
		seed(JSON.stringify(dump(limits(100, 72))));
		const late = dump(limits(2, 56), now + 1000);
		const displayed = await write(late, account, session);
		expect(displayed?.windows.map((window) => window.usedPercent)).toEqual([100, 72]);
		expect(displayed?.capturedAt).toBe(now);
		expect(displayed?.activeAt).toBe(now);
		expect(JSON.parse(readFileSync(account, "utf8"))).toEqual(dump(limits(100, 72)));
		expect(JSON.parse(readFileSync(session, "utf8"))).toEqual(late);
	});

	it("serializes concurrent sessions for the same account", async () => {
		let writer!: ReturnType<typeof write>;
		await withFileLock(account, async () => {
			writer = write(dump(limits(20, 70)), account, null);
			seed(JSON.stringify(dump(limits(82, 60))));
		});
		await writer;
		expect(JSON.parse(readFileSync(account, "utf8")).payload).toEqual(limits(82, 70));
	});
});
