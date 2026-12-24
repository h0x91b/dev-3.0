import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withFileLock } from "../../bun/file-lock";
import { claudeDumpFilePath, claudeLoginDigest, configDirDumpName } from "../../shared/claude-config-dir";
import { ENV_UNSET, parseClaudeIdentity } from "../../shared/agent-accounts";
import { parseClaudeStatusLinePayload } from "../../shared/rate-limits";
import {
	readClaudeDumpIdentity,
	claudeDumpOwner,
	resolveOriginalStatusLine,
	runOriginalStatusLine,
	sessionDumpFilePath,
	STATUSLINE_NESTED_ENV,
	statusLineAccountLabel,
	saveClaudeUsage,
} from "../commands/statusline";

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
	it("returns null when no settings file defines a statusLine", () => {
		expect(resolveOriginalStatusLine(projectDir, home, undefined)).toBeNull();
	});

	it("finds the user-level statusLine in ~/.claude/settings.json, also with a null projectDir", () => {
		writeSettings(home, { type: "command", command: "echo user" });
		expect(resolveOriginalStatusLine(projectDir, home, undefined)).toEqual({ command: "echo user" });
		expect(resolveOriginalStatusLine(null, home, undefined)).toEqual({ command: "echo user" });
	});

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

	it("keeps a user statusLine that only mentions dev3 and statusline", () => {
		for (const command of [
		"~/.dev3.0/bin/my-statusline.sh",
		"bash /Users/x/.dev3.0/statusline.sh",
		"~/scripts/dev3-statusline.sh",
		"node ~/dev3/tools/statusline.js",
		"mydev3 statusline",
		"dev3 statusline-custom.sh",
		]) {
			writeSettings(home, { type: "command", command });
			expect(resolveOriginalStatusLine(projectDir, home, undefined), command).toEqual({ command });
		}
	});

	it("skips corrupt settings files and falls through to the next level", () => {
		mkdirSync(join(projectDir, ".claude"), { recursive: true });
		writeFileSync(join(projectDir, ".claude", "settings.json"), "{not json");
		writeSettings(home, { type: "command", command: "echo user" });
		expect(resolveOriginalStatusLine(projectDir, home, undefined)).toEqual({ command: "echo user" });
	});

	it("ignores non-command statusLine shapes and blank commands", () => {
		writeSettings(home, { type: "static", text: "hi" });
		expect(resolveOriginalStatusLine(projectDir, home, undefined)).toBeNull();
		writeSettings(home, { type: "command", command: "   " });
		expect(resolveOriginalStatusLine(projectDir, home, undefined)).toBeNull();
	});

	it("reads user-level settings from CLAUDE_CONFIG_DIR instead of ~/.claude when it is set", () => {
		const configDir = join(tmp, "config");
		mkdirSync(configDir, { recursive: true });
		writeFileSync(join(configDir, "settings.json"), JSON.stringify({ statusLine: { type: "command", command: "echo config" } }));
		writeSettings(home, { type: "command", command: "echo user" });
		expect(resolveOriginalStatusLine(projectDir, home, configDir)).toEqual({ command: "echo config" });
		expect(resolveOriginalStatusLine(projectDir, home, "  "), "blank CLAUDE_CONFIG_DIR falls back").toEqual({ command: "echo user" });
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

	it("returns what a command printed before it timed out", () => {
		const started = Date.now();
		expect(runOriginalStatusLine({ command: "echo partial; sleep 5" }, "", tmp, 200)).toBe("partial");
		expect(Date.now() - started).toBeLessThan(1500);
	});

	it("caps the output at 1 MiB", () => {
		const out = runOriginalStatusLine({ command: "head -c 3000000 /dev/zero | tr '\\0' x" }, "", tmp);
		expect(out.length).toBe(1024 * 1024);
	});

	// Windows: a background job still holding the output file makes the cleanup fail with EBUSY.
	it("still returns the output when removing its temp dir throws", () => {
		fsFaults.rmSync = () => {
			throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
		};
		try {
			expect(runOriginalStatusLine({ command: "echo seg" }, "", tmp)).toBe("seg");
		} finally {
			fsFaults.rmSync = null;
		}
	});
});

