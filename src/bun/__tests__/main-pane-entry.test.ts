import { describe, expect, it } from "vitest";
import { mainPaneEntry, withMainPane } from "../../shared/main-pane-entry";

type Entry = { main?: boolean; id?: string; paneId?: string | null };

describe("mainPaneEntry", () => {
	it("is the entry flagged `main: true`, wherever it stands", () => {
		const main = { main: true, id: "m" };
		expect(mainPaneEntry<Entry>([{ main: false, id: "x" }, main])).toBe(main);
	});

	it("is index 0 when that entry carries no `main` key (data saved before the flag), whatever the later entries say", () => {
		const first = { id: "a" };
		expect(mainPaneEntry<Entry>([first, { id: "b" }])).toBe(first);
		expect(mainPaneEntry<Entry>([first, { main: false, id: "b" }])).toBe(first);
		expect(mainPaneEntry<Entry>([])).toBeUndefined();
	});

	it("is nobody when index 0 is an extra marked `main: false` and no entry is flagged", () => {
		expect(mainPaneEntry<Entry>([{ main: false, id: "x" }, { id: "legacy" }])).toBeUndefined();
	});

	it("never promotes an entry marked `main: false`", () => {
		expect(mainPaneEntry<Entry>([{ main: false }])).toBeUndefined();
	});
});

describe("withMainPane", () => {
	it("moves the chosen pane to index 0 as the only main, keeping the others in order", () => {
		const panes: Entry[] = [{ main: true, paneId: "%1" }, { main: false, paneId: "%2" }, { main: false, paneId: "%3" }];
		const next = withMainPane(panes, "%3");
		expect(next?.map((pane) => [pane.paneId, pane.main])).toEqual([["%3", true], ["%1", false], ["%2", false]]);
		expect(mainPaneEntry(next ?? [])?.paneId).toBe("%3");
	});

	it("demotes an unflagged legacy main, so it can never win the index-0 fallback again", () => {
		const next = withMainPane<Entry>([{ paneId: "%1" }, { main: false, paneId: "%2" }], "%2");
		expect(next?.map((pane) => pane.main)).toEqual([true, false]);
	});

	it("is null when no entry has the pane id", () => {
		expect(withMainPane<Entry>([{ main: true, paneId: "%1" }], "%9")).toBeNull();
	});
});
