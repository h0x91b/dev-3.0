import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../rpc", () => ({
	api: {
		request: {
			getUnsavedWork: vi.fn(),
			previewTaskPrRef: vi.fn(() => Promise.resolve(null)),
		},
	},
}));
vi.mock("../task-ref-open", () => ({ openTaskBySeq: vi.fn(() => Promise.resolve(true)) }));
vi.mock("../task-sounds", () => ({ startCompletionSoundBatch: vi.fn() }));

import { ConfirmHost } from "../confirm";
import { I18nProvider } from "../i18n";
import CompletionOfferDialogHost, { _setMergeSettleMsForTests } from "../components/CompletionOfferDialogHost";
import { MERGE_BATCH_ARM_MS } from "../components/MergeCompletionBatchModal";
import { _resetCompletionOffersForTests, offerCompletion, type CompletionOfferAnswer } from "../completion-offers";
import { startCompletionSoundBatch } from "../task-sounds";
import { clearTaskPrRefPreviewCache } from "../task-ref-preview";
import { UNSOLICITED_DIALOG_QUIET_MS } from "../utils/dialog-keyboard-guard";
import { holdUnsolicitedDialogsForViewer } from "../unsolicited-dialog-turn";

function renderApp() {
	render(
		<I18nProvider>
			<ConfirmHost />
			<CompletionOfferDialogHost ready onOpenTask={vi.fn()} />
		</I18nProvider>,
	);
}

const PROJECTS: Record<string, string> = { p1: "dev-3.0", p2: "homebrew-dev3" };

function merge(n: number, projectId = "p1", extra: { asksAtOnce?: boolean } = {}): Promise<CompletionOfferAnswer | null> {
	return offerCompletion({
		...extra,
		taskId: `t${n}`,
		projectId,
		kind: "merge",
		branchName: `feat/dev3-task-${n}`,
		dialogInfo: {
			title: `Task ${n}`,
			body: `Result of task ${n}`,
			seqLabel: String(100 + n),
			projectId,
			projectName: PROJECTS[projectId],
			taskId: `t${n}`,
			priority: "P2",
			labels: [{ id: `l${n}`, name: `Label ${n}`, color: "#22c55e" }],
		},
	});
}

/** The host waits for ConfirmHost before a single dialog asks. */
async function flush() {
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

/** Clicks the list's buttons only after it armed: a click right after it appeared is dropped. */
async function armed() {
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, MERGE_BATCH_ARM_MS + 20)); });
}

async function pending(answer: Promise<CompletionOfferAnswer | null>): Promise<unknown> {
	return Promise.race([answer, new Promise((resolve) => setTimeout(() => resolve("pending"), 20))]);
}

beforeEach(() => {
	_setMergeSettleMsForTests(0);
});

afterEach(() => {
	_setMergeSettleMsForTests(null);
	_resetCompletionOffersForTests();
	clearTaskPrRefPreviewCache();
	vi.clearAllMocks();
});

