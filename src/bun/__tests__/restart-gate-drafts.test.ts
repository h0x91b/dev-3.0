/**
 * The restart gate against unsent chat drafts, with the host's real heartbeat reading as its probes and a fake clock.
 * Pages are simulated by the beats they send: whether a draft exists and how long since their last input, never text.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../data", () => ({ getProject: vi.fn(), addTaskFocusMs: vi.fn() }));
vi.mock("../user-activity", () => ({ getUserIdleSeconds: vi.fn() }));

import { DRAFT_HOLDER_STALE_MS, forgetClientBeat, msUntilClientsQuiet, pagesHoldingDrafts, recordClientBeat, resetClientBeats } from "../focus-tracker";
import { CONSENT_SETTLE_MS, RESTART_TYPING_QUIET_MS, RestartGate } from "../restart-gate";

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
		{ clientId: id, visible: !page.hidden, desktop: true, focused: !page.hidden, inputIdleMs: 0, typingIdleMs: page.typedAt === null ? null : now - page.typedAt, unsentDraft: page.draft },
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

	it("the silent update and a deferred click wait for drafts the same way", async () => {
		for (const source of ["update-silent", "update", "update-cli", "move-to-applications"] as const) {
			resetClientBeats();
			pages = new Map();
			const g = gate();
			open("desk", { draft: true, typedAt: Date.now() - 60_000 });
			const turn = g.admit("k")!;
			const perform = restarted();
			g.requestRestart({ source, perform });
			turn.release();
			await wait(5 * 60_000);
			expect(perform, source).not.toHaveBeenCalled();
			expect(g.state().drafts, source).toBe(1);
		}
	});

	it("keeps a hidden window's draft though it beats once a minute; lets go of a page gone silent or closed", async () => {
		const g = gate();
		open("hidden", { draft: true, hidden: true, typedAt: Date.now() - 60_000 });
		open("closed", { draft: true, typedAt: Date.now() - 60_000 });
		const perform = restarted();
		expect(g.requestRestart({ source: "update-silent", perform }).state).toBe("deferred");
		await wait(5 * 60_000);
		expect(g.state().drafts).toBe(2);

		forgetClientBeat("closed"); // pagehide: the page said goodbye, its draft went with it
		pages.get("closed")!.gone = true;
		await wait(2_000);
		expect(g.state().drafts).toBe(1);

		pages.get("hidden")!.gone = true; // crashed without a goodbye
		await wait(DRAFT_HOLDER_STALE_MS - 61_000);
		expect(perform).not.toHaveBeenCalled();
		await wait(62_000);
		expect(perform).toHaveBeenCalledOnce();
	});

	it("an explicit agreement drops the drafts there were, and seals after the short pause when nothing else holds it", async () => {
		const g = gate();
		open("desk", { draft: true, typedAt: Date.now() - 60_000 });
		const perform = restarted();
		expect(g.requestRestart({ source: "update", perform }).state).toBe("deferred");
		expect(g.state().drafts).toBe(1);
		await wait(1_000);
		act("desk", {}); // the click on Restart Anyway, beaten just before the agreement lands
		expect(g.discardDrafts("desk")).toBe(true);
		expect(g.state()).toMatchObject({ phase: "restarting", drafts: 0 });
		expect(g.isSealed()).toBe(false);
		const turn = g.admit("harness:p1:t1"); // not sealed yet: a turn started in the pause is waited for
		expect(turn).not.toBeNull();
		turn!.release();
		await vi.advanceTimersByTimeAsync(CONSENT_SETTLE_MS - 100);
		expect(perform).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(200);
		expect(g.isSealed()).toBe(true);
		expect(perform).toHaveBeenCalledOnce();
	});

	it("an agreement asked for with the restart never shortens the wait for agents", async () => {
		const g = gate();
		open("desk", { draft: true, typedAt: Date.now() - 60_000 });
		const turn = g.admit("harness:p1:t1")!;
		const perform = restarted();
		expect(g.requestRestart({ source: "update", perform, discardDrafts: true })).toEqual({ state: "deferred", working: 1 });
		await wait(10 * 60_000);
		expect(perform).not.toHaveBeenCalled();
		turn.release();
		expect(g.isSealed()).toBe(true);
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

	it("input or a new draft in another tab 100 ms after the agreement is never covered, even when nothing else holds the restart", async () => {
		const g = gate();
		open("desk", { draft: true, typedAt: Date.now() - 60_000 });
		open("tab", { draft: true, typedAt: Date.now() - 60_000 });
		open("other");
		const perform = restarted();
		g.requestRestart({ source: "update", perform });
		await wait(1_000);
		act("desk", {}); // the click that agrees
		expect(g.discardDrafts("desk")).toBe(true);
		expect(g.isSealed()).toBe(false);
		await vi.advanceTimersByTimeAsync(100);
		act("tab", {}); // keeps typing into its draft 100 ms later
		act("other", { draft: true }); // a draft begun 100 ms later
		await wait(RESTART_TYPING_QUIET_MS + 5_000);
		expect(perform).not.toHaveBeenCalled();
		expect(g.state().drafts).toBe(2);
		act("tab", { draft: false });
		act("other", { draft: false });
		await wait(RESTART_TYPING_QUIET_MS + 2_000);
		expect(perform).toHaveBeenCalledOnce();
	});

	it("with nothing else holding it, the agreement restarts once after a short pause, and the agreeing page's own late click beat does not hold it", async () => {
		const g = gate();
		open("desk", { draft: true, typedAt: Date.now() - 60_000 });
		open("tab", { draft: true, typedAt: Date.now() - 60_000, hidden: true });
		const perform = restarted();
		g.requestRestart({ source: "update-auto", perform });
		await wait(RESTART_TYPING_QUIET_MS);
		expect(g.state().drafts).toBe(2);
		expect(g.discardDrafts("desk")).toBe(true);
		expect(g.state().phase).toBe("restarting");
		await vi.advanceTimersByTimeAsync(200);
		act("desk", {}); // its click, beaten just after the agreement landed
		await wait(CONSENT_SETTLE_MS + 500);
		expect(perform).toHaveBeenCalledOnce();
	});

	it("a keystroke in another page during the pause, even one the 1 s throttle delays to the next beat, holds the restart", async () => {
		const g = gate();
		open("desk", { draft: true, typedAt: Date.now() - 60_000 });
		open("tab", { draft: true, typedAt: Date.now() - 60_000 });
		const perform = restarted();
		g.requestRestart({ source: "update", perform });
		await wait(1_000);
		expect(g.discardDrafts("desk")).toBe(true);
		await vi.advanceTimersByTimeAsync(100);
		pages.get("tab")!.typedAt = Date.now(); // typed, but its beat goes out only up to a second later
		await vi.advanceTimersByTimeAsync(1_000);
		beat("tab");
		await wait(CONSENT_SETTLE_MS + RESTART_TYPING_QUIET_MS + 2_000);
		expect(perform).not.toHaveBeenCalled();
		expect(g.state().drafts).toBe(1);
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

	it("a draft that appears in the instant the typing wait ends still holds it", async () => {
		const g = gate();
		open("desk");
		const perform = restarted();
		act("desk", {});
		g.requestRestart({ source: "update-auto", perform });
		await wait(RESTART_TYPING_QUIET_MS - 500);
		// A file dropped in: no key, but a draft change, which the page reports at once and counts as input.
		act("desk", { draft: true });
		await wait(5 * 60_000);
		expect(perform).not.toHaveBeenCalled();
		expect(g.state().drafts).toBe(1);
	});
});
