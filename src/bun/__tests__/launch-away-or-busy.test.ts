import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: () => vi.fn() }));

import { _resetAgentRequestsForTests, createAgentRequest, holdAgentRequestAutoApprove, recordHeldAgentRequests } from "../agent-requests";
import { type RendererBeat, recordRendererHeartbeat, resetRendererWatchdog, startRendererWatchdog } from "../renderer-watchdog";

let hostIdleMs = 0;
let stopWatchdog = () => {};

const beat = (extra: Partial<RendererBeat>): RendererBeat => ({
	clientId: "win", sinceLastBeatMs: 2_000, visible: true, hiddenSinceLastBeat: false, terminals: 0, frameErrorPanes: 0, desktop: true, inputIdleMs: 0, ...extra,
});
const times = { autoApproveAfterMs: 30_000, startWithinMs: 5 * 60_000 };

/** A launch request and how it settled so far. */
function ask(taskId: string, opts: { autoApproveAfterMs: number; startWithinMs?: number } = times) {
	const { requestId, decision } = createAgentRequest("launch", taskId, "proj", opts);
	const asked = { requestId, answer: null as unknown };
	void decision.then((answer) => { asked.answer = answer; });
	return asked;
}

/** The visible page keeps beating and holding what it has not drawn, as with a full-screen viewer open. */
async function pageHolds(ids: string[], ms: number, extra: Partial<RendererBeat> = {}) {
	for (let t = 0; t < ms; t += 2_000) {
		recordRendererHeartbeat(beat(extra));
		recordHeldAgentRequests("win", ids);
		await vi.advanceTimersByTimeAsync(2_000);
	}
}

beforeEach(() => {
	vi.useFakeTimers();
	_resetAgentRequestsForTests();
	resetRendererWatchdog();
	hostIdleMs = 0;
	stopWatchdog = startRendererWatchdog({ hostInputIdleMs: () => hostIdleMs, sleepProbe: async () => "unknown" });
});
afterEach(() => {
	stopWatchdog();
	vi.useRealTimers();
});

describe("a launch whose dialog never opens", () => {
	it("starts after the auto-approve time when nobody is there: a hidden page, or a viewer left open on an idle computer", async () => {
		recordRendererHeartbeat(beat({ visible: false }));
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		const hidden = [ask("a"), ask("b")];
		await vi.advanceTimersByTimeAsync(28_000);
		expect(hidden.map((r) => r.answer)).toEqual([null, null]);
		await vi.advanceTimersByTimeAsync(4_000);
		expect(hidden.map((r) => r.answer)).toEqual([{ approved: true }, { approved: true }]);

		hostIdleMs = 60 * 60_000;
		const behindViewer = ask("c");
		await pageHolds([behindViewer.requestId], 34_000, { inputIdleMs: 60 * 60_000 });
		expect(behindViewer.answer).toEqual({ approved: true });
	});

	it("waits while the user is at the computer, then starts at its own limit and says so", async () => {
		const busy = ask("a");
		const touched = ask("b");
		const noLimit = ask("c", { autoApproveAfterMs: 30_000, startWithinMs: 0 });
		holdAgentRequestAutoApprove(touched.requestId);
		const ids = [busy.requestId, touched.requestId, noLimit.requestId];

		await pageHolds(ids, 4 * 60_000 + 56_000);
		expect(busy.answer).toBeNull();
		await pageHolds(ids, 8_000);
		expect(busy.answer).toEqual({ approved: true, limitPassed: true });
		await pageHolds(ids, 10 * 60_000);
		expect([touched.answer, noLimit.answer]).toEqual([null, null]);
	});
});
