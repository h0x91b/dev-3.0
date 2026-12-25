import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import {
	AGENT_MESSAGE_HOLD_CEILING_MS,
	AGENT_MESSAGE_HOLD_HUMAN_IDLE_MS,
	AGENT_MESSAGE_HOLD_IDLE_MS,
} from "../../shared/agent-message-hold-timing";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { agentMessageHoldKey, deferHeldAgentMessagesForTask, flushHeldAgentMessagesForTask, holdAgentMessage as holdAgentMessageWithText, pendingAgentMessageHoldCount, resetAgentMessageHolds, type HeldAgentMessage, type HeldDeliveryResult, type HeldMessageBatch, agentMessageHeldBehindPrompt } from "../agent-message-hold";

/** Most cases here are about timing, not matching, so their messages carry no text. */
function holdAgentMessage(key: string, message: Omit<HeldAgentMessage, "text"> & { text?: string }, context: Record<string, string>) {
	return holdAgentMessageWithText(key, { text: "", ...message }, context);
}

const KEY = agentMessageHoldKey("tmux", "task-1", "%1");
const OTHER = agentMessageHoldKey("tmux", "task-1", "%2");

/** A message whose text lands and whose Enter is recorded, both as spies. */
function message() {
	return { deliver: vi.fn<() => HeldDeliveryResult>(() => "landed"), bytes: 0, submit: vi.fn<() => HeldDeliveryResult>(() => "landed") };
}

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
	resetAgentMessageHolds();
	agentPromptLedger.reset();
	vi.useRealTimers();
});

describe("holdAgentMessage — the idle window", () => {
	it("types nothing on arrival and lands once the pane has been quiet", async () => {
		const one = message();
		expect(holdAgentMessage(KEY, one, {})).toBe(AGENT_MESSAGE_HOLD_IDLE_MS);

		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS - 1);
		expect(one.deliver).not.toHaveBeenCalled();
		expect(one.submit).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(one.deliver).toHaveBeenCalledTimes(1);
		expect(one.submit).toHaveBeenCalledTimes(1);
		expect(pendingAgentMessageHoldCount()).toBe(0);
	});
});

describe("deferHeldAgentMessagesForTask — the user is typing", () => {
	it("has NO ceiling: typing without pause holds the message indefinitely, even while messages keep arriving", async () => {
		// The user's half-written line outranks every deadline. Twice the ceiling of
		// continuous typing must still not paste a peer's text into it.
		const item = message();
		holdAgentMessage(KEY, item, {});
		let elapsed = 0;
		while (elapsed < AGENT_MESSAGE_HOLD_CEILING_MS * 2) {
			await vi.advanceTimersByTimeAsync(1_000);
			elapsed += 1_000;
			if (elapsed % 5_000 === 0) holdAgentMessage(KEY, message(), {});
			deferHeldAgentMessagesForTask("task-1");
		}
		expect(item.deliver).not.toHaveBeenCalled();

		// It is a hold, not a leak: a long enough silence still releases it.
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_HUMAN_IDLE_MS);
		expect(item.submit).toHaveBeenCalledTimes(0);
		expect(item.deliver).toHaveBeenCalledTimes(1);
	});
});

describe("flushHeldAgentMessagesForTask — the user submitted his own line", () => {
	it("lands this task's holds at once and exactly once, leaving another task's alone", async () => {
		const one = message();
		const two = message();
		const stranger = message();
		holdAgentMessage(KEY, one, {});
		holdAgentMessage(OTHER, two, {});
		holdAgentMessage(agentMessageHoldKey("tmux", "task-2", "%1"), stranger, {});
		deferHeldAgentMessagesForTask("task-1");

		expect(flushHeldAgentMessagesForTask("task-1")).toBe(2);
		await vi.advanceTimersByTimeAsync(0);
		expect(one.submit).toHaveBeenCalledTimes(1);
		expect(two.submit).toHaveBeenCalledTimes(1);
		expect(stranger.deliver).not.toHaveBeenCalled();
		expect(pendingAgentMessageHoldCount()).toBe(1);

		// The window cannot fire a flushed message again.
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS * 3);
		expect(one.deliver).toHaveBeenCalledTimes(1);
		expect(one.submit).toHaveBeenCalledTimes(1);
	});
});

