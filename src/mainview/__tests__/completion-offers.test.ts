import { afterEach, describe, expect, it, vi } from "vitest";
import { _resetCompletionOffersForTests, endAgentAsk, holdMergeOffersForAgentAsk, retainAgentAsks, completionHandOffFocused, completionHandOffWantsFocus, isCompletionHandOffTarget, forgetCompletionHandOffUnlessOn, keepTaskOpen, startCompletionHandOff, takeCompletionReturnRoute, moveOffersToTask, RETRY_WINDOW_MS, offerAsksInDialog, offerCompletion, pickCompletionOffer, setCompletionOfferStyle, useCompletionOffers } from "../completion-offers";
import { renderHook, act } from "@testing-library/react";

afterEach(() => _resetCompletionOffersForTests());

describe("completion offers", () => {
	it("resolves with the answer and removes the offer", async () => {
		const { result } = renderHook(() => useCompletionOffers());
		let answer!: Promise<unknown>;
		act(() => { answer = offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge", branchName: "feat/x" }); });
		expect(result.current).toHaveLength(1);
		act(() => result.current[0]!.answer("manual"));
		await expect(answer).resolves.toBe("manual");
		expect(result.current).toHaveLength(0);
	});

	it("withdraws on abort and resolves false", async () => {
		const controller = new AbortController();
		const { result } = renderHook(() => useCompletionOffers());
		let answer!: Promise<unknown>;
		act(() => { answer = offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", signal: controller.signal }); });
		act(() => controller.abort());
		await expect(answer).resolves.toBe(false);
		expect(result.current).toHaveLength(0);
	});

	it("never registers an offer whose signal already aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		const { result } = renderHook(() => useCompletionOffers());
		await expect(offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", signal: controller.signal })).resolves.toBe(false);
		expect(result.current).toHaveLength(0);
	});

	it("answers once: a second answer is ignored", async () => {
		const { result } = renderHook(() => useCompletionOffers());
		let answer!: Promise<unknown>;
		act(() => { answer = offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" }); });
		const offer = result.current[0]!;
		act(() => { offer.answer(true); offer.answer(false); });
		await expect(answer).resolves.toBe(true);
	});

	it("joins a second offer of the same kind on a task instead of stacking it", async () => {
		const { result } = renderHook(() => useCompletionOffers());
		act(() => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" }); });
		let second!: Promise<unknown>;
		act(() => { second = offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" }); });
		await expect(second).resolves.toBeNull();
		expect(result.current).toHaveLength(1);
	});

	it("shows the agent's request before a merge offer on the same task", () => {
		void offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" });
		void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" });
		void offerCompletion({ taskId: "t2", projectId: "p1", kind: "merge" });
		const { result } = renderHook(() => useCompletionOffers());
		expect(pickCompletionOffer(result.current, "t1")?.kind).toBe("agent");
		expect(pickCompletionOffer(result.current, "t2")?.kind).toBe("merge");
		expect(pickCompletionOffer(result.current, "t3")).toBeNull();
	});

	// One completion question per task: the agent's ask absorbs the merge offer.
	it("withdraws a task's merge offer, unanswered, when its agent asks, and leaves other tasks alone", async () => {
		const { result } = renderHook(() => useCompletionOffers());
		let merge!: Promise<unknown>, otherMerge!: Promise<unknown>;
		act(() => {
			merge = offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" });
			otherMerge = offerCompletion({ taskId: "t2", projectId: "p1", kind: "merge" });
		});
		act(() => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" }); });
		await expect(merge).resolves.toBeNull();
		expect(result.current.map((o) => [o.taskId, o.kind])).toEqual([["t2", "merge"], ["t1", "agent"]]);
		act(() => result.current[0]!.answer(false));
		await expect(otherMerge).resolves.toBe(false);
	});

	it("refuses a merge offer while the task's agent asks, through its offer or a batch dialog, until that ask ends", async () => {
		const { result } = renderHook(() => useCompletionOffers());
		let agent!: Promise<unknown>;
		act(() => { agent = offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" }); });
		await expect(offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" })).resolves.toBeNull();
		act(() => result.current[0]!.answer(false));
		await expect(agent).resolves.toBe(false);

		act(() => holdMergeOffersForAgentAsk("req-1", "t1"));
		await expect(offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" })).resolves.toBeNull();
		expect(result.current).toHaveLength(0);
		act(() => endAgentAsk("req-1"));
		act(() => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" }); });
		expect(result.current.map((o) => o.kind)).toEqual(["merge"]);
	});

	it("withdraws an open merge offer when a batch dialog takes the task's agent ask", async () => {
		let merge!: Promise<unknown>;
		act(() => { merge = offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" }); });
		act(() => holdMergeOffersForAgentAsk("req-1", "t1"));
		await expect(merge).resolves.toBeNull();
	});

	it("forgets asks the host no longer lists, so a missed resolution cannot hold merge offers forever", async () => {
		const { result } = renderHook(() => useCompletionOffers());
		act(() => {
			holdMergeOffersForAgentAsk("gone", "t1");
			holdMergeOffersForAgentAsk("still", "t2");
		});
		act(() => retainAgentAsks(["still"]));
		act(() => {
			void offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" });
			void offerCompletion({ taskId: "t2", projectId: "p1", kind: "merge" });
		});
		expect(result.current.map((o) => o.taskId)).toEqual(["t1"]);
	});

	it("keeps offers waiting when the style switches to Dialog, and asks new ones there", () => {
		const { result } = renderHook(() => useCompletionOffers());
		act(() => setCompletionOfferStyle("inline"));
		act(() => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" }); });
		act(() => setCompletionOfferStyle("dialog"));
		act(() => { void offerCompletion({ taskId: "t2", projectId: "p1", kind: "agent" }); });
		expect(result.current.map((o) => offerAsksInDialog(o))).toEqual([false, true]);
	});

	it("asks an offer for a task with no terminal view in the dialog in either style", () => {
		const { result } = renderHook(() => useCompletionOffers());
		act(() => setCompletionOfferStyle("inline"));
		act(() => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", noTaskView: true }); });
		expect(offerAsksInDialog(result.current[0]!)).toBe(true);
		act(() => setCompletionOfferStyle("dialog"));
		expect(offerAsksInDialog(result.current[0]!)).toBe(true);
	});

	it("moveOffersToTask hands every ask on the task to its bar unanswered, but never one with no task view", async () => {
		const { result } = renderHook(() => useCompletionOffers());
		let settled = false;
		act(() => {
			void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" }).then(() => { settled = true; });
			void offerCompletion({ taskId: "t2", projectId: "p1", kind: "agent" });
			void offerCompletion({ taskId: "t3", projectId: "p1", kind: "agent", noTaskView: true });
			void offerCompletion({ taskId: "t4", projectId: "p1", kind: "merge" }).then(() => { settled = true; });
		});
		act(() => {
			moveOffersToTask("t1");
			moveOffersToTask("t3");
			moveOffersToTask("t4");
		});
		expect(result.current.map((o) => [o.taskId, o.kind, offerAsksInDialog(o)])).toEqual([
			["t1", "agent", false], ["t2", "agent", true], ["t3", "agent", true], ["t4", "merge", false],
		]);
		await new Promise((r) => setTimeout(r, 0));
		expect(settled).toBe(false);
	});

	it("keeps a re-asked request on the task's bar until the user answers there", async () => {
		const { result } = renderHook(() => useCompletionOffers());
		const first = new AbortController();
		act(() => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", signal: first.signal }); });
		act(() => moveOffersToTask("t1"));
		// The agent's request timed out and it asked again.
		act(() => first.abort());
		act(() => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" }); });
		expect(offerAsksInDialog(result.current[0]!)).toBe(false);
		// The user's own answer ends it: the next ask opens the dialog again.
		act(() => result.current[0]!.answer(false));
		act(() => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" }); });
		expect(offerAsksInDialog(result.current[0]!)).toBe(true);
	});

	it("forgets the bar once the last ask ended elsewhere and no retry came within the window", () => {
		vi.useFakeTimers();
		try {
			const { result } = renderHook(() => useCompletionOffers());
			const first = new AbortController();
			act(() => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent", signal: first.signal }); });
			act(() => moveOffersToTask("t1"));
			// Answered on another client: this one only sees the abort.
			act(() => first.abort());
			vi.setSystemTime(Date.now() + RETRY_WINDOW_MS + 1);
			act(() => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" }); });
			expect(offerAsksInDialog(result.current[0]!)).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("remembers nothing for a task it could not move", () => {
		const { result } = renderHook(() => useCompletionOffers());
		act(() => moveOffersToTask("t1"));
		act(() => { void offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" }); });
		expect(offerAsksInDialog(result.current[0]!)).toBe(true);
	});

	it("keepTaskOpen answers every offer on the task and no other", async () => {
		let merge!: Promise<unknown>, agent!: Promise<unknown>, other!: Promise<unknown>;
		act(() => {
			merge = offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" });
			agent = offerCompletion({ taskId: "t1", projectId: "p1", kind: "agent" });
			other = offerCompletion({ taskId: "t2", projectId: "p1", kind: "agent" });
		});
		act(() => keepTaskOpen("t1"));
		// The agent's ask took the merge offer's place: it was withdrawn, never answered.
		await expect(merge).resolves.toBeNull();
		await expect(agent).resolves.toBe(false);
		const { result } = renderHook(() => useCompletionOffers());
		expect(result.current.map((o) => o.taskId)).toEqual(["t2"]);
		void other;
	});

	describe("the dialog hand-off", () => {
		const fromB = { screen: "project" as const, projectId: "p1", activeTaskId: "tB", openUnresolvedComments: true };
		const open = () => true;

		it("returns to the task the user came from, once, without replaying its arrival request", () => {
			startCompletionHandOff("tA", fromB);
			expect(takeCompletionReturnRoute("tA", open)).toEqual({ screen: "project", projectId: "p1", activeTaskId: "tB" });
			expect(takeCompletionReturnRoute("tA", open)).toBeNull();
		});

		it("falls back when the task the user came from is gone or finished", () => {
			const isOpen = vi.fn(() => false);
			startCompletionHandOff("tA", { screen: "task", projectId: "p2", taskId: "tB" });
			expect(takeCompletionReturnRoute("tA", isOpen)).toBeNull();
			expect(isOpen).toHaveBeenCalledWith("tB", "p2");
		});

		it("keeps the terminal off first focus for as long as the user stays on the task, after the bar took it", () => {
			startCompletionHandOff("tA", fromB);
			completionHandOffFocused("tA");
			expect(completionHandOffWantsFocus("tA")).toBe(false);
			expect(isCompletionHandOffTarget("tA")).toBe(true);
			expect(isCompletionHandOffTarget("tB")).toBe(false);
			forgetCompletionHandOffUnlessOn("tB");
			expect(isCompletionHandOffTarget("tA")).toBe(false);
		});

		it("returns nowhere for another task, a hand-off with no origin, or one the user left", () => {
			startCompletionHandOff("tA", fromB);
			expect(takeCompletionReturnRoute("tC", open)).toBeNull();
			startCompletionHandOff("tA", null);
			expect(takeCompletionReturnRoute("tA", open)).toBeNull();
			startCompletionHandOff("tA", fromB);
			forgetCompletionHandOffUnlessOn("tA");
			expect(completionHandOffWantsFocus("tA")).toBe(true);
			forgetCompletionHandOffUnlessOn("tC");
			expect(completionHandOffWantsFocus("tA")).toBe(false);
			expect(takeCompletionReturnRoute("tA", open)).toBeNull();
		});
	});
});
