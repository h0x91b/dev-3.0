import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeAccount } from "../../shared/account-routing";
import { parseClaudeIdentity } from "../../shared/agent-accounts";
import { claudeLoginDigest } from "../../shared/claude-config-dir";
import type { Project, Task, TaskStatus } from "../../shared/types";
import { parseClaudeSessionStats } from "../../shared/session-stats";
import {
	attachTaskIdentity,
	buildClaudeManagedSettings,
	findLatestCodexRollout,
	forgetClaudeSessionDump,
	readClaudeSessionDumps,
	readAgySnapshot,
	readClaudeSnapshot,
	readClaudeSnapshotsInOrder,
	readCodexSnapshot,
	combineLoginSnapshots,
} from "../rate-limit-monitor";
import { DEV3_HOME } from "../paths";
import { isRateLimitSnapshotRecent } from "../../shared/rate-limits";

vi.mock("../agent-accounts", async (importOriginal) => {
	const accounts = await importOriginal<typeof import("../agent-accounts")>();
	return {
		...accounts,
		claudeAccountDir: (id: string) => join(tmp, id),
		claudeAccountForIdentity: (identity: ReturnType<typeof parseClaudeIdentity>, digest: string | undefined) =>
			accounts.claudeAccountForIdentity(identity, digest, { ...accounts.defaultAccountPaths(), accountsDir: tmp }),
	};
});

let tmp: string;

function registerClaudeLogins(...entries: { id: string; login: unknown; auth?: "api" }[]) {
	const accounts = entries.map(({ id, login, auth }) => {
		const dir = join(tmp, "claude", id);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, ".claude.json"), JSON.stringify(login));
		return { id, auth };
	});
	writeFileSync(join(tmp, "accounts.json"), JSON.stringify({ claude: { accounts } }));
}

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "dev3-rl-test-"));
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("buildClaudeManagedSettings", () => {
	it("always suppresses the dangerous-mode permission prompt", () => {
		expect(buildClaudeManagedSettings("/bin/dev3", false)).toEqual({
			skipDangerousModePermissionPrompt: true,
		});
	});

	it("keeps the skip flag and adds the statusLine wrapper when tracking is on", () => {
		const s = buildClaudeManagedSettings("/bin/dev3", true);
		expect(s.skipDangerousModePermissionPrompt).toBe(true);
		expect(s.statusLine).toEqual({ type: "command", command: '"/bin/dev3" statusline' });
	});

	it("passes the segment mode to the wrapper, and adds the AWS SSO refresh only when asked", () => {
		expect(buildClaudeManagedSettings("/bin/dev3", true, false, "account").statusLine).toEqual({
			type: "command",
			command: '"/bin/dev3" statusline --account',
		});
		expect(buildClaudeManagedSettings("/bin/dev3", true, false, "hidden").statusLine).toEqual({
			type: "command",
			command: '"/bin/dev3" statusline --capture-only',
		});
		expect(buildClaudeManagedSettings("/bin/dev3", false, false, "account")).not.toHaveProperty("statusLine");
		expect(buildClaudeManagedSettings("/bin/dev3", true)).not.toHaveProperty("awsAuthRefresh");
		expect(buildClaudeManagedSettings("/bin/dev3", true, true).awsAuthRefresh).toBe("aws sso login");
	});
});

