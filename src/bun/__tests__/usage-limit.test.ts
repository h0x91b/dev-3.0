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

it.each([
	["2am (UTC)", "2026-12-31T23:00Z", "2027-01-01T02:00Z"],
	["3:40am (Europe/London)", "2026-03-28T23:00Z", "2026-03-29T02:40Z"],
	["Oct 25 at 4pm (America/Toronto)", "2026-10-24T10:00Z", "2026-10-25T20:00Z"],
])("reads Claude's reset at %s", (suffix, current, expected) => {
	const message = "You've hit your weekly limit · resets " + suffix;
	expect(claudeUsageLimit(message, new Date(current))).toEqual({ resetsAt: Date.parse(expected) });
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
