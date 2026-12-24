import { describe, expect, it } from "vitest";
import { ABORTABLE_TOOLS } from "../../../shared/harness-conversation";
import { ToolCallAborts, USER_ABORTED_DETAIL, USER_ABORTED_NOTE, userAbortedResult } from "../tool-abort";
import { toolResultView } from "../tool-view";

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
	it("leaves tools that cannot stop on their own exactly as they are", () => {
		const aborts = new ToolCallAborts();
		const read = tool("read", async () => ({ content: [] }));
		expect(aborts.wrap(read)).toBe(read);
		// A subagent call ends as it starts the child: the child has a stop of its own.
		expect([...ABORTABLE_TOOLS]).toEqual(["bash", "image_gen"]);
	});

	it("settles an aborted call once, with its partial output and the note, flagged for the view", async () => {
		const aborts = new ToolCallAborts();
		const seen: AbortSignal[] = [];
		const running = aborts.run("call_1", new AbortController().signal, longCall(seen));
		expect(aborts.abort("call_1")).toBe("aborting");
		// A second click on the same call: the same answer, and nothing more happens.
		expect(aborts.abort("call_1")).toBe("aborting");
		const result = await running;
		expect(result.isError).toBe(true);
		expect(result.content?.map((part) => part.text)).toEqual(["line 1\nline 2\n\nCommand aborted", USER_ABORTED_NOTE]);
		expect(result.details).toEqual({ [USER_ABORTED_DETAIL]: true });
		expect(aborts.abort("call_1")).toBe("not-running");
		expect(aborts.has("call_1")).toBe(false);
	});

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

	it("leaves the turn's Stop to its own path: the call is not reported as the user's Abort", async () => {
		const aborts = new ToolCallAborts();
		const turn = new AbortController();
		const running = aborts.run("call_1", turn.signal, longCall([]));
		turn.abort();
		await expect(running).rejects.toThrow("Command aborted");
	});

	it("a call that finished before the abort reached it keeps its real result", async () => {
		const aborts = new ToolCallAborts();
		let done!: () => void;
		const running = aborts.run("call_1", undefined, () => new Promise((resolve) => (done = () => resolve({ content: [{ type: "text", text: "all green" }] }))));
		expect(aborts.abort("call_1")).toBe("aborting");
		done();
		expect(await running).toEqual({ content: [{ type: "text", text: "all green" }] });
	});

	it("keeps a subagent's own result and details, adding the note and the flag", async () => {
		const aborts = new ToolCallAborts();
		const running = aborts.run("call_1", undefined, (signal) =>
			new Promise((resolve) =>
				signal.addEventListener("abort", () => resolve({ content: [{ type: "text", text: "half an answer" }], details: { subagentId: "run-1:sub:1" }, isError: true }), { once: true }),
			),
		);
		aborts.abort("call_1");
		const result = await running;
		expect(result.content?.map((part) => part.text)).toEqual(["half an answer", USER_ABORTED_NOTE]);
		expect(result.details).toEqual({ subagentId: "run-1:sub:1", [USER_ABORTED_DETAIL]: true });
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

	it("forgets an announced call that ended without running, and never holds an abort for an id pi never announced", async () => {
		const aborts = new ToolCallAborts();
		expect(aborts.abort("never")).toBe("not-running");
		aborts.started("refused", "bash");
		aborts.started("read", "read");
		expect(aborts.abort("read")).toBe("not-running");
		expect(aborts.abort("refused")).toBe("aborting");
		aborts.ended("refused");
		expect(aborts.abort("refused")).toBe("not-running");
		// The same id later runs for real (a provider reusing it): the old abort is not waiting for it.
		const seen: AbortSignal[] = [];
		const running = aborts.run("refused", undefined, longCall(seen));
		expect(seen[0]?.aborted).toBe(false);
		expect(aborts.abort("refused")).toBe("aborting");
		expect((await running).details).toEqual({ [USER_ABORTED_DETAIL]: true });
	});

	it("follows a call from its announcement through its run to its end", async () => {
		const aborts = new ToolCallAborts();
		aborts.started("b1", "bash");
		const seen: AbortSignal[] = [];
		const running = aborts.run("b1", new AbortController().signal, longCall(seen));
		expect(aborts.abort("b1")).toBe("aborting");
		await running;
		aborts.ended("b1");
		expect(aborts.abort("b1")).toBe("not-running");
	});

	it("refuses an id two running calls share, and an empty one", async () => {
		const aborts = new ToolCallAborts();
		const seen: AbortSignal[] = [];
		void aborts.run("dup", undefined, longCall(seen)).catch(() => {});
		void aborts.run("dup", undefined, longCall(seen)).catch(() => {});
		expect(aborts.abort("dup")).toBe("ambiguous");
		expect(seen.every((signal) => !signal.aborted)).toBe(true);
		expect(aborts.abort("")).toBe("unknown");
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

describe("toolResultView of a user-aborted call", () => {
	it("marks it aborted, with the partial output and no exit code", () => {
		const view = toolResultView(userAbortedResult("compiled 3 of 9\n\nCommand aborted"), true, { toolName: "bash", durationMs: 4_000 });
		expect(view).toMatchObject({ userAborted: true, isError: true, durationMs: 4_000 });
		expect(view.text).toContain("compiled 3 of 9");
		expect(view.exitCode).toBeUndefined();
		expect(view.notRun).toBeUndefined();
	});

	it("never marks a successful result, even if a stored detail claims it", () => {
		expect(toolResultView({ content: [{ type: "text", text: "ok" }], details: { [USER_ABORTED_DETAIL]: true } }, false, { toolName: "bash" }).userAborted).toBeUndefined();
	});
});