describe("readClaudeSnapshot", () => {
	it("parses a dump written by `dev3 statusline`", () => {
		const dump = join(tmp, "claude.json");
		writeFileSync(
			dump,
			JSON.stringify({
				capturedAt: 1_783_200_000_000,
				payload: { rate_limits: { five_hour: { used_percentage: 12, resets_at: 1_783_246_800 } } },
			}),
		);
		const snap = readClaudeSnapshot(dump, { kind: "system" });
		expect(snap!.capturedAt).toBe(1_783_200_000_000);
		expect(snap!.activeAt).toBe(1_783_200_000_000);
		expect(snap!.windows[0].usedPercent).toBe(12);
	});

	it("keeps managed-account attribution from the dump or explicit path context", () => {
		const dump = join(tmp, "claude.json");
		writeFileSync(
			dump,
			JSON.stringify({
				capturedAt: 1_783_200_000_000,
				accountId: "claude-account",
				payload: { rate_limits: { five_hour: { used_percentage: 12 } } },
			}),
		);
		expect(readClaudeSnapshot(dump, { kind: "system" })?.accountId).toBe("claude-account");
		expect(readClaudeSnapshot(dump, { kind: "managed", accountId: "explicit-account" })?.accountId).toBe("explicit-account");
	});

	it("tags a pinned config dir's dump with that dir, and never a managed account's", () => {
		const dump = join(tmp, "dir.json");
		const payload = { rate_limits: { five_hour: { used_percentage: 40 } } };
		writeFileSync(dump, JSON.stringify({ capturedAt: 1, accountId: null, configDir: tmp, payload }));
		const snap = readClaudeSnapshot(dump, { kind: "pinned" });
		expect(snap?.configDir).toBe(tmp);
		expect(snap?.accountId).toBeNull();

		writeFileSync(dump, JSON.stringify({ capturedAt: 1, accountId: "acc", configDir: tmp, payload }));
		expect(readClaudeSnapshot(dump, { kind: "system" })?.configDir).toBeUndefined();
	});

	it("attributes a legacy pin for a managed account's own folder to that account", () => {
		const dump = join(tmp, "pin.json");
		const configDir = join(DEV3_HOME, "agent-accounts", "claude", "acc-1");
		const payload = { rate_limits: { five_hour: { used_percentage: 40 } } };
		writeFileSync(dump, JSON.stringify({ capturedAt: 1, configDir, payload }));
		const snapshot = readClaudeSnapshot(dump, { kind: "pinned" });
		expect(snapshot?.accountId).toBe("acc-1");
		expect(snapshot?.configDir).toBeUndefined();
	});

	it("keeps an exhausted managed account out of Auto while its identity is unreadable", () => {
		const id = "managed";
		const dir = join(tmp, id);
		mkdirSync(dir);
		const dump = join(tmp, "quota.json");
		const loginDigest = claudeLoginDigest(parseClaudeIdentity({ oauthAccount: { accountUuid: "original" } }));
		const payload = { rate_limits: { five_hour: { used_percentage: 100, resets_at: 300 } } };
		writeFileSync(dump, JSON.stringify({ capturedAt: 1, loginDigest, payload }));
		const read = () => readClaudeSnapshot(dump, { kind: "managed", accountId: id });
		for (const content of [undefined, "{", "{}"]) {
			if (content) writeFileSync(join(dir, ".claude.json"), content);
			const snapshot = read();
			const account = { id, label: id, excluded: false, metered: false, dedupeKey: null, snapshot };
			expect(routeAccount({ accounts: [account], now: 2 }).picked).toBe(false);
			expect(snapshot).toMatchObject({ accountId: id, capturedAt: 1, windows: [{ usedPercent: 100 }] });
		}
		writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "different" } }));
		expect(read()).toBeNull();
	});

	it("keeps a pinned quota on its subscription while the pin is unreadable, until a confirmed login change", () => {
		const dump = join(tmp, "pin.json");
		const config = join(tmp, ".claude.json");
		const login = (accountUuid: string) => ({ oauthAccount: { accountUuid, organizationUuid: "org" } });
		const loginDigest = claudeLoginDigest(parseClaudeIdentity(login("person-a")));
		const payload = { rate_limits: { five_hour: { used_percentage: 100, resets_at: 300 } } };
		writeFileSync(dump, JSON.stringify({ capturedAt: 1, configDir: tmp, loginDigest, payload }));
		writeFileSync(config, JSON.stringify(login("person-a")));
		const readPin = () => readClaudeSnapshot(dump, { kind: "pinned" });
		const id = "managed";
		registerClaudeLogins({ id, login: login("person-a") });
		expect(readPin()?.accountId).toBe(id);
		expect(readPin()).not.toHaveProperty("loginDigest");
		writeFileSync(config, "{");
		const snapshot = readPin();
		expect(snapshot?.accountId).toBe(id);
		expect(snapshot?.configDir).toBeUndefined();
		const account = { id, label: id, excluded: false, metered: false, dedupeKey: null, snapshot };
		expect(routeAccount({ accounts: [account], now: 2 }).picked).toBe(false);
		writeFileSync(config, JSON.stringify(login("person-b")));
		expect(readPin()).toBeNull();
	});

	it("keeps an unreadable pin separate without a matching registered subscription", () => {
		const login = { oauthAccount: { accountUuid: "original", organizationUuid: "org" } };
		const loginDigest = claudeLoginDigest(parseClaudeIdentity(login));
		const dump = join(tmp, "pin.json");
		const payload = { rate_limits: { five_hour: { used_percentage: 100 } } };
		writeFileSync(dump, JSON.stringify({ capturedAt: 1, configDir: tmp, loginDigest, payload }));
		registerClaudeLogins(
			{ id: "api", auth: "api", login },
			{ id: "other", login: { oauthAccount: { accountUuid: "original", organizationUuid: "another" } } },
		);
		expect(readClaudeSnapshot(dump, { kind: "pinned" })).toMatchObject({ configDir: tmp, accountId: null });
	});

	it("leaves a legacy system dump without a config dir", () => {
		const dump = join(tmp, "claude.json");
		writeFileSync(dump, JSON.stringify({ capturedAt: 1, payload: { rate_limits: { five_hour: { used_percentage: 1 } } } }));
		expect(readClaudeSnapshot(dump, { kind: "system" })?.configDir).toBeUndefined();
		expect(readClaudeSnapshot(dump, { kind: "pinned" })).toBeNull();
	});

	it("keeps each account's own reading apart when one plan reports no limits (h0x91b/dev-3.0#1948)", () => {
		const enterprise = join(tmp, "ent.json");
		const personal = join(tmp, "max.json");
		writeFileSync(
			enterprise,
			JSON.stringify({ capturedAt: 1_783_200_000_000, accountId: "ent", payload: { cost: { total_cost_usd: 1.309, total_api_duration_ms: 812_000 } } }),
		);
		writeFileSync(
			personal,
			JSON.stringify({ capturedAt: 1_783_100_000_000, accountId: "max", payload: { rate_limits: { five_hour: { used_percentage: 34 } } } }),
		);
		const ent = readClaudeSnapshot(enterprise, { kind: "managed", accountId: "ent" });
		expect(ent).toMatchObject({ accountId: "ent", capturedAt: 1_783_200_000_000, windows: [] });
		const max = readClaudeSnapshot(personal, { kind: "managed", accountId: "max" });
		expect(max).toMatchObject({ accountId: "max", capturedAt: 1_783_100_000_000 });
		expect(max!.windows[0].usedPercent).toBe(34);
	});

	it("drops a stale limit-less reading once it leaves the activity window", () => {
		const dump = join(tmp, "claude.json");
		const capturedAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
		writeFileSync(dump, JSON.stringify({ capturedAt, payload: { cost: { total_cost_usd: 3 } } }));
		const snap = readClaudeSnapshot(dump, { kind: "system" })!;
		expect(snap.capturedAt).toBe(capturedAt);
		expect(isRateLimitSnapshotRecent(snap, Date.now())).toBe(false);
	});

	it("returns null for a missing file", () => {
		expect(readClaudeSnapshot(join(tmp, "nope.json"), { kind: "system" })).toBeNull();
	});

	it("returns null for a torn/corrupt dump", () => {
		const dump = join(tmp, "claude.json");
		writeFileSync(dump, '{"capturedAt": 123, "payload": {"rate_li');
		expect(readClaudeSnapshot(dump, { kind: "system" })).toBeNull();
	});
});

