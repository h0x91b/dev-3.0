import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { TaskPriority } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { DecisionDock } from "../DecisionDock";

vi.mock("../../rpc", () => ({ api: { request: {} }, isElectrobun: false }));

let news = false;
const onOpen = vi.fn();
const away = { key: "away" as const, label: "While you were away", count: 2, card: <p>the news</p>, onOpen };
const dock = (...questions: [string, TaskPriority][]) => (
	<I18nProvider>
		<DecisionDock taskId="t" asides={news ? [away] : []} decisions={questions.map(([key, priority]) => ({ key, label: key, priority, card: <p>{key} card</p> }))} onEmpty={() => {}} />
	</I18nProvider>
);
const tabs = () => screen.getAllByRole("tab").map((tab) => tab.textContent);
const front = () => screen.getByRole("tab", { selected: true }).textContent;

it("moves no tab under the pointer when a more serious question arrives, and takes it next", () => {
	const view = render(dock(["a", "P3"], ["b", "P3"]));
	fireEvent.pointerEnter(screen.getByTestId("harness-decision-dock"));
	view.rerender(dock(["urgent", "P1"], ["a", "P3"], ["b", "P3"]));
	expect(tabs()).toEqual(["P3a", "P3b", "P1urgent"]);
	expect(front()).toBe("P3a");
	// The user answered "a" with the pointer still there: the order given is back.
	view.rerender(dock(["urgent", "P1"], ["b", "P3"]));
	expect(tabs()).toEqual(["P1urgent", "P3b"]);
	expect(front()).toBe("P1urgent");
});

it("never opens the news by itself, not even once nothing waits: opening it is what marks it seen", () => {
	news = true;
	const view = render(dock(["a", "P3"]));
	view.rerender(dock());
	expect(screen.queryByText("the news")).not.toBeVisible();
	expect(onOpen).not.toHaveBeenCalled();
	fireEvent.click(screen.getByTestId("away-chip"));
	expect(onOpen).toHaveBeenLastCalledWith(true);
	expect(screen.getByText("the news")).toBeVisible();
	// A question comes, and the user leaves the window and is back: what they read stays open.
	view.rerender(dock(["b", "P1"]));
	window.dispatchEvent(new Event("focus"));
	expect(screen.getByText("the news")).toBeVisible();
	// Closed, the question they were asked is back in front.
	fireEvent.click(screen.getByRole("button", { name: "While you were away, 2 new" }));
	expect(screen.getByText("the news")).not.toBeVisible();
	expect(screen.getByText("b card")).toBeVisible();
	news = false;
});