// A pane the user scrolled up (tmux copy mode) refuses keys but is still the same pane.
// The hold used to be deleted on that refusal, so the message vanished (C5).
describe("a scrolled-up pane defers the hold instead of dropping it", () => {
	/** Answers with `results` in order, then keeps answering with the last one. */
	function scripted(name: string, results: HeldDeliveryResult[], order: string[]) {
		let call = 0;
		return (separator: string): HeldDeliveryResult => {
			const result = results[Math.min(call++, results.length - 1)] ?? "landed";
			order.push(`${result}:${JSON.stringify(separator)}${name}`);
			return result;
		};
	}

	it("keeps the message, retries each quiet window, and delivers it once", async () => {
		const order: string[] = [];
		const submit = vi.fn<() => HeldDeliveryResult>(() => "landed");
		holdAgentMessage(KEY, { deliver: scripted("a", ["deferred", "deferred", "landed"], order), bytes: 0, submit }, {});

		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS);
		expect(pendingAgentMessageHoldCount()).toBe(1);
		expect(submit).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS * 2);
		expect(order).toEqual(['deferred:""a', 'deferred:""a', 'landed:""a']);
		expect(submit).toHaveBeenCalledTimes(1);
		expect(pendingAgentMessageHoldCount()).toBe(0);

		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS * 4);
		expect(order).toHaveLength(3);
		expect(submit).toHaveBeenCalledTimes(1);
	});
});

// Putting leftovers back used to `holds.set` over a hold that started while the release
// was typing, so that newer message was never typed (C6). The same seam re-queues a
// scrolled-up pane's messages, so both paths are covered here.
describe("leftovers never overwrite a hold that started during the release", () => {
	it("a split burst keeps a message that arrived while its first turn was typing", async () => {
		const order: string[] = [];
		const submit = vi.fn<() => HeldDeliveryResult>(() => (order.push("enter"), "landed"));
		const late = { deliver: vi.fn<() => HeldDeliveryResult>(() => (order.push("late"), "landed")), bytes: 10, submit };
		holdAgentMessage(KEY, {
			deliver: () => {
				order.push("a");
				holdAgentMessage(KEY, late, {});
				return "landed";
			},
			bytes: 600,
			submit,
		}, {});
		holdAgentMessage(KEY, { deliver: () => (order.push("b"), "landed"), bytes: 600, submit }, {});

		await vi.runAllTimersAsync();
		expect(order).toEqual(["a", "enter", "b", "late", "enter"]);
		expect(late.deliver).toHaveBeenCalledTimes(1);
		expect(pendingAgentMessageHoldCount()).toBe(0);
	});
});

// A turn whose text landed but whose Enter was refused leaves agent text in the box,
// and the user may type a draft behind it. Any Enter dev3 sends would submit that draft,
// so the turn is stranded: only a prompt-submit hook containing the landed text frees it.
describe("a stranded turn is never submitted by dev3", () => {
	const A = "<dev3-ai-message>first peer report, long enough to match</dev3-ai-message>";

	/** A message whose delivery answers `results` in order (then the last one), with its text recorded. */
	function scriptedMessage(text: string, results: HeldDeliveryResult[], order: string[], extra: Partial<HeldAgentMessage> = {}) {
		let call = 0;
		return {
			text,
			bytes: 10,
			deliver: (separator: string): HeldDeliveryResult => {
				const result = results[Math.min(call++, results.length - 1)] ?? "landed";
				order.push(`${result}:${JSON.stringify(separator)}${text.slice(17).split(" ")[0]}`);
				return result;
			},
			submit: (): HeldDeliveryResult => (order.push("enter"), "landed"),
			...extra,
		};
	}

	/** Text lands, then the Enter is refused (the user scrolled up in the gap). */
	function strandOneTurn(order: string[], extra: Partial<HeldAgentMessage> = {}) {
		const reports: unknown[] = [];
		const submit = vi.fn<() => HeldDeliveryResult>()
			.mockImplementationOnce(() => (order.push("enter:deferred"), "deferred"))
			.mockImplementation(() => (order.push("enter"), "landed"));
		holdAgentMessageWithText(KEY, { ...scriptedMessage(A, ["landed"], order), submit, report: (e) => reports.push(e), ...extra }, {});
		return { submit, reports };
	}

	it("sends no Enter through every window, the ceiling, the user's typing and a raw Enter", async () => {
		const order: string[] = [];
		const { submit, reports } = strandOneTurn(order);
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS);
		expect(order).toEqual(['landed:""first', "enter:deferred"]);
		expect(reports).toEqual([{ kind: "stranded", waiting: 0 }]);

		deferHeldAgentMessagesForTask("task-1");
		// A keystroke Enter may have gone to copy mode, a picker or another pane.
		expect(flushHeldAgentMessagesForTask("task-1")).toBe(0);
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_CEILING_MS + AGENT_MESSAGE_HOLD_HUMAN_IDLE_MS * 3);
		expect(submit).toHaveBeenCalledTimes(1);
		expect(pendingAgentMessageHoldCount()).toBe(1);
	});
});

