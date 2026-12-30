import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { HarnessAwayEntry, HarnessAwayList } from "../../../shared/harness-away";
import { I18nProvider } from "../../i18n";
import { useAwayTab } from "../away";

const { request, present } = vi.hoisted(() => ({ request: { seeHarnessAway: vi.fn(), getHarnessAway: vi.fn() }, present: { now: true } }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
vi.mock("../present", () => ({ userPresent: () => present.now }));

const news = (id: string, minutesAgo = 0): HarnessAwayEntry => ({ id, kind: "bad", text: id, at: new Date(Date.now() - minutesAgo * 60_000).toISOString() });
const list = (...unseen: HarnessAwayEntry[]): HarnessAwayList => ({ unseen, unseenCount: unseen.length, total: unseen.length });
const tab = (away?: HarnessAwayList) => renderHook((props: { away?: HarnessAwayList }) => useAwayTab({ list: "news", projectId: "p", taskId: "t", ready: true, onScreen: true, away: props.away }), { initialProps: { away }, wrapper: I18nProvider });
const ids = () => request.seeHarnessAway.mock.calls.map(([params]) => params.ids);

beforeEach(() => {
	request.seeHarnessAway.mockReset().mockResolvedValue({ ok: true });
	present.now = true;
});

it("marks only what comes in front of the user, never what waited or came while nobody was there", () => {
	const view = tab(list(news("waited", 90)));
	expect(ids()).toEqual([]);
	view.rerender({ away: list(news("watched"), news("waited", 90)) });
	expect(ids()).toEqual([["watched"]]);
	expect(view.result.current.count).toBe(1);
	// The window slept: this came long before it was read here.
	view.rerender({ away: list(news("slept", 30), news("waited", 90)) });
	present.now = false;
	view.rerender({ away: list(news("away"), news("slept", 30), news("waited", 90)) });
	expect(ids()).toEqual([["watched"]]);
	expect(view.result.current.unseen.map((entry) => entry.id)).toEqual(["away", "slept", "waited"]);
});

it("marks exactly what the opened list shows, nothing of the other list, and keeps it on screen as new", async () => {
	request.getHarnessAway.mockResolvedValue({ entries: [{ id: "decision", kind: "decided", at: new Date().toISOString() } as HarnessAwayEntry, news("b"), news("a", 5), { ...news("old", 90), seen: true }] });
	const view = tab(list(news("a", 5)));
	act(() => view.result.current.onOpen(true));
	await waitFor(() => expect(ids()).toEqual([["b", "a"]]));
	view.rerender({ away: list() });
	expect(view.result.current.opened?.fresh.map((entry) => entry.id)).toEqual(["b", "a"]);
	// Seen as it comes, so the open list has to show it.
	view.rerender({ away: list(news("now")) });
	expect(ids()).toEqual([["b", "a"], ["now"]]);
	expect(view.result.current.opened?.fresh.map((entry) => entry.id)).toEqual(["now", "b", "a"]);
	act(() => view.result.current.onOpen(false));
	expect(view.result.current.opened).toBeNull();
});
