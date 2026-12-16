import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../rpc", () => ({ api: { request: { getUnsavedWork: vi.fn() } } }));

import { ConfirmHost } from "../confirm";
import { I18nProvider } from "../i18n";
import CompletionOfferDialogHost from "../components/CompletionOfferDialogHost";
import { _resetCompletionOffersForTests, offerAsksInDialog, offerCompletion, useCompletionOffers, type CompletionOfferAnswer } from "../completion-offers";

let offersNow: ReturnType<typeof useCompletionOffers> = [];
function OffersProbe() {
	offersNow = useCompletionOffers();
	return null;
}

function renderApp(onOpenTask = vi.fn()) {
	render(
		<I18nProvider>
			<ConfirmHost />
			<CompletionOfferDialogHost ready onOpenTask={onOpenTask} />
			<OffersProbe />
		</I18nProvider>,
	);
	return onOpenTask;
}

async function askFrom(count: number): Promise<Promise<CompletionOfferAnswer | null>[]> {
	const answers: Promise<CompletionOfferAnswer | null>[] = [];
	await act(async () => {
		for (let n = 1; n <= count; n++) {
			answers.push(offerCompletion({ taskId: `t${n}`, projectId: "p1", kind: "agent", dialogInfo: { title: `Task ${n}`, seqLabel: String(n) } }));
		}
	});
	// The host waits for ConfirmHost before it asks.
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
	return answers;
}

afterEach(() => {
	_resetCompletionOffersForTests();
});

describe("completion asks from several tasks", () => {
	it("share one dialog, and each answer reaches its own task exactly once", async () => {
		renderApp();
		const answers = await askFrom(3);
		expect(screen.getAllByRole("dialog")).toHaveLength(1);
		expect(screen.getByTestId("confirm-stack-pager")).toHaveTextContent("1 of 3");

		await act(async () => { screen.getByRole("button", { name: "Keep session" }).click(); });
		await expect(answers[0]).resolves.toBe(false);
		expect(screen.getByText("Task 2")).toBeInTheDocument();
		expect(screen.getByTestId("confirm-stack-pager")).toHaveTextContent("1 of 2");
		expect(offersNow.map((o) => o.taskId)).toEqual(["t2", "t3"]);
	});

	it("opening one task from the stack leaves its ask unanswered on the task and keeps the others waiting", async () => {
		const onOpenTask = renderApp();
		const answers = await askFrom(3);
		let settled = 0;
		for (const answer of answers) void answer.then(() => { settled++; });

		await act(async () => { screen.getByRole("button", { name: /Task 1/ }).click(); });
		expect(onOpenTask).toHaveBeenCalledWith("t1", "p1");
		await act(async () => { await Promise.resolve(); });
		expect(settled).toBe(0);
		const t1 = offersNow.find((o) => o.taskId === "t1")!;
		expect(offerAsksInDialog(t1)).toBe(false);
		expect(offersNow.filter((o) => offerAsksInDialog(o)).map((o) => o.taskId)).toEqual(["t2", "t3"]);
	});
});
