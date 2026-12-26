import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOST_OPTION_POLL_MS, resetHostOptionPoll, setHostOptionProbe } from "../host-option-poll";
import { isWorkKeyHeld, resetUserInputActivity } from "../user-input-activity";
import { LAUNCH_DIALOG_MAX_WAIT_MS, LAUNCH_DIALOG_SHORT_PAUSE_MS, UNSOLICITED_DIALOG_IDLE_MS, resetUnsolicitedDialogTurn, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";
import { resetArtifactActivity } from "../artifact-activity";

type WebviewWindow = Window & { __electrobunWebviewId?: number };
const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");

function Probe({ id, boundedWait = false }: { id: string | null; boundedWait?: boolean }) {
	const turn = useUnsolicitedDialogTurn(id, true, false, { boundedWait, waitForQuiet: true });
	return turn ? <div role="dialog">{id}</div> : null;
}

async function advance(ms: number) {
	await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

/** A probe whose answer the test flips; `calls` counts how often the host was asked. */
function hostOption(initial: boolean) {
	const state = { down: initial, calls: 0 };
	setHostOptionProbe(async () => { state.calls += 1; return state.down; });
	return state;
}

function setDesktopMac(on: boolean) {
	const webviewWindow = window as WebviewWindow;
	if (on) webviewWindow.__electrobunWebviewId = 1;
	else Reflect.deleteProperty(webviewWindow, "__electrobunWebviewId");
	Object.defineProperty(navigator, "platform", { value: on ? "MacIntel" : "Linux x86_64", configurable: true });
}

/** A click: the page is busy, so a waiting dialog stays waiting while the probe is probed. */
function click() {
	act(() => { document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
}

beforeEach(() => {
	vi.useFakeTimers();
	resetHostOptionPoll();
	resetUserInputActivity();
	resetArtifactActivity();
	resetUnsolicitedDialogTurn(UNSOLICITED_DIALOG_IDLE_MS);
	setDesktopMac(true);
});

afterEach(() => {
	resetUnsolicitedDialogTurn(UNSOLICITED_DIALOG_IDLE_MS);
	resetHostOptionPoll();
	setDesktopMac(false);
	if (originalPlatform) Object.defineProperty(navigator, "platform", originalPlatform);
	vi.useRealTimers();
});

describe("a host that says Option is down", () => {
	it("keeps a launch dialog off past the 45 s cap while the host says down, though the page saw no key, and opens it 15 s after the host release", async () => {
		const host = hostOption(true);
		render(<Probe id="launch" boundedWait />);
		await advance(60_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(isWorkKeyHeld(Date.now())).toBe(true);

		host.down = false;
		await advance(HOST_OPTION_POLL_MS);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(LAUNCH_DIALOG_SHORT_PAUSE_MS + 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("drops a page Option hold whose keyup was lost once the host says up, so the launch is not kept off for 10 minutes", async () => {
		hostOption(false);
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true, bubbles: true })); });
		await advance(1);
		render(<Probe id="launch" boundedWait />);
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		await advance(100);
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		await advance(UNSOLICITED_DIALOG_IDLE_MS - 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(1_500);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps a page Option hold when the host probe fails, as a framework that cannot load does", async () => {
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true, bubbles: true })); });
		await advance(1);
		setHostOptionProbe(async () => { throw new Error("no CoreGraphics"); });
		click();
		render(<Probe id="launch" boundedWait />);
		await advance(2_000);
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("never asks in a remote browser tab, or off macOS", async () => {
		setDesktopMac(false);
		Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
		const host = hostOption(true);
		const remote = render(<Probe id="secret" />);
		await advance(5_000);
		expect(host.calls).toBe(0);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		remote.unmount();

		(window as WebviewWindow).__electrobunWebviewId = 1;
		Object.defineProperty(navigator, "platform", { value: "Win32", configurable: true });
		render(<Probe id="secret" />);
		await advance(5_000);
		expect(host.calls).toBe(0);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	/** Sets the host's Option state from `isDown(elapsed)` every 100 ms, clicking each second until `busyUntilMs`, until a dialog shows or `limitMs` passes. */
	async function runUntilShown(host: { down: boolean }, isDown: (elapsed: number) => boolean, limitMs: number, busyUntilMs: number): Promise<number> {
		let elapsed = 0;
		while (elapsed < limitMs && !screen.queryByRole("dialog")) {
			if (elapsed < busyUntilMs && elapsed % 1_000 === 0) click();
			host.down = isDown(elapsed);
			await advance(100);
			elapsed += 100;
		}
		return elapsed;
	}

	it("is not held off past the cap by host Option holds of 2 s repeated every 10 s", async () => {
		const host = hostOption(false);
		click();
		render(<Probe id="launch" boundedWait />);
		const elapsed = await runUntilShown(host, (at) => at % 10_000 < 2_000, 10 * 60_000, 44_000);
		expect(elapsed).toBeGreaterThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS - 500);
		expect(elapsed).toBeLessThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS + LAUNCH_DIALOG_SHORT_PAUSE_MS);
	});
});