describe("findLatestCodexRollout", () => {
	function writeRollout(day: string, name: string, mtimeSec: number): string {
		const dir = join(tmp, ...day.split("/"));
		mkdirSync(dir, { recursive: true });
		const path = join(dir, name);
		writeFileSync(path, "{}\n");
		utimesSync(path, mtimeSec, mtimeSec);
		return path;
	}

	it("picks the newest rollout by mtime, even from an older day dir (midnight-spanning session)", () => {
		writeRollout("2026/07/05", "rollout-2026-07-05T01-00-00-b.jsonl", 2_000_000);
		const live = writeRollout("2026/07/04", "rollout-2026-07-04T22-00-00-a.jsonl", 3_000_000);
		expect(findLatestCodexRollout(tmp)).toBe(live);
	});

	it("returns null on a missing or empty root, ignoring non-rollout files", () => {
		expect(findLatestCodexRollout(tmp)).toBeNull();
		const dir = join(tmp, "2026", "07", "05");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "notes.txt"), "x");
		expect(findLatestCodexRollout(tmp)).toBeNull();
		expect(findLatestCodexRollout(join(tmp, "missing"))).toBeNull();
	});
});

describe("readCodexSnapshot", () => {

	it("returns null when no rollouts exist", () => {
		expect(readCodexSnapshot(tmp)).toBeNull();
	});

	it("extracts the last rate_limits event from the newest rollout tail", () => {
		const dir = join(tmp, "2026", "07", "05");
		mkdirSync(dir, { recursive: true });
		const lines = [
			JSON.stringify({ timestamp: "2026-07-05T10:00:00Z", type: "event_msg", payload: { type: "token_count", rate_limits: { primary: { used_percent: 10 } } } }),
			JSON.stringify({ timestamp: "2026-07-05T11:00:00Z", type: "event_msg", payload: { type: "token_count", rate_limits: { primary: { used_percent: 66, window_minutes: 300 }, credits: { has_credits: true, balance: "7" } } } }),
		];
		writeFileSync(join(dir, "rollout-2026-07-05T10-00-00-x.jsonl"), lines.join("\n") + "\n");
		const snap = readCodexSnapshot(tmp);
		expect(snap!.source).toBe("codex");
		expect(snap!.accountId).toBeUndefined();
		expect(snap!.windows[0].usedPercent).toBe(66);
		expect(snap!.creditsBalance).toBe("7");
		expect(readCodexSnapshot(tmp, "codex-account")?.accountId).toBe("codex-account");
	});
});

