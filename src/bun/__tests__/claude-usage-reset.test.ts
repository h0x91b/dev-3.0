// Statusline events -> account dump -> report -> the menu's selector and Auto, on files, with a fake clock.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
	await session.answer([70, SHORT_END], [99, WEEK_END]);
	expect(await look(account)).toEqual({ short: 70, weekly: 99, ageMin: 0, auto: "weekly-floor" });
	wait(10 * MIN);
	return session;
}

describe("a weekly limit reset on the provider's site", () => {
	it("clears the old 99% with the first answer after it, although the deadline did not move", async () => {
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], [0, WEEK_END]);
		expect(await look("org-two")).toEqual({ short: 0, weekly: 0, ageMin: 0, auto: "eligible" });
		wait(142 * MIN);
		stopRateLimitMonitor();
		expect(await look("org-two"), "after an app restart").toEqual({ short: 0, weekly: 0, ageMin: 142, auto: "eligible" });
	});

	it.each([
		["a low value above zero", 7, WEEK_END],
		["a later deadline", 0, WEEK_END + 24 * HOUR],
		["an earlier deadline", 0, WEEK_END - 24 * HOUR],
	])("accepts %s", async (_name, used, end) => {
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], [used, end]);
		expect(await look("org-two")).toMatchObject({ weekly: used, auto: "eligible" });
	});

	it("takes a weekly-only answer, keeping the 5h window it does not mention", async () => {
		const session = await capped();
		await session.answer(null, [0, WEEK_END]);
		expect(await look("org-two")).toEqual({ short: 70, weekly: 0, ageMin: 0, auto: "eligible" });
	});

	it("never reads a missing weekly field as zero, and never infers a weekly reset from the 5h one", async () => {
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], null);
		expect(await look("org-two")).toEqual({ short: 0, weekly: 99, ageMin: 0, auto: "weekly-floor" });
		const snap = findRateLimitSnapshot(await getAgentRateLimitsReport(), "claude", "org-two");
		expect(snap?.windows.find((window) => window.id === "seven_day")?.measuredAt, "still dated before the reset").toBe(T0);
	});

	it("shows nothing new until the next answer: a redraw after the reset is no measurement", async () => {
		const session = await capped();
		await session.render();
		expect(await look("org-two")).toEqual({ short: 70, weekly: 99, ageMin: 10, auto: "weekly-floor" });
	});

	it("leaves the other organization of the same email alone", async () => {
		const other = await open("org-one", "other");
		await other.answer([36, SHORT_END], [96, WEEK_END]);
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], [0, WEEK_END]);
		expect(await look("org-one")).toEqual({ short: 36, weekly: 96, ageMin: 10, auto: "weekly-floor" });
		expect(await look("org-two")).toMatchObject({ weekly: 0, auto: "eligible" });
	});
});