describe("handleStatusLine nesting guard (subprocess)", () => {
	// vitest runs under node; the CLI is TS importing project source, so run it with bun.
	const BUN = /(?:^|\/)bun$/.test(process.execPath) ? process.execPath : "bun";
	const MAIN = resolve(import.meta.dirname, "../main.ts");

	/** A user statusLine wrapper script — invisible to the command-string check — that logs each
	 *  run and then calls `dev3 statusline` itself, so only the env guard can stop the recursion. */
	function runWithWrapper(extraEnv: Record<string, string>, payload: object = {}): { stdout: string; runs: number } {
		const calls = join(tmp, "calls.log");
		const wrapper = join(tmp, "dev3-statusline.sh");
		writeFileSync(wrapper, `echo run >> ${JSON.stringify(calls)}\necho wrapped\nexec ${JSON.stringify(BUN)} ${JSON.stringify(MAIN)} statusline\n`);
		writeSettings(home, { type: "command", command: `bash ${JSON.stringify(wrapper)}` });
		const env: Record<string, string | undefined> = { ...process.env, HOME: home, DEV3_HOME: join(tmp, ".dev3.0"), CLAUDE_CONFIG_DIR: "", DEV3_TASK_ID: "", ...extraEnv };
		if (!(STATUSLINE_NESTED_ENV in extraEnv)) delete env[STATUSLINE_NESTED_ENV];
		const result = spawnSync(BUN, [MAIN, "statusline"], {
			input: JSON.stringify({ workspace: { current_dir: projectDir }, ...payload }),
			env,
			encoding: "utf-8",
			timeout: 15_000,
		});
		const runs = existsSync(calls) ? readFileSync(calls, "utf-8").trim().split("\n").length : 0;
		return { stdout: result.stdout ?? "", runs };
	}

	it("runs the user's wrapper once; the dev3 statusline inside it does not delegate again", () => {
		const { stdout, runs } = runWithWrapper({});
		expect(stdout).toContain("wrapped");
		expect(runs).toBe(1);
	}, 20_000);

	it("skips delegation entirely when the nesting variable is already set", () => {
		const { stdout, runs } = runWithWrapper({ [STATUSLINE_NESTED_ENV]: "1" });
		expect(stdout).not.toContain("wrapped");
		expect(runs).toBe(0);
	}, 20_000);

	it("displays the retained quota when a session replays lower usage", () => {
		const dir = join(home, ".dev3.0", "data", "rate-limits");
		mkdirSync(dir, { recursive: true });
		const capturedAt = Date.now();
		const resets_at = Math.floor(capturedAt / 1000) + 600;
		const payload = (used_percentage: number) => ({ rate_limits: { five_hour: { used_percentage, resets_at } } });
		writeFileSync(join(dir, "claude.json"), JSON.stringify({ capturedAt, payload: payload(100) }));
		const { stdout } = runWithWrapper({ [STATUSLINE_NESTED_ENV]: "1", USERPROFILE: home }, payload(2));
		expect(stdout).toContain("5h 100%");
	}, 20_000);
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

	it.each([[["statusline"]], [["statusline", "--account"]], [["statusline", "--capture-only"]]])("%j prints and saves what the full router does", (args) => {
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

	it("names each config dir stably and distinctly", () => {
		expect(configDirDumpName("/a/.claude")).toBe(configDirDumpName("/a/.claude"));
		expect(configDirDumpName("/a/.claude")).not.toBe(configDirDumpName("/b/.claude"));
		expect(configDirDumpName("/a/.claude")).toMatch(/^[0-9a-f]{16}$/);
	});
});

describe("sessionDumpFilePath", () => {
	it("writes one dump per dev3 task under sessions/, and nothing outside a task or for an unsafe id", () => {
		expect(sessionDumpFilePath("9994e79b-4c1b", "/base")).toBe(join("/base", "sessions", "9994e79b-4c1b.json"));
		expect(sessionDumpFilePath(undefined, "/base")).toBeNull();
		expect(sessionDumpFilePath("  ", "/base")).toBeNull();
		expect(sessionDumpFilePath("../escape", "/base")).toBeNull();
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

	it("uses the system login when the config dir is unset even if an account id leaked in", () => {
		expect(claudeDumpOwner({ DEV3_AGENT_ACCOUNT_ID: WIX }, "/u", "/w", dev3Home)).toEqual({ accountId: null, configDir: null });
		expect(claudeDumpOwner({ CLAUDE_CONFIG_DIR: ENV_UNSET, DEV3_AGENT_ACCOUNT_ID: WIX }, "/u", "/w", dev3Home)).toEqual({
			accountId: null,
			configDir: null,
		});
	});

	it("keeps an explicit ~/.claude login separate from the system identity", () => {
		const dir = join(home, ".claude");
		mkdirSync(dir);
		const system = { oauthAccount: { accountUuid: "system" } };
		writeFileSync(join(home, ".claude.json"), JSON.stringify(system));
		const pinned = { oauthAccount: { accountUuid: "other", emailAddress: "pin@example.test" } };
		writeFileSync(join(dir, ".claude.json"), JSON.stringify(pinned));
		const env = { CLAUDE_CONFIG_DIR: dir };
		expect(claudeDumpOwner(env, home, tmp, dev3Home)).toEqual({ accountId: null, configDir: dir });
		expect(claudeLoginDigest(readClaudeDumpIdentity(env, home, tmp))).toBe(claudeLoginDigest(parseClaudeIdentity(pinned)));
		expect(statusLineAccountLabel(env, home, tmp, dev3Home, readClaudeDumpIdentity(env, home, tmp))).toBe("pin@example.test");
		expect(readClaudeDumpIdentity({ CLAUDE_CONFIG_DIR: ENV_UNSET }, home, tmp)).toEqual(parseClaudeIdentity(system));
	});

	it("keeps a project-pinned dir as a config-dir login", () => {
		expect(claudeDumpOwner({ CLAUDE_CONFIG_DIR: "/work/proj/.claude", DEV3_AGENT_ACCOUNT_ID: WIX }, "/u", "/w", dev3Home)).toEqual({
			accountId: null,
			configDir: "/work/proj/.claude",
		});
		// A dir that only looks like an account slot is a config-dir login, not an account id.
		const elsewhere = "/tmp/agent-accounts/claude/x";
		expect(claudeDumpOwner({ CLAUDE_CONFIG_DIR: elsewhere }, "/u", "/w", dev3Home)).toEqual({ accountId: null, configDir: elsewhere });
		const nested = `${accountDir(WIX)}/projects`;
		expect(claudeDumpOwner({ CLAUDE_CONFIG_DIR: nested }, "/u", "/w", dev3Home)).toEqual({ accountId: null, configDir: nested });
	});
});

describe("statusLineAccountLabel", () => {
	const id = "acct-1";
	let dev3Home: string;
	let accountDir: string;

	beforeEach(() => {
		dev3Home = join(tmp, ".dev3.0");
		accountDir = join(dev3Home, "agent-accounts", "claude", id);
		mkdirSync(accountDir, { recursive: true });
		writeFileSync(join(accountDir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "me@work.test" } }));
	});

	const labelFor = (env: Record<string, string>) =>
		statusLineAccountLabel(env, home, tmp, dev3Home, readClaudeDumpIdentity(env, home, tmp));

	const writeRegistry = (label: string) =>
		writeFileSync(
			join(dev3Home, "agent-accounts", "accounts.json"),
			JSON.stringify({ version: 1, claude: { activeId: null, accounts: [{ id, label }] } }),
		);

	it("prefers the managed account's label", () => {
		writeRegistry("work");
		expect(labelFor({ CLAUDE_CONFIG_DIR: accountDir })).toBe("work");
		writeRegistry("  ");
		expect(labelFor({ CLAUDE_CONFIG_DIR: accountDir }), "blank label").toBe("me@work.test");
	});

	it("falls back to the login's email when the registry is missing", () => {
		expect(labelFor({ CLAUDE_CONFIG_DIR: accountDir })).toBe("me@work.test");
	});

	it("strips control characters and returns null when nothing names the login", () => {
		writeRegistry("wo\u001b[31mrk\n");
		expect(labelFor({ CLAUDE_CONFIG_DIR: accountDir })).toBe("wo[31mrk");
		expect(labelFor({})).toBeNull();
		writeFileSync(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "me@home.test" } }));
		expect(labelFor({}), "system login email").toBe("me@home.test");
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

	it("writes a windowless payload when no usable dump exists yet", async () => {
		const fresh = dump(windowless);
		await write(fresh, account, null);
		expect(readFileSync(account, "utf-8")).toBe(JSON.stringify(fresh));
	});

	it("replaces a windowless or unreadable dump with a windowless payload", async () => {
		seed(JSON.stringify(dump(windowless)));
		const fresh = dump(windowless, now + 1000);
		await write(fresh, account, null);
		expect(readFileSync(account, "utf-8")).toBe(JSON.stringify(fresh));
		writeFileSync(account, "{ torn");
		await write(fresh, account, null);
		expect(readFileSync(account, "utf-8")).toBe(JSON.stringify(fresh));
	});

	it("overwrites a dump that has windows with a payload that has them", async () => {
		seed(JSON.stringify(dump(withWindows)));
		const fresh = dump({ rate_limits: { five_hour: { used_percentage: 55, resets_at: 1_900_000_100 } } }, now + 1000);
		await write(fresh, account, null);
		expect(readFileSync(account, "utf-8")).toBe(JSON.stringify(fresh));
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

	it("refreshes the timestamp when one window confirms the same usage", async () => {
		seed(JSON.stringify(dump(limits(100, 72))));
		const displayed = await write(dump(limits(2, 72), now + 1000), account, null);
		expect(displayed?.capturedAt).toBe(now + 1000);
		expect(JSON.parse(readFileSync(account, "utf8"))).toEqual(dump(limits(100, 72), now + 1000));
	});

	it("keeps the last known login and quota when the identity file cannot be read", async () => {
		const loginDigest = "a".repeat(64);
		const previous = { ...dump(limits(100, 72)), loginDigest };
		seed(JSON.stringify(previous));
		await write(dump(windowless), account, null);
		expect(JSON.parse(readFileSync(account, "utf8"))).toEqual(previous);
		await write(dump(limits(2, 75)), account, null);
		expect(JSON.parse(readFileSync(account, "utf8"))).toEqual({ ...dump(limits(100, 75)), loginDigest });
	});

	it("protects a legacy dump when the first identified reading has no limits", async () => {
		const previous = dump(limits(100, 72));
		seed(JSON.stringify(previous));
		await write(dump(windowless), account, null, "a".repeat(64));
		expect(JSON.parse(readFileSync(account, "utf8"))).toEqual(previous);
	});

	it("keeps active deadlines and the higher usage when readings omit reset times", async () => {
		seed(JSON.stringify(dump(limits(40, 72))));
		const fresh = dump({ rate_limits: { five_hour: { used_percentage: 85 }, seven_day: { used_percentage: 56 } } });
		const displayed = await write(fresh, account, null);
		expect(displayed?.windows.map((window) => window.usedPercent)).toEqual([85, 72]);
		expect(JSON.parse(readFileSync(account, "utf8")).payload).toEqual(limits(85, 72));
	});

	it("drops an expired five-hour window while retaining active weekly usage and raw fields", async () => {
		seed(JSON.stringify(dump(limits(100, 72))));
		const weekly = { ...limits(0, 60).rate_limits.seven_day, extra: "kept" };
		const spend = { used_percentage: 21, used_usd: 10, limit_usd: 48, resets_at: reset + 3600 };
		const fresh = dump({ rate_limits: { seven_day: weekly, spend_limit: spend } }, reset * 1000);
		const displayed = await write(fresh, account, null);
		expect(displayed?.windows.map((window) => window.id)).toEqual(["seven_day", "spend_limit"]);
		expect(JSON.parse(readFileSync(account, "utf8")).payload.rate_limits).toEqual({
			seven_day: { ...weekly, used_percentage: 72 },
			spend_limit: spend,
		});
	});

	it("rejects a replay from before the five-hour reset but accepts higher weekly usage", async () => {
		seed(JSON.stringify(dump(limits(100, 72))));
		await write(dump(limits(1, 56, reset + 3600)), account, null);
		expect(JSON.parse(readFileSync(account, "utf8")).payload).toEqual(limits(1, 72, reset + 3600));
		await write(dump(limits(100, 73)), account, null);
		expect(JSON.parse(readFileSync(account, "utf8")).payload).toEqual(limits(1, 73, reset + 3600));
	});

	it("accepts a weekly reset independently and keeps the missing active five-hour window", async () => {
		seed(JSON.stringify(dump(limits(90, 100))));
		const weekly = { used_percentage: 0, resets_at: reset + 604800 };
		await write(dump({ rate_limits: { seven_day: weekly } }), account, null);
		expect(JSON.parse(readFileSync(account, "utf8")).payload.rate_limits).toEqual({
			five_hour: limits(90, 100).rate_limits.five_hour,
			seven_day: weekly,
		});
	});

	it("recovers a status line lock left by a cancelled writer", async () => {
		const lock = account + ".lock";
		mkdirSync(lock, { recursive: true });
		const abandoned = new Date(Date.now() - 3000);
		utimesSync(lock, abandoned, abandoned);
		await write(dump(withWindows), account, null);
		expect(JSON.parse(readFileSync(account, "utf8")).payload).toEqual(withWindows);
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

	it("overwrites a stale dump that has windows with a windowless payload", async () => {
		const eightDaysMs = 8 * 24 * 60 * 60 * 1000;
		seed(JSON.stringify(dump(withWindows, now - eightDaysMs)));
		const fresh = dump(windowless);
		await write(fresh, account, null);
		expect(readFileSync(account, "utf-8")).toBe(JSON.stringify(fresh));
	});
});
