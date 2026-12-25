import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeAccount } from "../../shared/account-routing";
import { parseClaudeIdentity } from "../../shared/agent-accounts";
import { claudeLoginDigest } from "../../shared/claude-config-dir";
import type { Project, Task, TaskStatus } from "../../shared/types";
import { parseClaudeSessionStats } from "../../shared/session-stats";
import { attachTaskIdentity, buildClaudeManagedSettings, readClaudeSnapshot, combineLoginSnapshots } from "../rate-limit-monitor";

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
});

describe("combineLoginSnapshots", () => {
	const base = { source: "claude" as const, accountId: "acc-1", creditsBalance: null, monthlyCredits: null, planType: null };
	const withLimits = { ...base, capturedAt: 1, windows: [{ id: "five_hour", usedPercent: 10, resetsAt: null, windowMinutes: 300 }] };
	const withoutLimits = { ...base, capturedAt: 2, windows: [] };

	it("never lets a reading without limits displace one with limits, in either arrival order", () => {
		expect(combineLoginSnapshots(withLimits, withoutLimits, 3)).toBe(withLimits);
		expect(combineLoginSnapshots(withoutLimits, withLimits, 3)).toBe(withLimits);
	});
});
