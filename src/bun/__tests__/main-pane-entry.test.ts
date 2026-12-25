import { describe, expect, it } from "vitest";
import { mainPaneEntry, withSoleAgentAsMain } from "../../shared/main-pane-entry";

type Entry = { main?: boolean; id?: string; paneId?: string | null };

describe("mainPaneEntry", () => {
	it("is index 0 when that entry carries no `main` key (data saved before the flag), whatever the later entries say", () => {
		const first = { id: "a" };
		expect(mainPaneEntry<Entry>([first, { id: "b" }])).toBe(first);
		expect(mainPaneEntry<Entry>([first, { main: false, id: "b" }])).toBe(first);
		expect(mainPaneEntry<Entry>([])).toBeUndefined();
	});

	it("never promotes an entry marked `main: false`", () => {
		expect(mainPaneEntry<Entry>([{ main: false }])).toBeUndefined();
	});
});

type Saved = Entry & { paneId?: string | null; parked?: boolean; hunter?: boolean; columnAgent?: boolean };

describe("withSoleAgentAsMain", () => {
	it("promotes nobody when two or more agents are left: which one is the task's own cannot be told", () => {
		const extras: Saved[] = [{ main: false, id: "x", paneId: "%2" }, { main: false, id: "y", paneId: "%3" }];
		expect(withSoleAgentAsMain(extras)).toEqual(extras);
	});

	it("never promotes an entry with no pane yet: a message to it would fall back to the oldest live pane", () => {
		const paneless: Saved[] = [{ main: false, id: "x", paneId: null }, { main: false, hunter: true, paneId: "%2" }];
		expect(withSoleAgentAsMain(paneless)).toEqual(paneless);
	});
});