describe("readClaudeSessionDumps", () => {
	const payload = (percent: number) => ({ model: { display_name: "Opus" }, context_window: { used_percentage: percent } });

	it("reads recent per-task dumps newest first, keyed by file name", () => {
		const now = Date.now();
		writeFileSync(join(tmp, "task-a.json"), JSON.stringify({ capturedAt: now - 60_000, payload: payload(10) }));
		writeFileSync(join(tmp, "task-b.json"), JSON.stringify({ capturedAt: now - 1_000, payload: payload(20) }));
		const sessions = readClaudeSessionDumps(tmp, now);
		expect(sessions.map((s) => [s.taskId, s.contextPercent])).toEqual([
			["task-b", 20],
			["task-a", 10],
		]);
	});

	it("skips stale, corrupt and non-session dumps, and a missing directory", () => {
		const now = Date.now();
		writeFileSync(join(tmp, "old.json"), JSON.stringify({ capturedAt: now - 7 * 3_600_000, payload: payload(1) }));
		writeFileSync(join(tmp, "torn.json"), "{not json");
		writeFileSync(join(tmp, "empty.json"), JSON.stringify({ capturedAt: now, payload: { rate_limits: {} } }));
		expect(readClaudeSessionDumps(tmp, now)).toEqual([]);
		expect(readClaudeSessionDumps(join(tmp, "missing"))).toEqual([]);
	});

	it("forgets one task's dump and leaves the others", () => {
		const now = Date.now();
		for (const id of ["task-a", "task-b"]) {
			writeFileSync(join(tmp, `${id}.json`), JSON.stringify({ capturedAt: now, payload: payload(10) }));
		}
		forgetClaudeSessionDump("task-a", tmp);
		forgetClaudeSessionDump("task-a", tmp);
		forgetClaudeSessionDump("../task-b", tmp);
		expect(readClaudeSessionDumps(tmp, now).map((s) => s.taskId)).toEqual(["task-b"]);
	});

	it("takes the billing login from the dump envelope", () => {
		const now = Date.now();
		writeFileSync(join(tmp, "managed.json"), JSON.stringify({ capturedAt: now - 3_000, accountId: "acc-1", payload: payload(10) }));
		writeFileSync(join(tmp, "pinned.json"), JSON.stringify({ capturedAt: now - 2_000, accountId: null, configDir: "/p/.claude", payload: payload(10) }));
		writeFileSync(join(tmp, "default.json"), JSON.stringify({ capturedAt: now - 1_000, accountId: null, payload: payload(10) }));
		expect(readClaudeSessionDumps(tmp, now).map((s) => [s.taskId, s.source, s.accountId, s.configDir])).toEqual([
			["default", "claude", null, null],
			["pinned", "claude", null, "/p/.claude"],
			["managed", "claude", "acc-1", null],
		]);
	});
});

