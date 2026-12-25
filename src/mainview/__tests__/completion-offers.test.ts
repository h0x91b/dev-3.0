import { afterEach, describe, expect, it } from "vitest";
import { _resetCompletionOffersForTests, endAgentAsk, hasCompletionOffer, holdMergeOffersForAgentAsk, markCompletionOfferShown, retainAgentAsks, keepTaskOpen, offerCompletion, useCompletionOffers } from "../completion-offers";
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

	it("answers once: a second answer is ignored", async () => {
		const { result } = renderHook(() => useCompletionOffers());
		let answer!: Promise<unknown>;
		act(() => { answer = offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" }); });
		const offer = result.current[0]!;
		act(() => { offer.answer(true); offer.answer(false); });
		await expect(answer).resolves.toBe(true);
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

	it("forgets asks the host no longer lists, so a missed resolution cannot hold merge offers forever", async () => {
		const { result } = renderHook(() => useCompletionOffers());
		act(() => {
			holdMergeOffersForAgentAsk("gone", "t1", 1_000);
			holdMergeOffersForAgentAsk("still", "t2", 1_000);
		});
		act(() => retainAgentAsks(["still"], 2_000));
		act(() => {
			void offerCompletion({ taskId: "t1", projectId: "p1", kind: "merge" });
			void offerCompletion({ taskId: "t2", projectId: "p1", kind: "merge" });
		});
		expect(result.current.map((o) => o.taskId)).toEqual(["t1"]);
	});

	describe("an agent's ask for a task whose merge offer is already on screen", () => {
		async function shownMerge(taskId = "t1") {
			const { result } = renderHook(() => useCompletionOffers());
			let merge!: Promise<unknown>;
			act(() => { merge = offerCompletion({ taskId, projectId: "p1", kind: "merge" }); });
			const offer = result.current.find((o) => o.taskId === taskId)!;
			act(() => markCompletionOfferShown(offer.id));
			return { result, merge, offer };
		}

		function agentAsk(taskId = "t1", signal?: AbortSignal) {
			let agent!: Promise<unknown>;
			act(() => {
				holdMergeOffersForAgentAsk(`req-${taskId}`, taskId);
				agent = offerCompletion({ taskId, projectId: "p1", kind: "agent", signal });
			});
			return agent;
		}

		it("Complete approves the agent and completes nothing through the merge offer", async () => {
			const { merge, offer } = await shownMerge();
			const agent = agentAsk();
			act(() => offer.answer(true));
			await expect(agent).resolves.toBe(true);
			await expect(merge).resolves.toBeNull();
		});

		it("Not now declines both", async () => {
			const { merge, offer } = await shownMerge();
			const agent = agentAsk();
			act(() => offer.answer(false));
			await expect(agent).resolves.toBe(false);
			await expect(merge).resolves.toBe(false);
		});

		it("Complete manually declines the agent and keeps the merge offer's own answer", async () => {
			const { merge, offer } = await shownMerge();
			const agent = agentAsk();
			act(() => offer.answer("manual"));
			await expect(agent).resolves.toBe(false);
			await expect(merge).resolves.toBe("manual");
		});

		it("answers only its own task's ask", async () => {
			const { offer } = await shownMerge("t1");
			const agent1 = agentAsk("t1");
			let settled2 = false;
			const agent2 = agentAsk("t2");
			void agent2.then(() => { settled2 = true; });
			act(() => offer.answer(true));
			await expect(agent1).resolves.toBe(true);
			await Promise.resolve();
			expect(settled2).toBe(false);
			expect(hasCompletionOffer("t2", "agent")).toBe(true);
		});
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
});
