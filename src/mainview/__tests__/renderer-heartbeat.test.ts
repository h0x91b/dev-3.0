import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../rpc", () => ({
	api: {
		request: {
			rendererHeartbeat: vi.fn(() => Promise.resolve()),
			rendererHeartbeatStop: vi.fn(() => Promise.resolve()),
		},
	},
	isElectrobun: true,
}));

import { heartbeatClientId } from "../heartbeat-client";
import { api } from "../rpc";
import { act, renderHook } from "@testing-library/react";
import { onScreen, startRendererHeartbeat } from "../renderer-heartbeat";
import { AGENT_REQUEST_DIALOG_ATTR, resetUserInputActivity } from "../user-input-activity";
import { queuedAgentRequests, resetUnsolicitedDialogTurn, UNSOLICITED_DIALOG_IDLE_MS, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";
import { artifactInputSeen, artifactViewerClosed, artifactViewerOpened, resetArtifactActivity } from "../artifact-activity";
import { session } from "../terminal-session-stats";
import { registerUnsentDraftSource, unsentDraftsChanged } from "../harness/unsent-drafts";

const heartbeat = api.request.rendererHeartbeat as unknown as ReturnType<typeof vi.fn>;
const heartbeatStop = api.request.rendererHeartbeatStop as unknown as ReturnType<typeof vi.fn>;

function setVisibility(state: "visible" | "hidden") {
	Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
}

let stop: (() => void) | null = null;

beforeEach(() => {
	vi.useFakeTimers();
	heartbeat.mockClear();
	heartbeat.mockImplementation(() => Promise.resolve());
	setVisibility("visible");
	session.liveTerminals = 0;
	session.frameErrorPanes = 0;
	heartbeatStop.mockClear();
	resetArtifactActivity();
	resetUserInputActivity();
	resetUnsolicitedDialogTurn(UNSOLICITED_DIALOG_IDLE_MS);
});

afterEach(() => {
	stop?.();
	stop = null;
	vi.useRealTimers();
});

describe("startRendererHeartbeat", () => {
	it("beats immediately and then on the interval", () => {
		stop = startRendererHeartbeat("win-a");
		expect(heartbeat).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(2_000);
		expect(heartbeat).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(4_000);
		expect(heartbeat).toHaveBeenCalledTimes(4);
	});

	it("carries the gap it measured and the terminals on screen", () => {
		session.liveTerminals = 3;
		session.frameErrorPanes = 1;
		stop = startRendererHeartbeat("win-a");

		vi.advanceTimersByTime(9_000);
		const calls = heartbeat.mock.calls;
		const last = calls[calls.length - 1][0];
		expect(last).toMatchObject({ clientId: "win-a", visible: true, terminals: 3, frameErrorPanes: 1 });
		expect(last.sinceLastBeatMs).toBeGreaterThan(0);
	});

	it("beats once more on the way to hidden, so silence reads as throttling", () => {
		stop = startRendererHeartbeat("win-a");
		heartbeat.mockClear();

		setVisibility("hidden");
		document.dispatchEvent(new Event("visibilitychange"));

		expect(heartbeat).toHaveBeenCalledTimes(1);
		expect(heartbeat.mock.calls[0][0]).toMatchObject({ visible: false, hiddenSinceLastBeat: true });
	});

	it("stops marking gaps as hidden once the window is back on screen", () => {
		stop = startRendererHeartbeat("win-a");
		setVisibility("hidden");
		document.dispatchEvent(new Event("visibilitychange"));
		setVisibility("visible");
		document.dispatchEvent(new Event("visibilitychange"));
		heartbeat.mockClear();

		// First beat back covers the hidden stretch; the next one is clean again.
		vi.advanceTimersByTime(2_000);
		expect(heartbeat.mock.calls[0][0]).toMatchObject({ visible: true, hiddenSinceLastBeat: false });
	});

	it("survives a backend that rejects — diagnostics never break the app", () => {
		heartbeat.mockImplementation(() => Promise.reject(new Error("rpc down")));
		stop = startRendererHeartbeat("win-a");
		expect(() => vi.advanceTimersByTime(6_000)).not.toThrow();
	});

	it("carries coarse artifact presence, and nothing about the artifact itself", () => {
		stop = startRendererHeartbeat("win-a");
		expect(heartbeat.mock.calls[0][0]).toMatchObject({ desktop: true, artifactOpen: false, artifactIdleMs: null });

		artifactViewerOpened();
		vi.advanceTimersByTime(2_000);
		const open = heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0];
		expect(open).toMatchObject({ artifactOpen: true });
		expect(Object.keys(open).sort()).toEqual([
			"animationFrameAgeMs", "artifactIdleMs", "artifactInputIdleMs", "artifactOpen", "clientId", "desktop", "focused", "frameErrorPanes",
			"heldRequestIds", "hiddenSinceLastBeat", "inputIdleMs", "projectId", "sinceLastBeatMs", "taskId", "terminals", "typingIdleMs", "unsentDraft", "viewport", "visible",
		]);

		artifactViewerClosed();
		vi.advanceTimersByTime(2_000);
		const closed = heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0];
		expect(closed).toMatchObject({ artifactOpen: false });
		// Still recently an artifact window: the age is what says how recently.
		expect(closed.artifactIdleMs).not.toBeNull();
	});

	it("carries how long since this page saw input, and the task on screen", () => {
		onScreen.projectId = "p1";
		onScreen.taskId = "t1";
		try {
			stop = startRendererHeartbeat("win-a");
			// Untouched since load — a reload by the watchdog is not attention.
			expect(heartbeat.mock.calls[0][0]).toMatchObject({ projectId: "p1", taskId: "t1" });
			expect(heartbeat.mock.calls[0][0].inputIdleMs).toBeGreaterThan(60_000);

			// Captured even when the target stops propagation (a terminal eating its keys).
			const target = document.createElement("div");
			document.body.appendChild(target);
			target.addEventListener("keydown", (e) => e.stopPropagation());
			target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
			vi.advanceTimersByTime(2_000);
			expect(heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0]).toMatchObject({ inputIdleMs: 2_000 });

			window.dispatchEvent(new Event("wheel"));
			vi.advanceTimersByTime(2_000);
			expect(heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0]).toMatchObject({ inputIdleMs: 2_000 });
			target.remove();
		} finally {
			onScreen.projectId = null;
			onScreen.taskId = null;
		}
	});

	it("ignores a pointermove whose cursor did not move — content scrolling under it", () => {
		const move = (x: number, y: number) => window.dispatchEvent(new MouseEvent("pointermove", { screenX: x, screenY: y }));
		const lastIdle = () => heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0].inputIdleMs;
		stop = startRendererHeartbeat("win-a");
		move(10, 10);
		vi.advanceTimersByTime(4_000);
		move(10, 10); // terminal output scrolled beneath a parked cursor
		vi.advanceTimersByTime(2_000);
		expect(lastIdle()).toBe(6_000);
		move(11, 10);
		vi.advanceTimersByTime(2_000);
		expect(lastIdle()).toBe(2_000);
	});

	it("reports the restart's typing idle and beats at once on a key, at most once a second", () => {
		const last = () => heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0];
		stop = startRendererHeartbeat("win-a");
		expect(last().typingIdleMs).toBeNull();
		vi.advanceTimersByTime(4_000);
		const before = heartbeat.mock.calls.length;
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA" }));
		vi.advanceTimersByTime(0);
		expect(heartbeat).toHaveBeenCalledTimes(before + 1);
		expect(last().typingIdleMs).toBe(0); // the key is still down
		window.dispatchEvent(new KeyboardEvent("keyup", { key: "a", code: "KeyA" }));
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", code: "KeyB" }));
		window.dispatchEvent(new KeyboardEvent("keyup", { key: "b", code: "KeyB" }));
		vi.advanceTimersByTime(0);
		expect(heartbeat).toHaveBeenCalledTimes(before + 1);
		vi.advanceTimersByTime(2_000);
		expect(last().typingIdleMs).toBe(2_000);
	});

	it("a key inside the one-second gap is told when the gap ends, not at the next two-second beat", () => {
		const last = () => heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0];
		stop = startRendererHeartbeat("win-a");
		vi.advanceTimersByTime(500);
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA" }));
		window.dispatchEvent(new KeyboardEvent("keyup", { key: "a", code: "KeyA" }));
		vi.advanceTimersByTime(300);
		const before = heartbeat.mock.calls.length;
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", code: "KeyB" }));
		window.dispatchEvent(new KeyboardEvent("keyup", { key: "b", code: "KeyB" }));
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "c", code: "KeyC" }));
		window.dispatchEvent(new KeyboardEvent("keyup", { key: "c", code: "KeyC" }));
		vi.advanceTimersByTime(699);
		expect(heartbeat).toHaveBeenCalledTimes(before);
		vi.advanceTimersByTime(1);
		expect(heartbeat).toHaveBeenCalledTimes(before + 1); // one trailing beat for both keys, at 1.5 s
		expect(last().typingIdleMs).toBe(700);
	});

	it("names this page to the restart gate while it beats, and forgets it once stopped", () => {
		stop = startRendererHeartbeat("win-a");
		expect(heartbeatClientId()).toBe("win-a");
		stop();
		stop = null;
		expect(heartbeatClientId()).toBeNull();
	});

	it("says only whether a chat holds unsent input, and beats at once when that changes, not on every keystroke", () => {
		const last = () => heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0];
		let held: { chatKey: string; kind: "text" }[] = [];
		const unregister = registerUnsentDraftSource(() => held);
		try {
			stop = startRendererHeartbeat("win-a");
			expect(last().unsentDraft).toBe(false);
			const before = heartbeat.mock.calls.length;
			held = [{ chatKey: "t1", kind: "text" }];
			unsentDraftsChanged();
			unsentDraftsChanged();
			vi.advanceTimersByTime(0);
			expect(heartbeat).toHaveBeenCalledTimes(before + 1);
			expect(last().unsentDraft).toBe(true);
			expect(JSON.stringify(last())).not.toContain("t1");
			unsentDraftsChanged(); // more typing into the same draft: the flag did not change
			vi.advanceTimersByTime(0);
			expect(heartbeat).toHaveBeenCalledTimes(before + 1);
			held = [];
			unsentDraftsChanged();
			vi.advanceTimersByTime(0);
			expect(heartbeat).toHaveBeenCalledTimes(before + 2);
			expect(last().unsentDraft).toBe(false);
		} finally {
			unregister();
		}
	});

	it("counts text input that never sent a keydown (dictation, autocorrect)", () => {
		stop = startRendererHeartbeat("win-a");
		vi.advanceTimersByTime(4_000);
		window.dispatchEvent(new Event("input"));
		vi.advanceTimersByTime(2_000);
		expect(heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0].inputIdleMs).toBe(2_000);
	});

	it("reports input inside an artifact frame apart from this window's own input", () => {
		stop = startRendererHeartbeat("win-a");
		artifactViewerOpened();
		vi.advanceTimersByTime(4_000);
		artifactInputSeen();
		vi.advanceTimersByTime(2_000);
		const last = heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0];
		expect(last.artifactInputIdleMs).toBe(2_000);
		// Forgeable by the artifact, so it never passes for this window's own input.
		expect(last.inputIdleMs).toBeGreaterThan(60_000);
	});

	it("ignores artifact input with no viewer open or the page hidden — artifact script can forge it", () => {
		stop = startRendererHeartbeat("win-a");
		const lastIdle = () => heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0].artifactInputIdleMs;
		vi.advanceTimersByTime(4_000);
		artifactInputSeen(); // no viewer open
		vi.advanceTimersByTime(2_000);
		expect(lastIdle()).toBeGreaterThan(60_000);
		artifactViewerOpened();
		setVisibility("hidden");
		artifactInputSeen();
		setVisibility("visible");
		vi.advanceTimersByTime(2_000);
		expect(lastIdle()).toBeGreaterThan(60_000);
	});

	describe("agent requests held off screen", () => {
		const lastHeld = () => heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0].heldRequestIds;

		it("names queued requests while the user's typing keeps them off screen, and stops once the user is quiet", () => {
			queuedAgentRequests.ids = ["req-1", "req-2"];
			stop = startRendererHeartbeat("win-a");
			expect(lastHeld()).toEqual([]);

			window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
			vi.advanceTimersByTime(2_000);
			expect(lastHeld()).toEqual(["req-1", "req-2"]);

			vi.advanceTimersByTime(UNSOLICITED_DIALOG_IDLE_MS);
			expect(lastHeld()).toEqual([]);
		});

		it("keeps naming a launch for the 15 s after a held key is released, past the short step", () => {
			queuedAgentRequests.ids = ["req-1"];
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true }));
			const launch = renderHook(() => useUnsolicitedDialogTurn("req-1", true, false, { boundedWait: true }));
			stop = startRendererHeartbeat("win-a");
			act(() => { vi.advanceTimersByTime(30_000); });
			window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", code: "AltLeft" }));
			act(() => { vi.advanceTimersByTime(10_000); });
			expect(lastHeld()).toEqual(["req-1"]);
			act(() => { vi.advanceTimersByTime(UNSOLICITED_DIALOG_IDLE_MS); });
			expect(lastHeld()).toEqual([]);
			launch.unmount();
		});

		it("keeps naming a launch past its 45 s limit while Option is held", () => {
			queuedAgentRequests.ids = ["req-1"];
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true }));
			const launch = renderHook(() => useUnsolicitedDialogTurn("req-1", true, false, { boundedWait: true }));
			stop = startRendererHeartbeat("win-a");
			act(() => { vi.advanceTimersByTime(70_000); });
			expect(lastHeld()).toEqual(["req-1"]);
			launch.unmount();
		});

		it("keeps naming a launch queued behind a secret for 12 minutes while the user types every 5 s and the secret never opens", () => {
			queuedAgentRequests.ids = ["secret", "launch"];
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
			const secret = renderHook(() => useUnsolicitedDialogTurn("secret"));
			stop = startRendererHeartbeat("win-a");
			for (let elapsed = 0; elapsed < 12 * 60_000; elapsed += 1_000) {
				if (elapsed % 5_000 === 0) window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
				act(() => { vi.advanceTimersByTime(1_000); });
				expect(lastHeld()).toEqual(["secret", "launch"]);
			}
			expect(secret.result.current).toBe(false);
			secret.unmount();
		});

		it("keeps naming a launch queued behind an open stack for 12 minutes while the user clicks in the stack every 5 s", () => {
			const stack = renderHook(() => useUnsolicitedDialogTurn("batch:1", true, true));
			expect(stack.result.current).toBe(true);
			const dialog = document.body.appendChild(document.createElement("div"));
			dialog.setAttribute(AGENT_REQUEST_DIALOG_ATTR, "");
			queuedAgentRequests.ids = ["launch"];
			stop = startRendererHeartbeat("win-a");
			for (let elapsed = 0; elapsed < 12 * 60_000; elapsed += 1_000) {
				if (elapsed % 5_000 === 0) dialog.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
				act(() => { vi.advanceTimersByTime(1_000); });
				expect(lastHeld()).toEqual(["launch"]);
			}
			dialog.remove();
			stack.unmount();
		});

		it("holds nothing that only waits behind another dialog, so an absent user's launch still approves itself", () => {
			const onScreenDialog = renderHook(() => useUnsolicitedDialogTurn("confirm:1"));
			expect(onScreenDialog.result.current).toBe(true);
			queuedAgentRequests.ids = ["req-1"];
			stop = startRendererHeartbeat("win-a");
			vi.advanceTimersByTime(10 * 60_000);
			expect(lastHeld()).toEqual([]);

			// The user is back and typing in that dialog: still not a reason to hold the queue behind it.
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
			vi.advanceTimersByTime(2_000);
			expect(lastHeld()).toEqual([]);
			onScreenDialog.unmount();
		});
	});

	it("reports stalled animation frames while JavaScript heartbeats continue", () => {
		const raf = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(123);
		try {
			stop = startRendererHeartbeat("win-a");
			vi.advanceTimersByTime(12_000);
			expect(heartbeat.mock.calls[heartbeat.mock.calls.length - 1]?.[0]).toMatchObject({ animationFrameAgeMs: 12_000,
				viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio } });
			expect(raf).toHaveBeenCalledTimes(1);
		} finally { raf.mockRestore(); }
	});

	it("says goodbye when the page goes away, so a close is not read as a freeze", () => {
		stop = startRendererHeartbeat("win-a");
		window.dispatchEvent(new Event("pagehide"));
		expect(heartbeatStop).toHaveBeenCalledWith({ clientId: "win-a" });
	});

	it("stops beating once disposed", () => {
		stop = startRendererHeartbeat("win-a");
		stop();
		stop = null;
		heartbeat.mockClear();

		vi.advanceTimersByTime(10_000);
		setVisibility("hidden");
		document.dispatchEvent(new Event("visibilitychange"));
		expect(heartbeat).not.toHaveBeenCalled();
	});
});
