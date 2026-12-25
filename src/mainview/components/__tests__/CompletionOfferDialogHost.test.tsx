import { act, render, waitFor } from "@testing-library/react";
import { plainTaskLinks } from "../TaskSeqLink";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";

vi.mock("../../confirm", () => ({
	confirm: vi.fn(),
	whenConfirmHostMounted: vi.fn().mockResolvedValue(true),
}));

vi.mock("../../rpc", () => ({ api: { request: { getUnsavedWork: vi.fn(), resolveTaskPrRef: vi.fn() } } }));

import { confirm, type ConfirmOptions } from "../../confirm";
import { _resetCompletionOffersForTests, getCompletionOfferStyle, holdMergeOffersForAgentAsk, hasCompletionOffer, offerAsksInDialog, offerCompletion, useCompletionOffers, type CompletionOfferAnswer, type CompletionOfferKind } from "../../completion-offers";
import CompletionOfferDialogHost, { _setMergeSettleMsForTests } from "../CompletionOfferDialogHost";

function renderHost(ready = true, onOpenTask?: (taskId: string, projectId: string) => void) {
	return render(<I18nProvider><CompletionOfferDialogHost ready={ready} onOpenTask={onOpenTask} /></I18nProvider>);
}

/** Wrapped, because an async function would flatten the answer promise and wait on it. */
async function offer(kind: CompletionOfferKind): Promise<{ answer: Promise<CompletionOfferAnswer | null> }> {
	let answer!: Promise<CompletionOfferAnswer | null>;
	await act(async () => { answer = offerCompletion({ taskId: "t1", projectId: "p1", kind, branchName: "feat/x" }); });
	return { answer };
}

function renderHookOffers() {
	let offers: readonly ReturnType<typeof useCompletionOffers>[number][] = [];
	function Probe() {
		offers = useCompletionOffers();
		return null;
	}
	render(<Probe />);
	return offers;
}

/** The last dialog, its title and message as the user reads them (task links folded back to `#N`). */
function lastConfirm(): ConfirmOptions {
	const calls = vi.mocked(confirm).mock.calls;
	const options = calls[calls.length - 1]![0];
	return { ...options, title: plainTaskLinks(options.title), message: plainTaskLinks(options.message) };
}

function lastConfirmRaw(): ConfirmOptions {
	const calls = vi.mocked(confirm).mock.calls;
	return calls[calls.length - 1]![0];
}

// A lone merge offer's settle window is covered in merge-completion-batch.test.tsx.
beforeEach(() => {
	_setMergeSettleMsForTests(0);
});

afterEach(() => {
	_setMergeSettleMsForTests(null);
	_resetCompletionOffersForTests();
	vi.clearAllMocks();
});

