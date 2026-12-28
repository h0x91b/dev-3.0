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

import { api } from "../rpc";
import { act, renderHook } from "@testing-library/react";
import { startRendererHeartbeat } from "../renderer-heartbeat";
import { resetUserInputActivity } from "../user-input-activity";
import { queuedAgentRequests, resetUnsolicitedDialogTurn, UNSOLICITED_DIALOG_IDLE_MS, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";
import { artifactInputSeen, artifactViewerClosed, artifactViewerOpened, resetArtifactActivity } from "../artifact-activity";
import { session } from "../terminal-session-stats";
import { countAttachingTo } from "../harness/unsent-drafts";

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
	it("carries coarse artifact presence, and nothing about the artifact itself", () => {
		stop = startRendererHeartbeat("win-a");
		expect(heartbeat.mock.calls[0][0]).toMatchObject({ desktop: true, artifactOpen: false, artifactIdleMs: null });

		artifactViewerOpened();
		vi.advanceTimersByTime(2_000);
		const open = heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0];
		expect(open).toMatchObject({ artifactOpen: true });
		expect(Object.keys(open).sort()).toEqual([
			"animationFrameAgeMs", "artifactIdleMs", "artifactInputIdleMs", "artifactOpen", "clientId", "desktop", "focused", "frameErrorPanes",
			"heldRequestIds", "hiddenSinceLastBeat", "inputIdleMs", "projectId", "sinceLastBeatMs", "taskId", "terminals", "typingIdleMs", "unsavedInput", "viewport", "visible",
		]);

		artifactViewerClosed();
		vi.advanceTimersByTime(2_000);
		const closed = heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0];
		expect(closed).toMatchObject({ artifactOpen: false });
		// Still recently an artifact window: the age is what says how recently.
		expect(closed.artifactIdleMs).not.toBeNull();
	});

	it("says only whether text here is unsaved, and beats at once when that changes", () => {
		const last = () => heartbeat.mock.calls[heartbeat.mock.calls.length - 1][0];
		stop = startRendererHeartbeat("win-a");
		expect(last().unsavedInput).toBe(false);
		const before = heartbeat.mock.calls.length;
		countAttachingTo("t1", 1);
		countAttachingTo("t1", 1);
		vi.advanceTimersByTime(0);
		expect(heartbeat).toHaveBeenCalledTimes(before + 1);
		expect(last().unsavedInput).toBe(true);
		expect(JSON.stringify(last())).not.toContain("t1");
		countAttachingTo("t1", -2);
		vi.advanceTimersByTime(0);
		expect(last().unsavedInput).toBe(false);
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

		it("keeps naming a launch past its 45 s limit while Option is held", () => {
			queuedAgentRequests.ids = ["req-1"];
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true }));
			const launch = renderHook(() => useUnsolicitedDialogTurn("req-1", true, false, { boundedWait: true }));
			stop = startRendererHeartbeat("win-a");
			act(() => { vi.advanceTimersByTime(70_000); });
			expect(lastHeld()).toEqual(["req-1"]);
			launch.unmount();
		});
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

	// The beat after the goodbye kept a closed page alive for minutes, and its unsent text was not offered again.
	it("sends nothing after its goodbye, until the browser brings the page back", () => {
		stop = startRendererHeartbeat("win-a");
		window.dispatchEvent(new Event("pagehide"));
		heartbeat.mockClear();
		setVisibility("hidden");
		document.dispatchEvent(new Event("visibilitychange"));
		vi.advanceTimersByTime(10_000);
		expect(heartbeat).not.toHaveBeenCalled();
		window.dispatchEvent(new Event("pageshow"));
		expect(heartbeat).toHaveBeenCalledTimes(1);
	});
});
