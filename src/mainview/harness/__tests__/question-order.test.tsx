import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { TaskPriority } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { DecisionDock } from "../DecisionDock";

vi.mock("../../rpc", () => ({ api: { request: {} }, isElectrobun: false }));

const dock = (...questions: [string, TaskPriority][]) => (
	<I18nProvider>
		<DecisionDock taskId="t" decisions={questions.map(([key, priority]) => ({ key, label: key, priority, card: <p>{key} card</p> }))} onEmpty={() => {}} />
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
