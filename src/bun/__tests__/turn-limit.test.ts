import { expect, it } from "vitest";
import { turnUsageLimit } from "../turn-limit";

const now = new Date(2026, 11, 16, 10);
const codex = "You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again";

it("reads the complete Codex 0.178 retry suffix, including a different day", () => {
	expect(turnUsageLimit("codex", codex + " at 3:40 PM.", now)).toEqual({ resetsAt: new Date(2026, 11, 16, 15, 40).getTime() });
	expect(turnUsageLimit("codex", codex + " at Dec 21st, 2026 12:05 AM.", now)).toEqual({ resetsAt: new Date(2026, 11, 21, 0, 5).getTime() });
	expect(turnUsageLimit("codex", codex + " later.", now)).toEqual({});
	expect(turnUsageLimit("codex", "You've hit your usage limit for GPT. Switch to another model now, or try again later.", now)).toEqual({});
});

it("respects Claude's timezone and never guesses a missing or invalid reset", () => {
	const message = "You've hit your session limit · resets 3:40pm";
	expect(turnUsageLimit("claude", message + " (Asia/Jerusalem)", new Date("2026-12-16T10:00Z"))).toEqual({ resetsAt: Date.parse("2026-12-16T13:40Z") });
	expect(turnUsageLimit("claude", message + " (unknown)", now)).toEqual({});
	expect(turnUsageLimit("claude", "You’ve hit your weekly limit", now)).toEqual({});
});

it("ignores account warnings, billing and request throttling", () => {
	expect(turnUsageLimit("claude", "You're close to your session limit")).toBeUndefined();
	expect(turnUsageLimit("claude", "API Error: 429 Too Many Requests")).toBeUndefined();
	expect(turnUsageLimit("codex", "Quota exceeded. Check your plan and billing details.")).toBeUndefined();
	expect(turnUsageLimit("codex", "Rate limit exceeded")).toBeUndefined();
});