describe("several branch-merged offers", () => {
	it("share one dialog with a row each, grouped by project, instead of one modal after another", async () => {
		renderApp();
		await act(async () => { void merge(1, "p1"); void merge(2, "p2"); void merge(3, "p1"); });
		await flush();

		const dialog = await screen.findByTestId("merge-batch-dialog");
		expect(screen.getAllByTestId("merge-batch-row")).toHaveLength(3);
		// No single "is the task complete?" dialog queued alongside the list.
		expect(screen.queryByText("The branch is in the base branch")).toBeNull();
		expect(screen.getAllByRole("dialog")).toHaveLength(1);

		const groups = within(dialog).getAllByTestId("merge-batch-project");
		expect(groups.map((g) => within(g).getByRole("heading").textContent)).toEqual(["dev-3.0", "homebrew-dev3"]);
		expect(within(groups[0]!).getAllByTestId("merge-batch-row").map((r) => r.dataset.taskId)).toEqual(["t1", "t3"]);

		const row = screen.getAllByTestId("merge-batch-row")[0]!;
		expect(row).toHaveTextContent("#101");
		expect(row).toHaveTextContent("P2");
		expect(row).toHaveTextContent("Task 1");
		expect(row).toHaveTextContent("Result of task 1");
		expect(row).toHaveTextContent("Label 1");
		expect(within(row).getByTestId("merge-batch-row-branch")).toHaveTextContent("feat/dev3-task-1");
		// Every row starts ticked, matching the single dialog's primary answer.
		expect(screen.getByTestId("merge-batch-complete")).toHaveTextContent("Complete 3 tasks");
	});

	it("completes the ticked rows with one chime and answers the unticked ones Not now", async () => {
		renderApp();
		let answers!: Promise<CompletionOfferAnswer | null>[];
		await act(async () => { answers = [merge(1), merge(2, "p2"), merge(3)]; });
		await flush();
		await screen.findByTestId("merge-batch-dialog");
		await armed();

		const second = screen.getAllByTestId("merge-batch-row").find((r) => r.dataset.taskId === "t2")!;
		fireEvent.click(within(second).getByRole("checkbox"));
		expect(screen.getByTestId("merge-batch-unticked-note")).toBeInTheDocument();
		fireEvent.click(screen.getByTestId("merge-batch-complete"));

		await expect(Promise.all(answers)).resolves.toEqual([true, false, true]);
		expect(startCompletionSoundBatch).toHaveBeenCalledWith(["t1", "t3"]);
		await waitFor(() => expect(screen.queryByTestId("merge-batch-dialog")).toBeNull());
	});

	it("focuses no answer button, so a stray Enter completes nothing", async () => {
		renderApp();
		let answers!: Promise<CompletionOfferAnswer | null>[];
		await act(async () => { answers = [merge(1), merge(2)]; });
		await flush();
		const complete = await screen.findByTestId("merge-batch-complete");
		// Past both the click arming and the keyboard guard's quiet window: Enter is a live key now.
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, Math.max(MERGE_BATCH_ARM_MS, UNSOLICITED_DIALOG_QUIET_MS) + 50)); });
		expect(document.activeElement).not.toBe(complete);
		expect(document.activeElement).not.toBe(screen.getByTestId("merge-batch-not-now"));

		await userEvent.keyboard("{Enter}");
		expect(await pending(answers[0]!)).toBe("pending");
		expect(await pending(answers[1]!)).toBe("pending");
		expect(startCompletionSoundBatch).not.toHaveBeenCalled();
		expect(screen.getByTestId("merge-batch-dialog")).toBeInTheDocument();
	});

	it("leaves a late row the user never ticked pending after Complete, and asks it afresh", async () => {
		renderApp();
		let answers!: Promise<CompletionOfferAnswer | null>[];
		await act(async () => { answers = [merge(1), merge(2)]; });
		await flush();
		await screen.findByTestId("merge-batch-dialog");
		await armed();
		await act(async () => { answers.push(merge(3, "p2")); });
		await flush();
		expect(screen.getAllByTestId("merge-batch-row")).toHaveLength(3);

		fireEvent.click(screen.getByTestId("merge-batch-complete"));
		await expect(Promise.all(answers.slice(0, 2))).resolves.toEqual([true, true]);
		expect(await pending(answers[2]!)).toBe("pending");
		expect(startCompletionSoundBatch).toHaveBeenCalledWith(["t1", "t2"]);

		// The row nobody looked at asks again, still unticked and New: a second Complete click finishes nothing.
		const rows = await screen.findAllByTestId("merge-batch-row");
		expect(rows.map((r) => r.dataset.taskId)).toEqual(["t3"]);
		expect(rows[0]!.dataset.checked).toBeUndefined();
		expect(rows[0]).toHaveTextContent("New");
		await armed();
		fireEvent.click(screen.getByTestId("merge-batch-complete"));
		expect(await pending(answers[2]!)).toBe("pending");
		expect(startCompletionSoundBatch).toHaveBeenCalledTimes(1);
		// Not now on a list of nothing but New rows means them: it closes.
		fireEvent.click(screen.getByTestId("merge-batch-not-now"));
		await expect(answers[2]).resolves.toBe(false);
		await waitFor(() => expect(screen.queryByTestId("merge-batch-dialog")).toBeNull());
	});

	it("drops a click that lands right after the list replaced the single dialog", async () => {
		renderApp();
		let answers!: Promise<CompletionOfferAnswer | null>[];
		await act(async () => { answers = [merge(1), merge(2)]; });
		await flush();
		const complete = await screen.findByTestId("merge-batch-complete");
		expect(complete).toHaveAttribute("aria-disabled", "true");
		fireEvent.click(complete);
		expect(await pending(answers[0]!)).toBe("pending");
		await armed();
		expect(complete).not.toHaveAttribute("aria-disabled");
	});
});

describe("branch-merged offers while a full-screen viewer is open", () => {
	it("holds a lone offer until the viewer closes", async () => {
		renderApp();
		let release!: () => void;
		act(() => { release = holdUnsolicitedDialogsForViewer(); });
		await act(async () => { void merge(1); });
		await flush();
		expect(screen.queryByText("The branch is in the base branch")).toBeNull();
		act(() => release());
		expect(await screen.findByText("The branch is in the base branch")).toBeInTheDocument();
	});
});