describe("attachTaskIdentity", () => {
	const session = (taskId: string, capturedAt: number) =>
		parseClaudeSessionStats({ model: { display_name: "Opus" }, context_window: { used_percentage: 5 } }, taskId, capturedAt)!;
	const project = (id: string) => ({ id, name: id }) as Project;
	const task = (id: string, status: TaskStatus = "in-progress") => ({ id, seq: 1, title: id, status }) as Task;

	it("lists every live session uncapped, and marks tasks waiting on the user", async () => {
		const ids = Array.from({ length: 12 }, (_, i) => `b${i}`);
		const out = await attachTaskIdentity(
			ids.map((id, i) => session(id, 1000 - i)),
			{
				projects: async () => [project("B")],
				tasks: async () => ids.map((id, i) => task(id, i === 0 ? "user-questions" : i === 1 ? "review-by-user" : "in-progress")),
			},
		);
		expect(out).toHaveLength(ids.length);
		expect(out.filter((s) => s.awaitingUser).map((s) => s.taskId)).toEqual(["b0", "b1"]);
		expect(out[0]).toMatchObject({ projectId: "B", projectName: "B", taskTitle: "b0" });
	});

	it("does not mark a hibernated task as waiting on the user: its agent is gone", async () => {
		const out = await attachTaskIdentity(
			[session("awake", 1000), session("asleep", 999)],
			{
				projects: async () => [project("B")],
				tasks: async () => [
					task("awake", "user-questions"),
					{ ...task("asleep", "user-questions"), hibernated: true } as Task,
				],
			},
		);
		expect(out.map((s) => [s.taskId, s.awaitingUser])).toEqual([["awake", true], ["asleep", false]]);
	});

	it("keeps other projects' sessions when one board cannot be read, and drops finished tasks", async () => {
		const out = await attachTaskIdentity([session("x", 2), session("y", 1)], {
			projects: async () => [project("broken"), project("ok")],
			tasks: async (p) => {
				if (p.id === "broken") throw new Error("corrupt tasks.json");
				return [task("x"), task("y", "completed")];
			},
		});
		expect(out.map((s) => s.taskId)).toEqual(["x"]);
	});
});

describe("readAgySnapshot", () => {
	const write = (name: string, body: unknown) => {
		const path = join(tmp, name);
		writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
		return path;
	};

	it("reads an account dump into an Antigravity snapshot named by the file's key", () => {
		const path = write("0123456789abcdef.json", {
			capturedAt: 1_700_000_000_000,
			email: "me@example.com",
			planTier: "Pro",
			quota: { "gemini-weekly": { remaining_fraction: 0.4, reset_time: "2026-11-23T10:00:00Z" } },
		});
		const snapshot = readAgySnapshot(path)!;
		expect(snapshot).toMatchObject({ source: "agy", accountId: "0123456789abcdef", accountLabel: "me@example.com", planType: "Pro", capturedAt: 1_700_000_000_000 });
		expect(snapshot.windows).toEqual([{ id: "gemini-weekly", usedPercent: 60, resetsAt: Date.parse("2026-11-23T10:00:00Z"), windowMinutes: 10080 }]);
	});

	it("ages a stale dump for the activity window, and answers null for a torn, empty, bucket-less or missing dump", () => {
		const old = write("old.json", { capturedAt: Date.now() - 8 * 24 * 3600_000, quota: { a: { remaining_fraction: 0.5 } } });
		expect(isRateLimitSnapshotRecent(readAgySnapshot(old)!, Date.now())).toBe(false);
		expect(readAgySnapshot(write("torn.json", '{"capturedAt": 1, "quo'))).toBeNull();
		expect(readAgySnapshot(write("empty.json", {}))).toBeNull();
		expect(readAgySnapshot(join(tmp, "missing.json"))).toBeNull();
	});
});

