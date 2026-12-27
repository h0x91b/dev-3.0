/**
 * The restart gate against unsent chat drafts, with the host's real heartbeat reading as its probes and a fake clock.
 * Pages are simulated by the beats they send: whether a draft exists and how long since their last input, never text.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../data", () => ({ getProject: vi.fn(), addTaskFocusMs: vi.fn() }));
vi.mock("../user-activity", () => ({ getUserIdleSeconds: vi.fn() }));

import { msUntilClientsQuiet, pagesHoldingDrafts, recordClientBeat, resetClientBeats } from "../focus-tracker";
import { RESTART_TYPING_QUIET_MS, RestartGate } from "../restart-gate";

interface Page {
	draft: boolean;
	typedAt: number | null;
	/** A hidden window's timers run about once a minute. */
	hidden: boolean;
	gone: boolean;
	lastBeatAt: number;
}

let pages: Map<string, Page>;

function beat(id: string): void {
	const page = pages.get(id)!;
	const now = Date.now();
	page.lastBeatAt = now;
	recordClientBeat(
		{ clientId: id, visible: !page.hidden, desktop: true, focused: !page.hidden, inputIdleMs: 0, typingIdleMs: page.typedAt === null ? null : now - page.typedAt, unsavedInput: page.draft },
		now,
	);
}

function open(id: string, state: Partial<Page> = {}): void {
	pages.set(id, { draft: false, typedAt: null, hidden: false, gone: false, lastBeatAt: 0, ...state });
	beat(id);
}

/** The user does something in a page; the page beats at once, as the renderer does on input or a draft change. */
function act(id: string, change: Partial<Page>): void {
	Object.assign(pages.get(id)!, { typedAt: Date.now(), ...change });
	beat(id);
}

/** Time passes in 500 ms steps; each page beats on its own cadence (2 s visible, 60 s hidden), until it is gone. */
async function wait(ms: number): Promise<void> {
	for (let left = ms; left > 0; left -= 500) {
		await vi.advanceTimersByTimeAsync(Math.min(500, left));
		for (const [id, page] of pages) if (!page.gone && Date.now() - page.lastBeatAt >= (page.hidden ? 60_000 : 2_000)) beat(id);
	}
}

function gate() {
	return new RestartGate({
		now: () => Date.now(),
		stuckMs: 60 * 60_000,
		untilQuiet: (now, since, by) => msUntilClientsQuiet(RESTART_TYPING_QUIET_MS, now, since, by),
		draftsHeld: pagesHoldingDrafts,
	});
}

const restarted = () => vi.fn(async () => ({ restarting: true }));

beforeEach(() => {
	vi.useFakeTimers({ now: 1_000_000 });
	resetClientBeats();
	pages = new Map();
});

afterEach(() => vi.useRealTimers());

describe("a restart waits for unsent chat drafts", () => {
	it("holds an automatic restart past the 30 s quiet window, says how many pages, and runs once after the draft is sent", async () => {
		const g = gate();
		open("desk");
		open("tab");
		const turn = g.admit("harness:p1:t1")!;
		const perform = restarted();
		g.requestRestart({ source: "update-auto", perform });
		act("desk", { draft: true });
		act("tab", { draft: true }); // attachments with no text are a draft too: the page reports the same flag
		turn.release();
		expect(g.state()).toMatchObject({ phase: "waiting", working: 0, typing: true, drafts: 0 });

		await wait(RESTART_TYPING_QUIET_MS + 1_000);
		expect(g.state()).toMatchObject({ phase: "waiting", typing: false, drafts: 2 });
		await wait(10 * 60_000);
		expect(perform).not.toHaveBeenCalled();

		act("tab", { draft: false });
		await wait(RESTART_TYPING_QUIET_MS + 1_000);
		expect(g.state().drafts).toBe(1);
		expect(perform).not.toHaveBeenCalled();

		act("desk", { draft: false }); // sent: the draft goes, and the send itself is input
		await wait(RESTART_TYPING_QUIET_MS - 1_000);
		expect(perform).not.toHaveBeenCalled();
		await wait(2_000);
		expect(perform).toHaveBeenCalledOnce();
		await wait(5 * 60_000);
		expect(perform).toHaveBeenCalledOnce();
	});

	it("the agreement does not cover input after it: more typing, a new draft in another page, or a new draft after a send", async () => {
		const g = gate();
		open("desk", { draft: true, typedAt: Date.now() - 60_000 });
		open("tab");
		open("other");
		const turn = g.admit("harness:p1:t1")!;
		const perform = restarted();
		g.requestRestart({ source: "update", perform });
		await wait(1_000);
		expect(g.discardDrafts("desk")).toBe(true);

		await wait(2_000);
		act("desk", {}); // kept typing into the agreed draft
		act("tab", { draft: true }); // a draft begun after the agreement
		await wait(5_000);
		act("other", { draft: true });
		act("other", { draft: false }); // sent
		act("other", { draft: true }); // and a fresh one started
		turn.release();
		await wait(RESTART_TYPING_QUIET_MS + 2_000);
		expect(g.state().drafts).toBe(3);
		expect(perform).not.toHaveBeenCalled();
	});

	it("cancel works during the draft wait, and a new turn there is admitted and waited for before drafts are looked at again", async () => {
		const g = gate();
		open("desk", { draft: true, typedAt: Date.now() - 60_000 });
		const perform = restarted();
		g.requestRestart({ source: "update-auto", perform });
		expect(g.state().drafts).toBe(1);

		const turn = g.admit("harness:p2:t2");
		expect(turn).not.toBeNull();
		expect(g.state()).toMatchObject({ working: 1, drafts: 0 });
		act("desk", { draft: false });
		await wait(60_000);
		turn!.release();
		expect(g.isSealed()).toBe(true);

		const second = gate();
		const perform2 = restarted();
		act("desk", { draft: true });
		second.requestRestart({ source: "update-silent", perform: perform2 });
		await wait(RESTART_TYPING_QUIET_MS + 1_000);
		expect(second.state().drafts).toBe(1);
		expect(second.cancel()).toBe(true);
		act("desk", { draft: false });
		await wait(5 * 60_000);
		expect(perform2).not.toHaveBeenCalled();
		expect(second.state()).toMatchObject({ phase: "idle", drafts: 0 });
	});
});