describe("a backlog past one read goes out as ONE batch turn", () => {
	/** A held message with a real text, recording whether it was ever typed on its own. */
	function envelope(n: number, bytes = 650, typed: string[] = []) {
		return {
			text: `message ${n}`,
			bytes,
			deliver: vi.fn<(separator: string) => HeldDeliveryResult>(() => (typed.push(`message ${n}`), "landed")),
			submit: vi.fn<() => HeldDeliveryResult>(() => "landed"),
		};
	}

	/** An adapter batch that records every call and types a pointer naming how many it carries. */
	function batcher(result: (texts: string[]) => HeldDeliveryResult = () => "landed") {
		const calls: string[][] = [];
		const typed: string[] = [];
		const batch = vi.fn(async (texts: string[]): Promise<HeldMessageBatch> => {
			calls.push(texts);
			const text = `pointer to ${texts.length} (${calls.length})`;
			return { text, bytes: 250, path: `/task/messages/burst-${calls.length}.md`, deliver: () => {
				const outcome = result(texts);
				if (outcome === "landed") typed.push(text);
				return outcome;
			} };
		});
		return { batch, calls, typed };
	}

	it("sends 33 held messages as one pointer and one Enter, one human window after the keystroke", async () => {
		// The Seq 22 incident: 33 envelopes of ~650 bytes behind one keystroke took ~33 min.
		const { batch, calls, typed } = batcher();
		const singles: string[] = [];
		const items = Array.from({ length: 33 }, (_, i) => ({ ...envelope(i + 1, 650, singles), batch }));
		for (const item of items) holdAgentMessage(KEY, item, {});
		deferHeldAgentMessagesForTask("task-1");

		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_HUMAN_IDLE_MS);

		expect(calls).toEqual([items.map((item) => item.text)]);
		expect(typed).toEqual(["pointer to 33 (1)"]);
		expect(singles).toEqual([]);
		expect(items.reduce((n, item) => n + item.submit.mock.calls.length, 0)).toBe(1);
		expect(pendingAgentMessageHoldCount()).toBe(0);
	});
});

describe("a pane showing a prompt gets nothing typed into it (#2342)", () => {
	/** A Claude permission menu in `paneId` of task-1, raised the way the hooks report it. */
	function openPrompt(paneId = "%1", toolUseId = "toolu_1") {
		agentPromptLedger.claudePreToolUse({ taskId: "task-1", sessionId: "s1", paneId, toolName: "Bash", toolUseId });
		agentPromptLedger.claudePermissionRequest({ taskId: "task-1", sessionId: "s1", paneId, toolName: "Bash" });
	}

	it("holds the message across quiet windows and the ceiling while the prompt is open", async () => {
		openPrompt();
		const one = message();
		holdAgentMessage(KEY, one, {});
		expect(agentMessageHeldBehindPrompt(KEY)).toBe(true);

		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_CEILING_MS * 5);
		expect(one.deliver).not.toHaveBeenCalled();
		expect(one.submit).not.toHaveBeenCalled();
		expect(pendingAgentMessageHoldCount()).toBe(1);
	});
});