describe("other sessions of the same login", () => {
	it("cannot bring 99% back by replaying it, and their next answer counts", async () => {
		const idle = await open("org-two", "idle");
		await idle.answer([70, SHORT_END], [99, WEEK_END]);
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], [0, WEEK_END]);
		wait(5 * MIN);
		await idle.render();
		expect(await look("org-two")).toEqual({ short: 0, weekly: 0, ageMin: 5, auto: "eligible" });
		await idle.answer([4, NEW_SHORT_END], [2, WEEK_END]);
		expect(await look("org-two")).toEqual({ short: 4, weekly: 2, ageMin: 0, auto: "eligible" });
	});

	it("cannot reopen a full account by replaying an old zero (the guard of #2615)", async () => {
		const idle = await open("org-two", "idle");
		await idle.answer([0, SHORT_END], [0, WEEK_END]);
		wait(MIN);
		await capped();
		await idle.render();
		expect(await look("org-two")).toEqual({ short: 70, weekly: 99, ageMin: 10, auto: "weekly-floor" });
	});

	it("cannot reopen a full account with an old low number, even while its API time grows", async () => {
		const low = await open("org-two", "low");
		await low.answer([5, SHORT_END], [5, WEEK_END]);
		wait(MIN);
		await capped();
		await low.answer([5, SHORT_END], [5, WEEK_END]);
		expect(await look("org-two")).toMatchObject({ short: 70, weekly: 99, auto: "weekly-floor" });
	});

	it("does not hide real exhaustion after a reset", async () => {
		const idle = await open("org-two", "idle");
		await idle.answer([70, SHORT_END], [99, WEEK_END]);
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], [0, WEEK_END]);
		wait(30 * MIN);
		await session.answer([60, NEW_SHORT_END], [99, WEEK_END]);
		expect(await look("org-two"), "the session that saw the reset").toMatchObject({ short: 60, weekly: 99, auto: "weekly-floor" });
		wait(MIN);
		await idle.answer([61, NEW_SHORT_END], [100, WEEK_END]);
		expect(await look("org-two"), "a session that held 99%").toMatchObject({ short: 61, weekly: 100, auto: "weekly-floor" });
	});

	it("keeps an active account's age fresh while its numbers stand still", async () => {
		const session = await capped();
		await session.answer([70, SHORT_END], [99, WEEK_END]);
		expect(await look("org-two")).toMatchObject({ weekly: 99, ageMin: 0 });
	});

	it("orders a request that was in flight during the reset by its start", async () => {
		const slow = await open("org-two", "slow");
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], [0, WEEK_END]);
		wait(MIN);
		await slow.answer([70, SHORT_END], [99, WEEK_END], 5 * MIN);
		expect(await look("org-two")).toMatchObject({ short: 0, weekly: 0, auto: "eligible" });
	});

	it("keeps counting a busy session whose parallel requests add up to more than wall time", async () => {
		const session = await open("org-two", "busy");
		for (const weekly of [40, 41, 42]) {
			wait(2_000);
			await session.answer([20, SHORT_END], [weekly, WEEK_END], MIN);
			expect((await look("org-two")).weekly).toBe(weekly);
		}
	});

	it("does not trust a session first seen with numbers over a measured reset, until it answers", async () => {
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], [0, WEEK_END]);
		const unseen = new Session("org-two", "unseen");
		await unseen.answer([70, SHORT_END], [99, WEEK_END]);
		expect(await look("org-two")).toMatchObject({ short: 0, weekly: 0 });
		await unseen.answer([3, NEW_SHORT_END], [1, WEEK_END]);
		expect(await look("org-two")).toMatchObject({ short: 3, weekly: 1 });
	});

	it("ignores the older process of a resumed session", async () => {
		const older = await capped();
		const resumed = new Session("org-two", "main", 2_000);
		await resumed.render();
		await resumed.answer([0, NEW_SHORT_END], [0, WEEK_END]);
		await older.render();
		expect(await look("org-two")).toMatchObject({ short: 0, weekly: 0, auto: "eligible" });
	});
});

it("frees an account stuck by the previous version once a running session's weekly number moves", async () => {
	const dump = claudeDumpFilePath("org-two", RATE_LIMITS_DIR);
	mkdirSync(dirname(dump), { recursive: true });
	const window = (used: number, end: number) => ({ used_percentage: used, resets_at: end / 1000 });
	writeFileSync(dump, JSON.stringify({ capturedAt: T0 - HOUR, accountId: "org-two", payload: { rate_limits: { five_hour: window(0, SHORT_END), seven_day: window(99, WEEK_END) } } }));
	const running = new Session("org-two", "running");
	await running.answer([0, SHORT_END], [0, WEEK_END]);
	expect(await look("org-two"), "its first event alone proves nothing").toMatchObject({ weekly: 99 });
	wait(MIN);
	await running.answer([0, SHORT_END], [0, WEEK_END]);
	expect(await look("org-two"), "nor does an answer that changes no number").toMatchObject({ weekly: 99 });
	await running.answer([1, SHORT_END], [0, WEEK_END]);
	expect(await look("org-two"), "nor does a new 5h number for the weekly window").toMatchObject({ short: 1, weekly: 99, auto: "weekly-floor" });
	await running.answer([1, SHORT_END], [1, WEEK_END]);
	expect(await look("org-two")).toEqual({ short: 1, weekly: 1, ageMin: 0, auto: "eligible" });
});

