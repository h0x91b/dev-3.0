import { describe, expect, it } from "vitest";
import { ToolCallAborts, USER_ABORTED_DETAIL, USER_ABORTED_NOTE } from "../tool-abort";

/** A call that runs until its signal aborts, then fails the way pi's bash does: its output so far, then a status. */
function longCall(seen: AbortSignal[], output = "line 1\nline 2") {
	return (signal: AbortSignal) =>
		new Promise<never>((_, reject) => {
			seen.push(signal);
			signal.addEventListener("abort", () => reject(new Error(`${output}\n\nCommand aborted`)), { once: true });
		});
}

const tool = (name: string, execute: (id: string, params: never, signal: AbortSignal | undefined) => Promise<{ content: { type: string; text: string }[]; isError?: boolean }>) => ({ name, label: name, execute });

describe("ToolCallAborts", () => {
	it("aborts only the one call: a sibling of the same batch and the turn keep running", async () => {
		const aborts = new ToolCallAborts();
		const turn = new AbortController();
		const seen: AbortSignal[] = [];
		const first = aborts.run("call_a", turn.signal, longCall(seen));
		let finishSibling!: () => void;
		const sibling = aborts.run("call_b", turn.signal, (signal) => {
			seen.push(signal);
			return new Promise((resolve) => (finishSibling = () => resolve({ content: [{ type: "text", text: "sibling ok" }] })));
		});
		aborts.abort("call_a");
		await first;
		expect(seen[1].aborted).toBe(false);
		expect(turn.signal.aborted).toBe(false);
		finishSibling();
		expect(await sibling).toEqual({ content: [{ type: "text", text: "sibling ok" }] });
	});

	it("a call that finished before the abort reached it keeps its real result", async () => {
		const aborts = new ToolCallAborts();
		let done!: () => void;
		const running = aborts.run("call_1", undefined, () => new Promise((resolve) => (done = () => resolve({ content: [{ type: "text", text: "all green" }] }))));
		expect(aborts.abort("call_1")).toBe("aborting");
		done();
		expect(await running).toEqual({ content: [{ type: "text", text: "all green" }] });
	});

	it("reaches a call aborted in the first instant, after pi announced it and before its execute ran: the work never starts", async () => {
		const aborts = new ToolCallAborts();
		aborts.started("early", "bash");
		expect(aborts.abort("early")).toBe("aborting");
		let ran = false;
		const result = await aborts.run("early", new AbortController().signal, async () => {
			ran = true;
			return { content: [{ type: "text", text: "should not run" }] };
		});
		expect(ran).toBe(false);
		expect(result.isError).toBe(true);
		expect(result.details).toEqual({ [USER_ABORTED_DETAIL]: true });
		aborts.ended("early");
		expect(aborts.abort("early")).toBe("not-running");
	});

	it("wraps an abortable tool so its execute gets the call's own signal, linked to the turn's", async () => {
		const aborts = new ToolCallAborts();
		const seen: (AbortSignal | undefined)[] = [];
		const bash = aborts.wrap(tool("bash", (_id, _params, signal) => {
			seen.push(signal);
			return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("Command aborted")), { once: true }));
		}));
		const turn = new AbortController();
		const running = bash.execute("call_1", {} as never, turn.signal);
		expect(seen[0]).not.toBe(turn.signal);
		aborts.abort("call_1");
		expect((await running).content.slice(-1)[0]?.text).toBe(USER_ABORTED_NOTE);
	});
});

