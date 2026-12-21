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
import { api } from "../../rpc";
import { _resetCompletionOffersForTests, endAgentAsk, getCompletionOfferStyle, holdMergeOffersForAgentAsk, useCompletionAskOnScreen, hasCompletionOffer, offerAsksInDialog, offerCompletion, useCompletionOffers, setCompletionOfferStyle, type CompletionOfferAnswer, type CompletionOfferKind } from "../../completion-offers";
import CompletionOfferDialogHost, { _setMergeSettleMsForTests } from "../CompletionOfferDialogHost";
import { setSensitiveProjectIds } from "../../sensitive-projects";
import { setStreamerMode } from "../../streamer-mode";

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

	it("offers no way to open a task that has no view to hold the ask", async () => {
		vi.mocked(confirm).mockResolvedValue(false);
		renderHost(true, vi.fn());
		await act(async () => {
			void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", noTaskView: true, dialogInfo: { title: "Todo task" } });
		});
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm().info?.onClick).toBeUndefined();
	});

	it("opens the task from a merge offer's card the same way", async () => {
		vi.mocked(confirm).mockImplementation((options) => new Promise((resolve) => {
			options.signal?.addEventListener("abort", () => resolve(false));
		}));
		const onOpenTask = vi.fn();
		renderHost(true, onOpenTask);
		await act(async () => {
			void offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge", branchName: "feat/x", dialogInfo: { title: "Merged task" } });
		});
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		await act(async () => { lastConfirm().info!.onClick!(); });
		expect(onOpenTask).toHaveBeenCalledWith("t1", "p1");
		expect(hasCompletionOffer("t1", "merge")).toBe(true);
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

	it("still swaps a merge modal that is queued, not on screen, for the agent's ask", async () => {
		vi.mocked(confirm).mockImplementation((options) => new Promise((resolve) => {
			options.signal?.addEventListener("abort", () => resolve(false));
		}));
		renderHost();
		const { answer: merge } = await offer("merge");
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		const mergeAsk = lastConfirmRaw();
		await act(async () => {
			holdMergeOffersForAgentAsk("req-1", "t1");
			void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" });
		});
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
		expect(mergeAsk.signal?.aborted).toBe(true);
		expect(lastConfirmRaw().agentInitiated).toBe(true);
		await expect(merge).resolves.toBeNull();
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

	it("opens no merge modal while a batch dialog holds the task's agent ask, and asks again once that ask ended", async () => {
		vi.mocked(confirm).mockReturnValue(new Promise(() => {}));
		renderHost();
		holdMergeOffersForAgentAsk("req-1", "t1");
		const { answer: held } = await offer("merge");
		await expect(held).resolves.toBeNull();
		await act(async () => { void offerCompletion({ taskId: "t2", projectId: "p1", kind: "merge", branchName: "feat/y" }); });
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm().outcomeCards?.statusValue).toBe("feat/y");

		endAgentAsk("req-1");
		await offer("merge");
		await waitFor(() => expect(renderHookOffers().filter((o) => o.taskId === "t1").map((o) => o.kind)).toEqual(["merge"]));
	});

	it("passes the agent's --reason to the modal", async () => {
		vi.mocked(confirm).mockResolvedValue(true);
		renderHost();
		await act(async () => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", reason: { text: "PR merged" } }); });
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm().reason).toEqual({ text: "PR merged" });
	});

	it("says the folder is kept when the agent's task has no worktree of its own", async () => {
		vi.mocked(confirm).mockResolvedValue(true);
		renderHost();
		await act(async () => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", keepsFolder: true }); });
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm().message).toContain("The working folder and its files are kept.");
	});

	it("streams the bound unsaved-work check into the agent modal when the task's repo lies in its own folder", async () => {
		const REPO_A = "/ops/t1/work/wt-a";
		vi.mocked(api.request.getUnsavedWork).mockResolvedValue({ insertions: 0, deletions: 0, unpushed: 0, ahead: 0 } as never);
		vi.mocked(confirm).mockImplementation(async (options) => {
			await options.deferred?.promise;
			return true;
		});
		renderHost();
		const onChecked = vi.fn();
		await act(async () => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", attachedWorktree: { repo: REPO_A, onChecked } }); });
		await waitFor(() => expect(onChecked).toHaveBeenCalledWith(REPO_A));
		expect(api.request.getUnsavedWork).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", expectedAttachedRepo: REPO_A });
		expect(lastConfirm()).toMatchObject({ deferred: { gateConfirm: true } });
		expect(lastConfirm().message).toContain("If the attached repository is a git worktree, it is removed; its branch is kept.");
	});

	it("reports nothing checked when the bound check is refused", async () => {
		vi.mocked(api.request.getUnsavedWork).mockRejectedValue(new Error("The attached repository changed since this dialog opened"));
		vi.mocked(confirm).mockImplementation(async (options) => {
			await options.deferred?.promise.catch(() => undefined);
			return true;
		});
		renderHost();
		const onChecked = vi.fn();
		let answer!: Promise<CompletionOfferAnswer | null>;
		await act(async () => { answer = offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", attachedWorktree: { repo: "/ops/t1/work/wt-a", onChecked } }); });
		await expect(answer).resolves.toBe(true);
		expect(onChecked).not.toHaveBeenCalled();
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

	it("promises no deletion when no task is named as the asker and nothing would be deleted", async () => {
		vi.mocked(confirm).mockResolvedValue(false);
		renderHost();
		await act(async () => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", noTaskView: true, nothingToDestroy: true }); });
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm()).toMatchObject({ title: "Agent requests completion", cancelLabel: "Keep the task" });
		expect(lastConfirm().message).toBe(
			"The AI agent working on this task reports it is fully done and asks to mark the task as completed. This task is not running.\n\n"
			+ "Approving only moves the card. This task has no worktree or terminal session, so nothing is deleted.",
		);
	});

	it("names an asking variant as #seq-variant", async () => {
		vi.mocked(confirm).mockResolvedValue(false);
		renderHost();
		await act(async () => {
			void offerCompletion({
				taskId: "t1", projectId: "p1", kind: "agent",
				requester: { seq: 7, variantIndex: 2, title: "Attempt two", projectName: "dev-3.0", sameBoard: true }, dialogInfo: { title: "Target", seqLabel: "12", projectName: "dev-3.0" },
			});
		});
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm().title).toBe("Task #7-2 asks to complete task #12 on dev-3.0");
	});

	it("names both boards when the asking task is on another board", async () => {
		vi.mocked(confirm).mockResolvedValue(false);
		renderHost();
		await act(async () => {
			void offerCompletion({
				taskId: "t1", projectId: "p1", kind: "agent",
				requester: { seq: 3, title: "Groom", projectName: "Website" }, dialogInfo: { title: "Target", seqLabel: "12", projectName: "dev-3.0" },
			});
		});
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm().title).toBe("Website #3 asks to complete dev-3.0 #12");
		expect(lastConfirm().message).toContain("from task #3 \"Groom\" on the Website board, not from this task's own agent.");
		expect(lastConfirm().message).toContain("Approving will destroy the worktree and terminal session.");
	});

	it("masks the target's board in the title when that board is sensitive on camera", async () => {
		vi.mocked(confirm).mockResolvedValue(false);
		setSensitiveProjectIds(["p1"], true);
		setStreamerMode(true);
		try {
			renderHost();
			await act(async () => {
				void offerCompletion({
					taskId: "t1", projectId: "p1", kind: "agent",
					requester: { seq: 3, title: "Groom", projectName: "Website" }, dialogInfo: { title: "Target", seqLabel: "12", projectName: "Secret" },
				});
			});
			await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
			expect(lastConfirm().title).toBe("Website #3 asks to complete •••••• #12");
		} finally {
			setStreamerMode(false);
			setSensitiveProjectIds([], true);
		}
	});

	it("keeps the own-agent copy when no other task asks", async () => {
		vi.mocked(confirm).mockResolvedValue(false);
		renderHost();
		await act(async () => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", dialogInfo: { title: "Target", seqLabel: "12" } }); });
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm()).toMatchObject({ title: "Agent requests completion", cancelLabel: "Keep session" });
		expect(lastConfirm().message).toContain("The AI agent working on this task");
	});

	it("shows the task card the caller built", async () => {
		vi.mocked(confirm).mockResolvedValue(true);
		renderHost();
		const onClick = vi.fn();
		await act(async () => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge", branchName: "feat/x", dialogInfo: { title: "Wire Task", onClick } }); });
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(lastConfirm().info).toEqual({ title: "Wire Task", onClick });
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

	it("waits for the host's settings before asking", async () => {
		vi.mocked(confirm).mockResolvedValue(false);
		const { rerender } = renderHost(false);
		await offer("agent");
		await act(async () => {});
		expect(confirm).not.toHaveBeenCalled();
		rerender(<I18nProvider><CompletionOfferDialogHost ready /></I18nProvider>);
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
	});

	// A switch to Dialog with many asks waiting must not chain one modal per ask,
	// which the user could only leave by answering or refusing every agent.
	it("leaves waiting offers on their task after a switch to Dialog, and asks new ones in it", async () => {
		setCompletionOfferStyle("inline");
		renderHost();
		await offer("agent");
		await act(async () => {});
		expect(confirm).not.toHaveBeenCalled();
		await act(async () => { setCompletionOfferStyle("dialog"); });
		await act(async () => {});
		expect(confirm).not.toHaveBeenCalled();
		await act(async () => { void offerCompletion({ taskId: "t2", projectId: "p1", kind: "merge", branchName: "feat/y" }); });
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
	});

	it("closes an open modal when the style switches to On the task", async () => {
		vi.mocked(confirm).mockReturnValue(new Promise(() => {}));
		renderHost();
		await offer("agent");
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		const signal = lastConfirm().signal!;
		await act(async () => { setCompletionOfferStyle("inline"); });
		expect(signal.aborted).toBe(true); // currently false
	});

	// A To Do task opens as its detail modal, which has no bar: the ask would be invisible.
	it("asks an offer for a task with no terminal view in the modal under On the task, and keeps it there", async () => {
		vi.mocked(confirm).mockReturnValue(new Promise(() => {}));
		setCompletionOfferStyle("inline");
		renderHost();
		await act(async () => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", noTaskView: true }); });
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		const signal = lastConfirm().signal!;
		await act(async () => { setCompletionOfferStyle("dialog"); });
		await act(async () => { setCompletionOfferStyle("inline"); });
		expect(signal.aborted).toBe(false);
		expect(confirm).toHaveBeenCalledTimes(1);
	});

	describe("locating the asking task", () => {
		function renderAskProbe() {
			const seen: { current: ReturnType<typeof useCompletionAskOnScreen> } = { current: null };
			function Probe() {
				seen.current = useCompletionAskOnScreen();
				return null;
			}
			render(<Probe />);
			return seen;
		}

		it("marks the task while its dialog is on screen and clears it when the dialog leaves", async () => {
			vi.mocked(confirm).mockReturnValue(new Promise(() => {}));
			renderHost();
			const seen = renderAskProbe();
			await offer("agent");
			await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
			// Queued, not yet drawn: nothing is marked until ConfirmHost shows it.
			expect(seen.current).toBeNull();
			let release!: (() => void) | void;
			act(() => { release = lastConfirm().onShown!(); });
			expect(seen.current).toEqual({ taskId: "t1", projectId: "p1" });
			act(() => { release!(); });
			expect(seen.current).toBeNull();
		});

		it("marks a merge offer's task too", async () => {
			vi.mocked(confirm).mockReturnValue(new Promise(() => {}));
			renderHost();
			const seen = renderAskProbe();
			await offer("merge");
			await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
			act(() => { lastConfirm().onShown!(); });
			expect(seen.current).toEqual({ taskId: "t1", projectId: "p1" });
		});

		it("a stale release leaves the next dialog's task marked", async () => {
			vi.mocked(confirm).mockReturnValue(new Promise(() => {}));
			renderHost();
			const seen = renderAskProbe();
			await offer("agent");
			await act(async () => { void offerCompletion({ taskId: "t2", projectId: "p1", kind: "agent" }); });
			await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
			const [first, second] = vi.mocked(confirm).mock.calls.map((call) => call[0]);
			let releaseFirst!: (() => void) | void;
			act(() => { releaseFirst = first!.onShown!(); });
			act(() => { second!.onShown!(); });
			act(() => { releaseFirst!(); });
			expect(seen.current).toEqual({ taskId: "t2", projectId: "p1" });
		});

		const clickKeep = (options: ConfirmOptions) => {
			options.onCancelClick?.();
			return Promise.resolve(false);
		};

		it("opens the task after a click on Keep session on an agent's ask", async () => {
			vi.mocked(confirm).mockImplementation(clickKeep);
			const onOpenTask = vi.fn();
			renderHost(true, onOpenTask);
			const { answer } = await offer("agent");
			await expect(answer).resolves.toBe(false);
			await waitFor(() => expect(onOpenTask).toHaveBeenCalledWith("t1", "p1"));
			expect(onOpenTask).toHaveBeenCalledTimes(1);
		});

		it("stays put when the agent's ask is dismissed with Esc", async () => {
			vi.mocked(confirm).mockResolvedValue(false);
			const onOpenTask = vi.fn();
			renderHost(true, onOpenTask);
			const { answer } = await offer("agent");
			await expect(answer).resolves.toBe(false);
			expect(onOpenTask).not.toHaveBeenCalled();
		});

		it("stays put when the agent's ask is approved", async () => {
			vi.mocked(confirm).mockResolvedValue(true);
			const onOpenTask = vi.fn();
			renderHost(true, onOpenTask);
			const { answer } = await offer("agent");
			await expect(answer).resolves.toBe(true);
			expect(onOpenTask).not.toHaveBeenCalled();
		});

		it("stays put after Not now on a merge offer", async () => {
			vi.mocked(confirm).mockImplementation(clickKeep);
			const onOpenTask = vi.fn();
			renderHost(true, onOpenTask);
			const { answer } = await offer("merge");
			await expect(answer).resolves.toBe(false);
			expect(onOpenTask).not.toHaveBeenCalled();
		});

		it("stays put after Keep session for a task with no terminal view", async () => {
			vi.mocked(confirm).mockImplementation(clickKeep);
			const onOpenTask = vi.fn();
			renderHost(true, onOpenTask);
			let answer!: Promise<CompletionOfferAnswer | null>;
			await act(async () => { answer = offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", noTaskView: true }); });
			await expect(answer).resolves.toBe(false);
			expect(onOpenTask).not.toHaveBeenCalled();
		});

		it("stays put when the ask was answered on another client", async () => {
			vi.mocked(confirm).mockImplementation((options) => new Promise((resolve) => {
				options.signal?.addEventListener("abort", () => resolve(false));
			}));
			const onOpenTask = vi.fn();
			renderHost(true, onOpenTask);
			const controller = new AbortController();
			let answer!: Promise<CompletionOfferAnswer | null>;
			await act(async () => { answer = offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", signal: controller.signal }); });
			await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
			await act(async () => { controller.abort(); });
			await expect(answer).resolves.toBe(false);
			expect(onOpenTask).not.toHaveBeenCalled();
		});
	});

	describe("task numbers in the dialog", () => {
		const withdrawnOnAbort = () => vi.mocked(confirm).mockImplementation((options) => new Promise((resolve) => {
			options.signal?.addEventListener("abort", () => resolve(false));
		}));
		/** Wrapped, because an async function would flatten the answer promise and wait on it. */
		const askFromTask = async (extra: Partial<Parameters<typeof offerCompletion>[0]> = {}): Promise<{ answer: Promise<CompletionOfferAnswer | null> }> => {
			let answer!: Promise<CompletionOfferAnswer | null>;
			await act(async () => {
				answer = offerCompletion({
					taskId: "t43", projectId: "p1", kind: "agent",
					requester: { taskId: "t1", seq: 1, title: "Coordinate", projectId: "p9", projectName: "Ops" },
					reason: { text: "merged", from: { seq: 1, title: "Coordinate" } },
					dialogInfo: { title: "Review", seqLabel: "43", projectName: "auto-merchant", taskId: "t43" },
					...extra,
				});
			});
			return { answer };
		};

		it("links the asking task and the asked-about one, each to its own board", async () => {
			withdrawnOnAbort();
			renderHost(true, vi.fn());
			await askFromTask();
			await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
			const { taskLinks, reasonFrom } = lastConfirmRaw();
			expect(taskLinks?.from).toMatchObject({ seq: 1, projectId: "p9", taskId: "t1" });
			expect(taskLinks?.target).toMatchObject({ seq: 43, projectId: "p1", taskId: "t43" });
			// The reason names the same asker, so its "from task #1" opens it too.
			expect(reasonFrom).toBe(taskLinks?.from);
		});

		it("opens the asking task without answering: the ask waits on its own task's bar", async () => {
			withdrawnOnAbort();
			const listener = vi.fn();
			window.addEventListener("rpc:openDeepLink", listener);
			vi.mocked(api.request.resolveTaskPrRef).mockResolvedValue({ kind: "task", taskId: "t1", projectId: "p9", projectName: "Ops", seq: 1, title: "Coordinate", status: "in-progress" });
			const onOpenTask = vi.fn();
			renderHost(true, onOpenTask);
			const { answer } = await askFromTask();
			await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
			const asked = lastConfirmRaw();

			await act(async () => { asked.taskLinks!.from!.onOpen!(); });

			expect(asked.signal?.aborted).toBe(true);
			expect(api.request.resolveTaskPrRef).toHaveBeenCalledWith({ ref: "seq:1", contextProjectId: "p9", taskId: "t1" });
			await waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
			expect((listener.mock.calls[0]![0] as CustomEvent).detail).toEqual({ kind: "task", taskId: "t1", projectId: "p9" });
			expect(onOpenTask).not.toHaveBeenCalled();
			expect(offerAsksInDialog(renderHookOffers()[0]!, getCompletionOfferStyle())).toBe(false);
			const settled = await Promise.race([answer.then(() => "settled"), new Promise((r) => setTimeout(() => r("pending"), 20))]);
			expect(settled).toBe("pending");
			window.removeEventListener("rpc:openDeepLink", listener);
		});

		it("opens the asked-about task the way its card title does", async () => {
			withdrawnOnAbort();
			const onOpenTask = vi.fn();
			renderHost(true, onOpenTask);
			await askFromTask();
			await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
			await act(async () => { lastConfirmRaw().taskLinks!.target!.onOpen!(); });
			expect(onOpenTask).toHaveBeenCalledWith("t43", "p1");
			expect(hasCompletionOffer("t43", "agent")).toBe(true);
		});

		it("opens tasks behind the dialog when the ask has no bar to wait on", async () => {
			withdrawnOnAbort();
			renderHost(true, vi.fn());
			await askFromTask({ noTaskView: true });
			await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
			const { taskLinks } = lastConfirmRaw();
			expect(taskLinks?.from?.onOpen).toBeUndefined();
			expect(taskLinks?.target?.onOpen).toBeUndefined();
			expect(taskLinks?.from?.hint).toBe("Opens the task behind this dialog, which stays open.");
		});
	});
});