describe("combineLoginSnapshots", () => {
	const base = { source: "claude" as const, accountId: "acc-1", creditsBalance: null, monthlyCredits: null, planType: null };
	const withLimits = { ...base, capturedAt: 1, windows: [{ id: "five_hour", usedPercent: 10, resetsAt: null, windowMinutes: 300 }] };
	const withoutLimits = { ...base, capturedAt: 2, windows: [] };

	it("never lets a reading without limits displace one with limits, in either arrival order", () => {
		expect(combineLoginSnapshots(withLimits, withoutLimits, 3)).toBe(withLimits);
		expect(combineLoginSnapshots(withoutLimits, withLimits, 3)).toBe(withLimits);
	});

	it("lets the newer reading win when resets are unknown or neither has limits", () => {
		const newer = { ...withLimits, capturedAt: 5 };
		expect(combineLoginSnapshots(withLimits, newer, 6)).toEqual(newer);
		expect(combineLoginSnapshots(newer, withLimits, 6)).toEqual(newer);
		expect(combineLoginSnapshots(withoutLimits, { ...withoutLimits, capturedAt: 9 }, 10).capturedAt).toBe(9);
	});

	it("keeps the original age when a second folder replays lower usage", () => {
		const previous = { ...base, capturedAt: 1, activeAt: 1, windows: [{ ...withLimits.windows[0], resetsAt: 100 }] };
		const stale = { ...previous, capturedAt: 2, activeAt: 2, windows: [{ ...previous.windows[0], usedPercent: 2 }] };
		expect(combineLoginSnapshots(previous, stale, 3)).toEqual(previous);
	});

	it("applies an undated reading after the latest reset regardless of file order", () => {
		const pins = join(tmp, "claude-config-dirs");
		mkdirSync(pins);
		mkdirSync(join(tmp, "claude"));
		const configDir = join(DEV3_HOME, "agent-accounts", "claude", "acc-1");
		const reading = (capturedAt: number, used: number, reset?: number) => JSON.stringify({
			capturedAt, configDir, payload: { rate_limits: { five_hour: { used_percentage: used, resets_at: reset } } },
		});
		writeFileSync(join(tmp, "claude", "acc-1.json"), reading(3, 100));
		const earlier = reading(1, 2, 100);
		const later = reading(2, 1, 200);
		for (const [first, second] of [[earlier, later], [later, earlier]]) {
			writeFileSync(join(pins, "first.json"), first);
			writeFileSync(join(pins, "second.json"), second);
			const readings = readClaudeSnapshotsInOrder(tmp, new Set(["acc-1"]));
			const result = readings.reduce((previous, current) => combineLoginSnapshots(previous, current, 4));
			expect(result.windows[0]).toMatchObject({ usedPercent: 100, resetsAt: 200_000 });
		}
	});

	it("combines managed and attributed project files per window in either order", () => {
		const managedPath = join(tmp, "managed.json");
		const pinPath = join(tmp, "pin.json");
		const payload = (short: number, weekly: number, reset: number) => ({
			rate_limits: {
				five_hour: { used_percentage: short, resets_at: reset },
				seven_day: { used_percentage: weekly, resets_at: 300 },
			},
		});
		writeFileSync(managedPath, JSON.stringify({ capturedAt: 1, accountId: "acc-1", payload: payload(100, 50, 100) }));
		const managed = readClaudeSnapshot(managedPath, { kind: "managed", accountId: "acc-1" })!;
		const login = { oauthAccount: { accountUuid: "acc-1" } };
		registerClaudeLogins({ id: "acc-1", login });
		writeFileSync(join(tmp, ".claude.json"), JSON.stringify(login));
		const readPin = (reset: number) => {
			writeFileSync(pinPath, JSON.stringify({ capturedAt: 2, configDir: tmp, payload: payload(2, 70, reset) }));
			return readClaudeSnapshot(pinPath, { kind: "pinned" })!;
		};
		const pin = readPin(100);
		expect(pin.accountId).toBe(managed.accountId);
		for (const [first, second] of [[managed, pin], [pin, managed]]) {
			expect(combineLoginSnapshots(first, second, 3).windows.map((window) => window.usedPercent)).toEqual([100, 70]);
		}
		const manualReset = readPin(200);
		expect(combineLoginSnapshots(managed, manualReset, 3)).toEqual(manualReset);
	});
});
