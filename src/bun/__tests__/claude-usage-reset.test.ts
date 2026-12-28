// Statusline events -> account dump -> report -> the menu's selector and Auto, on files, with a fake clock.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireTestSandbox } from "../../../test-isolation";
import { saveClaudeUsage } from "../../cli/commands/statusline";
import { buildRoutableAccounts, routeAccount } from "../../shared/account-routing";
import { type AgentAccountsState, parseClaudeIdentity } from "../../shared/agent-accounts";
import { claudeDumpFilePath, claudeLoginDigest } from "../../shared/claude-config-dir";
import { findRateLimitSnapshot, parseClaudeStatusLinePayload } from "../../shared/rate-limits";
import { DEV3_HOME } from "../paths";
import { getAgentRateLimitsReport, RATE_LIMITS_DIR, stopRateLimitMonitor } from "../rate-limit-monitor";

// The run's sandbox home is shared by parallel files, and this one deletes stores: take a home of its own.
vi.hoisted(() => {
	process.env.DEV3_HOME = `${process.env.DEV3_TEST_ROOT}/claude-usage-${process.pid}-${Math.random().toString(36).slice(2)}`;
});

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.UTC(2030, 0, 10, 12);
const WEEK_END = T0 + 62 * HOUR;
const SHORT_END = T0 + 3 * HOUR;
/** One person, one email, two organizations. */
const LOGINS = { "org-one": "11111111", "org-two": "22222222" } as const;
type Login = keyof typeof LOGINS;

const identityFile = (id: Login) => ({
	oauthAccount: { accountUuid: "person", organizationUuid: LOGINS[id], emailAddress: "same@example.test", organizationName: id },
});
const accountDir = (id: Login) => join(DEV3_HOME, "agent-accounts", "claude", id);

type Reading = [used: number, resetsAt: number] | null;

/** One Claude Code process: `render` replays what it holds, `answer` finishes an API response first. */
class Session {
	private limits: Record<string, unknown> | undefined;
	constructor(readonly account: Login, readonly id: string, private apiMs = 0) {}

	async answer(short: Reading, weekly: Reading, apiMs = 2_000) {
		this.apiMs += apiMs;
		const field = (reading: Reading) => reading && { used_percentage: reading[0], resets_at: reading[1] / 1000 };
		this.limits = {
			...(short ? { five_hour: field(short) } : {}),
			...(weekly ? { seven_day: field(weekly) } : {}),
		};
		await this.render();
	}

	async render() {
		const payload = { session_id: this.id, cost: { total_api_duration_ms: this.apiMs }, ...(this.limits ? { rate_limits: this.limits } : {}) };
		const capturedAt = Date.now();
		await saveClaudeUsage(
			{ capturedAt, accountId: this.account, payload },
			parseClaudeStatusLinePayload(payload, capturedAt),
			claudeDumpFilePath(this.account, RATE_LIMITS_DIR),
			null,
			claudeLoginDigest(parseClaudeIdentity(identityFile(this.account))),
		);
	}
}

async function open(account: Login, id: string) {
	const session = new Session(account, id);
	await session.render();
	return session;
}

const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** What the account menu draws for a login, and what Auto makes of it. */
async function look(account: Login) {
	const report = await getAgentRateLimitsReport();
	const state = {
		claude: { accounts: Object.keys(LOGINS).map((id) => ({ id, label: id, auth: "oauth", identity: parseClaudeIdentity(identityFile(id as Login)) })), activeId: null, systemIdentity: null },
	} as unknown as AgentAccountsState;
	const auto = routeAccount({ accounts: buildRoutableAccounts("claude", state, report), now: Date.now() });
	const snap = findRateLimitSnapshot(report, "claude", account);
	const used = (id: string) => snap?.windows.find((window) => window.id === id)?.usedPercent;
	return {
		short: used("five_hour"),
		weekly: used("seven_day"),
		ageMin: snap ? Math.round((Date.now() - snap.capturedAt) / MIN) : null,
		auto: auto.assessed.find((assessed) => assessed.id === account)?.status,
	};
}

beforeEach(() => {
	requireTestSandbox();
	vi.useFakeTimers({ toFake: ["Date"], now: T0 });
	for (const id of Object.keys(LOGINS) as Login[]) {
		mkdirSync(accountDir(id), { recursive: true });
		writeFileSync(join(accountDir(id), ".claude.json"), JSON.stringify(identityFile(id)));
	}
	const accounts = Object.keys(LOGINS).map((id) => ({ id, label: id, auth: "oauth", identity: null, createdAt: 1 }));
	writeFileSync(join(DEV3_HOME, "agent-accounts", "accounts.json"), JSON.stringify({ claude: { accounts, activeId: null } }));
});

afterEach(() => {
	stopRateLimitMonitor();
	vi.useRealTimers();
	requireTestSandbox();
	rmSync(DEV3_HOME, { recursive: true, force: true });
});

const ownHome = process.env.DEV3_HOME;
afterAll(() => {
	if (process.env.DEV3_HOME === ownHome) delete process.env.DEV3_HOME;
});

const NEW_SHORT_END = SHORT_END + HOUR;

/** A login at its weekly cap, ten minutes before the person resets it on the provider's site. */
async function capped(account: Login = "org-two") {
	const session = await open(account, "main");
	await session.answer([70, SHORT_END], [100, WEEK_END]);
	expect(await look(account)).toEqual({ short: 70, weekly: 100, ageMin: 0, auto: "weekly-floor" });
	wait(10 * MIN);
	return session;
}

describe("a weekly limit reset on the provider's site", () => {
	it("clears the old 100% with the first answer after it, although the deadline did not move", async () => {
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], [0, WEEK_END]);
		expect(await look("org-two")).toEqual({ short: 0, weekly: 0, ageMin: 0, auto: "eligible" });
		wait(142 * MIN);
		stopRateLimitMonitor();
		expect(await look("org-two"), "after an app restart").toEqual({ short: 0, weekly: 0, ageMin: 142, auto: "eligible" });
	});

	it("never reads a missing weekly field as zero, and never infers a weekly reset from the 5h one", async () => {
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], null);
		expect(await look("org-two")).toEqual({ short: 0, weekly: 100, ageMin: 0, auto: "weekly-floor" });
		const snap = findRateLimitSnapshot(await getAgentRateLimitsReport(), "claude", "org-two");
		expect(snap?.windows.find((window) => window.id === "seven_day")?.measuredAt, "still dated before the reset").toBe(T0);
	});
});

describe("other sessions of the same login", () => {
	it("cannot reopen a full account by replaying an old zero (the guard of #2615)", async () => {
		const idle = await open("org-two", "idle");
		await idle.answer([0, SHORT_END], [0, WEEK_END]);
		wait(MIN);
		await capped();
		await idle.render();
		expect(await look("org-two")).toEqual({ short: 70, weekly: 100, ageMin: 10, auto: "weekly-floor" });
	});
});

