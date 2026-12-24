import { beforeEach, describe, expect, it } from "vitest";
import type { HarnessSignIn } from "../../../shared/harness-accounts";
import type { HarnessModelOption } from "../../../shared/harness-conversation";
import type { HarnessUsageReading } from "../../../shared/harness-usage";
import { _setHarnessAutoDeps, noteHarnessAccountRefused, pickHarnessAutoAccount, previewHarnessAutoAccount, releaseHarnessAutoReservation } from "../auto-account";
import { _resetUsageReadings } from "../usage-readings";

const NOW = Date.UTC(2026, 11, 23, 12);
const HOUR = 3_600_000;
const OPUS: HarnessModelOption = { provider: "anthropic", id: "claude-opus-5-6", name: "Opus", thinkingLevels: ["off", "low", "high"] };
const SUBSCRIPTION: HarnessSignIn = { provider: "anthropic", type: "oauth" };

interface Setup { signIns?: HarnessSignIn[]; models?: HarnessModelOption[] | "fails"; used?: number; weekly?: number; age?: number; reset?: number }

/** Accounts by id; `used` is the five-hour window's percent, absent for no reading. */
function setup(accounts: Record<string, Setup>): void {
	_setHarnessAutoDeps({
		now: () => NOW,
		accounts: async () => ({ accounts: Object.entries(accounts).map(([id, { signIns }]) => ({ id, label: "Same name", email: null, signedIn: true, signIns: signIns ?? [SUBSCRIPTION] })) }),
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

	it("leaves out an account that does not list the model, its effort or its images", async () => {
		setup({ a: { used: 10, models: [] }, b: { used: 50 } });
		expect(await pick()).toMatchObject({ ok: true, accountId: "b", basis: "only" });
		expect(await pick({ thinkingLevel: "max" })).toMatchObject({ ok: false, why: "no-account" });
		expect(await pick({ needsImages: true })).toMatchObject({ ok: false, why: "no-account" });
	});

	it("does not take a list it could not read for one without the model", async () => {
		setup({ a: { models: "fails" } });
		expect(await pick()).toMatchObject({ ok: false, why: "unread-models" });
	});
});

describe("one compatible subscription", () => {
	it("runs without a reading, and says it was the only one", async () => {
		setup({ a: {} });
		expect(await pick()).toMatchObject({ ok: true, accountId: "a", basis: "only", reason: { code: "only", short: null } });
	});

	it("is refused once it is known to be spent, with the reset, however old the reading", async () => {
		setup({ a: { used: 100, age: 9 * HOUR } });
		expect(await pick()).toMatchObject({ ok: false, why: "limits", earliestResetAt: NOW + HOUR });
	});
});

describe("several compatible subscriptions", () => {
	it("takes the one with the most room", async () => {
		setup({ a: { used: 70 }, b: { used: 20 }, c: { used: 45 } });
		expect(await pick()).toMatchObject({ ok: true, accountId: "b", basis: "usage" });
	});

	it("never takes unknown usage for room, even beside a nearly full account", async () => {
		setup({ a: { used: 88 }, b: {} });
		expect(await pick()).toMatchObject({ ok: true, accountId: "a" });
		expect((await preview()).accounts).toMatchObject([{ accountId: "a", state: "room" }, { accountId: "b", state: "unread", windows: [] }]);
	});

	it("refuses to guess when no reading is fresh", async () => {
		setup({ a: {}, b: { used: 10, age: 6 * HOUR } });
		expect(await pick()).toMatchObject({ ok: false, why: "no-reading", earliestResetAt: null });
	});

	it("does not call a window that has reset since an empty one", async () => {
		setup({ a: { used: 95, reset: -1 }, b: { used: 10, reset: -1 } });
		expect(await pick()).toMatchObject({ ok: false, why: "no-reading" });
	});

	it("names the earliest reset when every one is full", async () => {
		setup({ a: { used: 100, reset: 2 * HOUR }, b: { used: 97, reset: HOUR } });
		expect(await pick()).toMatchObject({ ok: false, why: "limits", earliestResetAt: NOW + HOUR });
	});

	it("leaves an account whose week is spent, though its five hours are free", async () => {
		setup({ a: { used: 5, weekly: 99 }, b: { used: 60, weekly: 40 } });
		expect(await pick()).toMatchObject({ ok: true, accountId: "b" });
	});

	it("skips one its provider just refused", async () => {
		setup({ a: { used: 10 }, b: { used: 60 } });
		noteHarnessAccountRefused("a", "anthropic", NOW + HOUR, { at: NOW });
		expect(await pick()).toMatchObject({ ok: true, accountId: "b" });
	});
});

describe("launches that start together", () => {
	it("spread over accounts with equal room, and a tie goes to the first", async () => {
		setup({ a: { used: 10 }, b: { used: 10 } });
		const picks = await Promise.all([pick(), pick(), pick(), pick()]);
		expect(picks.map((result) => result.ok && result.accountId)).toEqual(["a", "b", "a", "b"]);
	});

	it("give back what a launch that failed had reserved", async () => {
		setup({ a: { used: 10 }, b: { used: 10 } });
		await pick({ reservationKey: "failed" });
		releaseHarnessAutoReservation("failed");
		expect(await pick()).toMatchObject({ accountId: "a" });
	});

	it("are not moved by a preview", async () => {
		setup({ a: { used: 10 }, b: { used: 10 } });
		await preview();
		await preview();
		expect(await pick()).toMatchObject({ accountId: "a" });
	});
});