describe("a session whose 5h number is new and whose weekly number is the one it already held", () => {
	it("does not bring 99% back after a reset", async () => {
		const old = await open("org-two", "old");
		await old.answer([70, SHORT_END], [99, WEEK_END]);
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], [0, WEEK_END]);
		wait(5 * MIN);
		await old.answer([3, NEW_SHORT_END], [99, WEEK_END]);
		expect(await look("org-two")).toEqual({ short: 3, weekly: 0, ageMin: 0, auto: "eligible" });
	});

	it("does not reopen a full account with an old zero", async () => {
		const old = await open("org-two", "old");
		await old.answer([5, SHORT_END], [0, WEEK_END]);
		wait(MIN);
		await capped();
		await old.answer([72, SHORT_END], [0, WEEK_END]);
		expect(await look("org-two")).toEqual({ short: 72, weekly: 99, ageMin: 0, auto: "weekly-floor" });
	});

	it("dates the weekly number again when the account shows the same one", async () => {
		const session = await capped();
		await session.answer([71, SHORT_END], [99, WEEK_END], 0);
		const snap = findRateLimitSnapshot(await getAgentRateLimitsReport(), "claude", "org-two");
		expect(snap?.windows.map((window) => window.measuredAt)).toEqual([Date.now(), Date.now()]);
	});

	// The accepted price. These events are byte for byte the first two above, so the account keeps its
	// last proven weekly number even when the repeated one is a real new measurement.
	it("trade-off: a real zero equal to the held one clears 99% only once it moves, or from a new session", async () => {
		const held = await open("org-two", "held");
		await held.answer([5, SHORT_END], [0, WEEK_END]);
		wait(MIN);
		await capped();
		await held.answer([1, NEW_SHORT_END], [0, WEEK_END]);
		expect(await look("org-two")).toMatchObject({ short: 1, weekly: 99, auto: "weekly-floor" });
		wait(MIN);
		const fresh = await open("org-two", "fresh");
		await fresh.answer([1, NEW_SHORT_END], [0, WEEK_END]);
		expect(await look("org-two"), "a new session's first answer").toEqual({ short: 1, weekly: 0, ageMin: 0, auto: "eligible" });
	});

	it("trade-off: usage back at exactly the held 99% stays unseen until it moves", async () => {
		const held = await open("org-two", "held");
		await held.answer([70, SHORT_END], [99, WEEK_END]);
		const session = await capped();
		await session.answer([0, NEW_SHORT_END], [0, WEEK_END]);
		wait(30 * MIN);
		await held.answer([60, NEW_SHORT_END], [99, WEEK_END]);
		expect(await look("org-two")).toMatchObject({ short: 60, weekly: 0, auto: "eligible" });
		await held.answer([61, NEW_SHORT_END], [100, WEEK_END]);
		expect(await look("org-two")).toMatchObject({ short: 61, weekly: 100, auto: "weekly-floor" });
	});
});

it("frees an account stuck by the previous version with one answer of a new session", async () => {
	const dump = claudeDumpFilePath("org-two", RATE_LIMITS_DIR);
	mkdirSync(dirname(dump), { recursive: true });
	const stuck = { seven_day: { used_percentage: 99, resets_at: WEEK_END / 1000 } };
	writeFileSync(dump, JSON.stringify({ capturedAt: T0 - HOUR, accountId: "org-two", payload: { rate_limits: stuck } }));
	const session = await open("org-two", "new");
	await session.answer([1, SHORT_END], [1, WEEK_END]);
	expect(await look("org-two")).toEqual({ short: 1, weekly: 1, ageMin: 0, auto: "eligible" });
});
