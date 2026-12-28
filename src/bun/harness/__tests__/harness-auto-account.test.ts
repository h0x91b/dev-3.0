import { beforeEach, describe, expect, it } from "vitest";
import type { HarnessSignIn } from "../../../shared/harness-accounts";
import type { HarnessModelOption } from "../../../shared/harness-conversation";
import type { RoutableAccount } from "../../../shared/account-routing";
import type { HarnessUsageReading } from "../../../shared/harness-usage";
import { selectAutoAccount } from "../../auto-selector";
import { _setHarnessAutoDeps, pickHarnessAutoAccount, previewHarnessAutoAccount, releaseHarnessAutoReservation } from "../auto-account";
import { _resetUsageReadings } from "../usage-readings";

const NOW = Date.UTC(2026, 11, 23, 12);
const HOUR = 3_600_000;
const OPUS: HarnessModelOption = { provider: "anthropic", id: "claude-opus-5-6", name: "Opus", thinkingLevels: ["off", "low", "high"] };
const SUBSCRIPTION: HarnessSignIn = { provider: "anthropic", type: "oauth" };

interface Setup { signIns?: HarnessSignIn[]; models?: HarnessModelOption[] | "fails"; used?: number; weekly?: number; age?: number; reset?: number; subscription?: string }

/** Accounts by id; `used` is the five-hour window's percent, absent for no reading. */
function setup(accounts: Record<string, Setup>, excluded: string[] = []): void {
	_setHarnessAutoDeps({
		now: () => NOW,
		subscription: (id) => accounts[id].subscription ?? null,
		excluded: async () => new Set(excluded),
		accounts: async () => ({ accounts: Object.entries(accounts).map(([id, { signIns }]) => ({ id, label: "Same name", signedIn: true, signIns: signIns ?? [SUBSCRIPTION] })) }),
		models: async (id) => {
			const { models = [OPUS] } = accounts[id];
			if (models === "fails") throw new Error("no list");
			return models;
		},
		reading: (id): HarnessUsageReading | null => {
			const { used, weekly, age = 60_000, reset = HOUR } = accounts[id];
			if (used === undefined) return null;
			return {
				capturedAt: NOW - age,
				windows: [
					{ id: "five_hour", usedPercent: used, resetsAt: NOW + reset, windowMinutes: 300 },
					...(weekly === undefined ? [] : [{ id: "seven_day", usedPercent: weekly, resetsAt: NOW + 72 * HOUR, windowMinutes: 10_080 }]),
				],
			};
		},
	});
}

let keys = 0;
const pick = (over: object = {}) => pickHarnessAutoAccount({ model: { provider: "anthropic", id: OPUS.id }, reservationKey: `k${++keys}`, ...over });
const preview = () => previewHarnessAutoAccount({ model: { provider: "anthropic", id: OPUS.id } });

beforeEach(() => _resetUsageReadings());

describe("who Auto may choose", () => {
	it("takes only a subscription of the model's own provider, never an API key", async () => {
		setup({ key: { signIns: [{ provider: "anthropic", type: "api_key" }], used: 0 }, gpt: { signIns: [{ provider: "openai", type: "oauth" }], used: 0 } });
		expect(await pick()).toMatchObject({ ok: false, why: "no-account" });
	});
});

describe("one compatible subscription", () => {
	it("is refused once it is known to be spent, with the reset, however old the reading", async () => {
		setup({ a: { used: 100, age: 9 * HOUR } });
		expect(await pick()).toMatchObject({ ok: false, why: "limits", earliestResetAt: NOW + HOUR });
	});
});

describe("several compatible subscriptions", () => {
	it("never takes unknown usage for room, even beside a nearly full account", async () => {
		setup({ a: { used: 88 }, b: {} });
		expect(await pick()).toMatchObject({ ok: true, accountId: "a" });
		expect((await preview()).accounts).toMatchObject([{ accountId: "a", state: "room" }, { accountId: "b", state: "unread", windows: [] }]);
	});
});

describe("launches that start together", () => {
	it("give back what a launch that failed had reserved", async () => {
		setup({ a: { used: 10 }, b: { used: 10 } });
		await pick({ reservationKey: "failed" });
		releaseHarnessAutoReservation("failed");
		expect(await pick()).toMatchObject({ accountId: "a" });
	});
});

describe("one Auto for chats and terminals", () => {
	const terminal = (key: string, used: number): RoutableAccount => ({
		id: `terminal-${key}`, label: key, metered: false, excluded: false, dedupeKey: key,
		snapshot: { source: "claude", capturedAt: NOW, windows: [{ id: "five_hour", usedPercent: used, resetsAt: NOW + HOUR, windowMinutes: 300 }], creditsBalance: null, monthlyCredits: null, planType: null },
	});

	it("counts a chat's start against the terminal login of the same subscription, until it is given back", async () => {
		setup({ a: { used: 10, subscription: "north" }, b: { used: 14, subscription: "south" } });
		expect(await pick({ reservationKey: "chat" })).toMatchObject({ accountId: "a" });
		const launch = () => selectAutoAccount({ scope: "claude", accounts: [terminal("north", 10), terminal("south", 14)], now: NOW, reserveAs: null }).accountId;
		expect(launch()).toBe("terminal-south");
		releaseHarnessAutoReservation("chat");
		expect(launch()).toBe("terminal-north");
	});

	it("keeps a chat off a subscription the user excluded, and says so when none is left", async () => {
		setup({ a: { used: 5, subscription: "north" }, b: { used: 50, subscription: "south" } }, ["north"]);
		expect(await pick()).toMatchObject({ ok: true, accountId: "b" });
		setup({ a: { used: 5, subscription: "north" } }, ["north"]);
		expect(await pick()).toMatchObject({ ok: false, why: "excluded" });
	});
});
