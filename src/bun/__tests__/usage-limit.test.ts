import { expect, it, vi } from "vitest";
import { claudeUsageLimit, codexUsageLimit } from "../usage-limit";

const warn = vi.hoisted(() => vi.fn());
vi.mock("../logger", () => ({ createLogger: () => ({ warn }) }));

const now = new Date(2026, 11, 16, 10);
const codex = "You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again";

it("reads the complete Codex 0.178 retry suffix, including a different day", () => {
	expect(codexUsageLimit(codex + " at 3:40 PM.\nMore details", now)).toEqual({ resetsAt: new Date(2026, 11, 16, 15, 40).getTime() });
	expect(codexUsageLimit(codex + " at 3:40 AM.", now)).toEqual({});
	expect(codexUsageLimit(codex + " at Dec 21st, 2026 12:05 AM.", now)).toEqual({ resetsAt: new Date(2026, 11, 21, 0, 5).getTime() });
	expect(codexUsageLimit(codex + " later.", now)).toEqual({});
	expect(codexUsageLimit("You've hit your usage limit for GPT. Switch to another model now, or try again later.", now)).toEqual({});
});

it("reads Claude's reset before the usage credits instructions", () => {
	const message = "You've hit your session limit · resets 3:40pm (Asia/Jerusalem)\n/usage-credits to request more usage from your admin.";
	expect(claudeUsageLimit(message, new Date("2026-12-16T10:00Z"))).toEqual({ resetsAt: Date.parse("2026-12-16T13:40Z") });
});

it.each([
	["12am (Asia/Tokyo)", "2026-12-31T14:00Z", "2026-12-31T15:00Z"],
	["2am (UTC)", "2026-12-31T23:00Z", "2027-01-01T02:00Z"],
	["3:40am (UTC)", "2026-12-16T23:00Z", "2026-12-17T03:40Z"],
	["4am (UTC)", "2026-12-16T23:00Z", "2026-12-17T04:00Z"],
	["3:40am (Europe/London)", "2026-03-28T23:00Z", "2026-03-29T02:40Z"],
	["Oct 25 at 4pm (America/Toronto)", "2026-10-24T10:00Z", "2026-10-25T20:00Z"],
	["Jul 31, 2am (UTC)", "2026-07-30T10:00Z", "2026-07-31T02:00Z"],
	["Jan 1 at 2:30am (America/Toronto)", "2027-01-01T04:30Z", "2027-01-01T07:30Z"],
])("reads Claude's reset at %s", (suffix, current, expected) => {
	const message = "You've hit your weekly limit · resets " + suffix;
	expect(claudeUsageLimit(message, new Date(current))).toEqual({ resetsAt: Date.parse(expected) });
});

it.each(["Nov 31 at 2am", "Jul 31, 2am", "Oct 25 at 8am"])("ignores impossible or past Claude resets at %s", (suffix) => {
	const message = "You've hit your weekly limit · resets " + suffix + " (UTC)";
	expect(claudeUsageLimit(message, new Date("2026-10-25T10:00Z"))).toEqual({});
});

it.each([
	["7pm (UTC)", "2026-12-16T19:35Z"],
	["2am (UTC)", "2026-12-16T10:00Z"],
	["3:40am (Europe/London)", "2026-10-24T22:00Z"],
])("does not roll %s beyond the five-hour session window", (suffix, current) => {
	expect(claudeUsageLimit("You've hit your session limit · resets " + suffix, new Date(current))).toEqual({});
});

it("recognizes extra usage only with an explicit reset", () => {
	const message = "You're out of extra usage";
	const current = new Date("2026-10-25T10:00Z");
	expect(claudeUsageLimit(message, current)).toBeUndefined();
	expect(claudeUsageLimit(message + " · resets 6:40pm (America/New_York)", current))
		.toEqual({ resetsAt: Date.parse("2026-10-25T22:40Z") });
});

it("keeps the extra usage marker and logs only the failure category for an unknown format", () => {
	warn.mockClear();
	expect(claudeUsageLimit("You're out of extra usage · resets private details", now)).toEqual({});
	expect(warn.mock.calls).toEqual([["Unrecognized usage reset format", { agent: "claude" }]]);
});

it("respects Claude's timezone and never guesses a missing or invalid reset", () => {
	const message = "You've hit your session limit · resets 3:40pm";
	expect(claudeUsageLimit(message + " (Asia/Jerusalem)", new Date("2026-12-16T10:00Z"))).toEqual({ resetsAt: Date.parse("2026-12-16T13:40Z") });
	expect(claudeUsageLimit(message + " (unknown)", now)).toEqual({});
	expect(claudeUsageLimit("You’ve hit your weekly limit", now)).toEqual({});
});

it("ignores account warnings, billing and request throttling", () => {
	expect(claudeUsageLimit("You're close to your session limit")).toBeUndefined();
	expect(claudeUsageLimit("API Error: 429 Too Many Requests")).toBeUndefined();
	expect(codexUsageLimit("Quota exceeded. Check your plan and billing details.")).toBeUndefined();
	expect(codexUsageLimit("Rate limit exceeded")).toBeUndefined();
});