describe("CompletionOfferDialogHost", () => {
	it("asks an agent request in main's agent-request modal and hands the answer to the offer", async () => {
		vi.mocked(confirm).mockResolvedValue(true);
		renderHost();
		const { answer } = await offer("agent");
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm()).toMatchObject({
			title: "Agent requests completion",
			confirmLabel: "Complete task",
			cancelLabel: "Keep session",
			agentInitiated: true,
			danger: true,
		});
		expect(lastConfirm().message).toContain("Approving will destroy the worktree");
		expect(lastConfirm().deferred).toBeUndefined();
		// No way to open the task was given, so the card's title stays plain text.
		expect(lastConfirm().info?.onClick).toBeUndefined();
		await expect(answer).resolves.toBe(true);
	});

	it("opens the task from the card without answering: the modal is withdrawn and the ask moves to the task", async () => {
		// The mocked dialog closes the way ConfirmHost does once its signal aborts.
		vi.mocked(confirm).mockImplementation((options) => new Promise((resolve) => {
			options.signal?.addEventListener("abort", () => resolve(false));
		}));
		const onOpenTask = vi.fn();
		renderHost(true, onOpenTask);
		let answer!: Promise<CompletionOfferAnswer | null>;
		await act(async () => {
			answer = offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", dialogInfo: { title: "Ship it", seqLabel: "104-1" } });
		});
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		const asked = lastConfirm();
		expect(asked.info).toMatchObject({ title: "Ship it", openHint: "Open the task without answering. The question waits for you there." });

		await act(async () => { asked.info!.onClick!(); });

		expect(onOpenTask).toHaveBeenCalledWith("t1", "p1");
		expect(asked.signal?.aborted).toBe(true);
		expect(hasCompletionOffer("t1", "agent")).toBe(true);
		const offers = renderHookOffers();
		expect(offerAsksInDialog(offers[0]!, getCompletionOfferStyle())).toBe(false);
		const settled = await Promise.race([answer.then(() => "settled"), new Promise((r) => setTimeout(() => r("pending"), 20))]);
		expect(settled).toBe("pending");
		// Moved, not re-asked: the host opens no second modal for the same offer.
		expect(confirm).toHaveBeenCalledTimes(1);
	});

	// The reported double dialog: dev3 saw the merge and the agent asked to complete the
	// same task. One question per task: the agent's ask (a CLI waits on it) takes over.
	// The modal on screen stays: no swap, no focus or button jump, one answer for both asks.
	describe("an agent's ask while the task's merge modal is on screen", () => {
		async function mergeModalOnScreen() {
			let answerModal!: (result: boolean | "manual") => void;
			vi.mocked(confirm).mockImplementation((options) => new Promise((resolve) => {
				answerModal = resolve as (result: boolean | "manual") => void;
				options.signal?.addEventListener("abort", () => resolve(false));
				options.onShown?.();
			}));
			renderHost();
			const { answer: merge } = await offer("merge");
			await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
			const mergeAsk = lastConfirmRaw();
			let agent!: Promise<CompletionOfferAnswer | null>;
			await act(async () => {
				holdMergeOffersForAgentAsk("req-1", "t1");
				agent = offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" });
			});
			await act(async () => {});
			return { merge, agent, mergeAsk, answer: (result: boolean | "manual") => act(async () => answerModal(result)) };
		}

		it("keeps that one modal open and opens no second one", async () => {
			const { mergeAsk } = await mergeModalOnScreen();
			expect(confirm).toHaveBeenCalledTimes(1);
			expect(mergeAsk.signal?.aborted).toBe(false);
			expect(renderHookOffers().map((o) => o.kind)).toEqual(["merge"]);
		});

		it("Complete approves the agent's ask once and leaves the merge path nothing to complete", async () => {
			const { merge, agent, answer } = await mergeModalOnScreen();
			await answer(true);
			await expect(agent).resolves.toBe(true);
			await expect(merge).resolves.toBeNull();
			await act(async () => {});
			expect(confirm).toHaveBeenCalledTimes(1);
		});

		it("Not now declines both and asks nothing after", async () => {
			const { merge, agent, answer } = await mergeModalOnScreen();
			await answer(false);
			await expect(agent).resolves.toBe(false);
			await expect(merge).resolves.toBe(false);
			await act(async () => {});
			expect(confirm).toHaveBeenCalledTimes(1);
			expect(renderHookOffers()).toHaveLength(0);
		});
	});

	// Another client answered: its merge resolution and its agent resolution arrive as two pushes, in either order.
	it("opens no agent dialog when the merge modal that held the ask is resolved elsewhere just before the ask is", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			const mergeAbort = new AbortController();
			const agentAbort = new AbortController();
			vi.mocked(confirm).mockImplementation((options) => new Promise((resolve) => {
				options.signal?.addEventListener("abort", () => resolve(false));
				options.onShown?.();
			}));
			renderHost();
			await act(async () => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge", branchName: "feat/x", signal: mergeAbort.signal }); });
			await act(async () => { await vi.advanceTimersByTimeAsync(10); });
			expect(confirm).toHaveBeenCalledTimes(1);
			let agent!: Promise<CompletionOfferAnswer | null>;
			await act(async () => {
				holdMergeOffersForAgentAsk("req-1", "t1");
				agent = offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", signal: agentAbort.signal });
			});
			await act(async () => { mergeAbort.abort(); });
			await act(async () => { await vi.advanceTimersByTimeAsync(200); });
			await act(async () => { agentAbort.abort(); });
			await expect(agent).resolves.toBe(false);
			await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
			expect(confirm).toHaveBeenCalledTimes(1);
			expect(renderHookOffers()).toHaveLength(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("never opens a merge modal for a task whose agent already asks, in either arrival order of the dialogs", async () => {
		vi.mocked(confirm).mockReturnValue(new Promise(() => {}));
		renderHost();
		await offer("agent");
		const { answer: merge } = await offer("merge");
		await expect(merge).resolves.toBeNull();
		await act(async () => {});
		expect(confirm).toHaveBeenCalledTimes(1);
		expect(lastConfirmRaw().agentInitiated).toBe(true);
	});

	it("names the other task that asks, says the target is not running, and promises no deletion it will not make", async () => {
		vi.mocked(confirm).mockResolvedValue(false);
		renderHost();
		await act(async () => {
			void offerCompletion({
				taskId: "t1", projectId: "p1", kind: "agent", noTaskView: true, nothingToDestroy: true,
				requester: { seq: 7, title: "Coordinate", projectName: "dev-3.0", sameBoard: true }, dialogInfo: { title: "Target", seqLabel: "12", projectName: "dev-3.0" },
			});
		});
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm()).toMatchObject({ title: "Task #7 asks to complete task #12 on dev-3.0", cancelLabel: "Keep the task" });
		expect(lastConfirm().message).toBe(
			"The request comes from task #7 \"Coordinate\" on the same board, not from this task's own agent. This task is not running.\n\n"
			+ "Approving only moves the card. This task has no worktree or terminal session, so nothing is deleted.",
		);
	});

	it("asks a merge in main's outcome-card dialog and passes manual completion through", async () => {
		vi.mocked(confirm).mockResolvedValue("manual" as never);
		renderHost();
		const { answer } = await offer("merge");
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm()).toMatchObject({
			title: "The branch is in the base branch",
			cancelLabel: "Not now",
			alternativeAction: { value: "manual" },
			outcomeCards: { kicker: "Branch merged", statusLabel: "Merged", statusValue: "feat/x" },
			dismissOnBackdrop: false,
		});
		expect(lastConfirm().outcomeCards?.cancelDescription).toBe("Keep it open and ask again after the next merge.");
		expect(lastConfirm().agentInitiated).toBeUndefined();
		await expect(answer).resolves.toBe("manual");
	});

	it("closes the modal when the offer settles elsewhere", async () => {
		vi.mocked(confirm).mockReturnValue(new Promise(() => {}));
		renderHost();
		const controller = new AbortController();
		await act(async () => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", signal: controller.signal }); });
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		const signal = lastConfirm().signal!;
		expect(signal.aborted).toBe(false);
		await act(async () => { controller.abort(); });
		expect(signal.aborted).toBe(true);
	});
});
