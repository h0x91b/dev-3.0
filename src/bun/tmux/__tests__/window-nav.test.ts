import { describe, expect, it } from "vitest";
import { windowLabel } from "../window-nav";

describe("windowLabel", () => {
	it.each([
		["a title something set", "Fix auth", "Fix auth"],
		["the short host name", "mac", "zsh"],
		["the full host name", "mac.local", "zsh"],
		["a title that only starts with the host name", "mac.local is down", "mac.local is down"],
	])("names a window by %s", (_case, title, label) => {
		expect(windowLabel({ title, hostShort: "mac", name: "zsh" })).toBe(label);
	});
});
