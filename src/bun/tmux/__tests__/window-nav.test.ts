import { describe, expect, it } from "vitest";
import { buildWindowEntries, windowLabel } from "../window-nav";

describe("windowLabel", () => {
	it.each([
		["a title something set", "Fix auth", "Fix auth"],
		["the short host name", "mac", "zsh"],
		["the full host name", "mac.local", "zsh"],
		["a dotted title that only shares the short host name", "mac.build", "mac.build"],
		["a title that only starts with the host name", "mac.local is down", "mac.local is down"],
	])("names a window by %s", (_case, title, label) => {
		expect(windowLabel({ title, hostShort: "mac", host: "mac.local", name: "zsh" })).toBe(label);
	});
});

describe("buildWindowEntries", () => {
	it("lists an untagged pane: an agent launched through the setup wrapper has no agent tag", () => {
		const row = { windowId: "@1", index: 1, active: true, panes: 1, activity: 0, bell: false, hostShort: "mac", host: "mac.local", name: "zsh", customName: "", layout: "", title: "" };
		const pane = { windowId: "@1", windowActive: true, paneId: "%3", agent: false };
		expect(buildWindowEntries([row], [pane], null)).toMatchObject([{ windowId: "@1", home: false, paneIds: ["%3"] }]);
	});
});
