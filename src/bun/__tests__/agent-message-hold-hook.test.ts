import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { AGENT_MESSAGE_HOLD_IDLE_MS } from "../../shared/agent-message-hold-timing";
import {
	AGENT_MESSAGE_HOOK_ACK_TIMEOUT_MS,
	acknowledgeHookClaim,
	agentMessageHoldKey,
	claimHeldAgentMessagesForHook,
	holdAgentMessage,
	pendingAgentMessageHoldCount,
	resetAgentMessageHolds,
	type HeldAgentMessage,
	type HeldAgentMessageReport,
	type HeldDeliveryResult,
} from "../agent-message-hold";

const KEY = agentMessageHoldKey("tmux", "task-1", "%1");

/** A held message that may go through the hook: typing and the hook receipt are spies. */
function hookable(text: string, extra: Partial<HeldAgentMessage> = {}) {
	const delivered = vi.fn();
	const message = {
		text,
		bytes: text.length,
		deliver: vi.fn<() => HeldDeliveryResult>(() => "landed"),
		submit: vi.fn<() => HeldDeliveryResult>(() => "landed"),
		hook: { text: `inline:${text}`, delivered },
		...extra,
	};
	return { message, delivered };
}

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
	resetAgentMessageHolds();
	vi.useRealTimers();
});

describe("claimHeldAgentMessagesForHook - the hook mailbox", () => {
	it("delivers exactly once when the hook and the release race: the release wins and the hook gets nothing", async () => {
		const { message, delivered } = hookable("one");
		holdAgentMessage(KEY, message, {});
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS);
		// The release has taken the hold synchronously; a hook arriving mid-typing finds nothing.
		await expect(claimHeldAgentMessagesForHook(KEY, 9_000)).resolves.toBeNull();
		expect(message.deliver).toHaveBeenCalledTimes(1);
		// An idle agent's message goes to the typed path after the quiet window.
		expect(message.submit).toHaveBeenCalledTimes(1);
		expect(delivered).not.toHaveBeenCalled();
	});

	it("delivers exactly once when the hook wins the race: the timer that fires next types nothing", async () => {
		const { message, delivered } = hookable("one");
		holdAgentMessage(KEY, message, {});
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS - 1);
		const claim = claimHeldAgentMessagesForHook(KEY, 9_000);
		await vi.advanceTimersByTimeAsync(1);
		const taken = await claim;
		expect(taken).toMatchObject({ messages: 1, notices: [] });
		acknowledgeHookClaim(taken!.claimId);
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS);
		expect(message.deliver).not.toHaveBeenCalled();
		expect(delivered).toHaveBeenCalledTimes(1);
	});

	it("holds a claim again when the hook never confirms it, so a killed hook costs no message", async () => {
		const { message, delivered } = hookable("one");
		holdAgentMessage(KEY, message, {});
		await expect(claimHeldAgentMessagesForHook(KEY, 9_000)).resolves.toMatchObject({ messages: 1 });
		expect(pendingAgentMessageHoldCount()).toBe(0);

		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOOK_ACK_TIMEOUT_MS);
		expect(pendingAgentMessageHoldCount()).toBe(1);
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS);
		expect(message.deliver).toHaveBeenCalledTimes(1);
		expect(message.submit).toHaveBeenCalledTimes(1);
		expect(delivered).not.toHaveBeenCalled();
	});

	it("drops and reports a message whose bound agent is gone, and never types it", async () => {
		const reports: HeldAgentMessageReport[] = [];
		const { message, delivered } = hookable("one", {
			verify: async () => "the addressed agent is no longer running",
			report: (event) => reports.push(event),
		});
		holdAgentMessage(KEY, message, {});
		await expect(claimHeldAgentMessagesForHook(KEY, 9_000)).resolves.toBeNull();
		expect(delivered).not.toHaveBeenCalled();
		expect(reports).toEqual([{ kind: "dropped", messages: 1, why: "the addressed agent is no longer running" }]);
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS * 2);
		expect(message.deliver).not.toHaveBeenCalled();
	});
});
