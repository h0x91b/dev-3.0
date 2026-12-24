import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOST_OPTION_POLL_MS, resetHostOptionPoll, setHostOptionProbe } from "../host-option-poll";
import { OPTION_HOLD_MAX_MS, isWorkKeyHeld, resetUserInputActivity, setHeldKeyLog, userInput } from "../user-input-activity";
import { LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS, LAUNCH_DIALOG_MAX_WAIT_MS, LAUNCH_DIALOG_SHORT_PAUSE_MS, UNSOLICITED_DIALOG_IDLE_MS, resetUnsolicitedDialogTurn, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";
import { resetArtifactActivity } from "../artifact-activity";

type WebviewWindow = Window & { __electrobunWebviewId?: number };
const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");

function Probe({ id, boundedWait = false, waitForQuiet = true, boundFrom }: { id: string | null; boundedWait?: boolean; waitForQuiet?: boolean; boundFrom?: number }) {
	const turn = useUnsolicitedDialogTurn(id, true, false, { boundedWait, waitForQuiet, boundFrom });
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

/** The page's own Option key, as a keyboard shows it. */
function pageOption(down: boolean) {
	act(() => {
		document.body.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", { key: "Alt", code: "AltLeft", altKey: down, bubbles: true }));
	});
}

function blur() {
	act(() => { window.dispatchEvent(new Event("blur")); });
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
	it("keeps a launch dialog off while the host says down, though the page saw no key, and opens it 15 s after the host release", async () => {
		const host = hostOption(true);
		render(<Probe id="launch" boundedWait />);
		await advance(30_000);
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

	it("waits the full 15 s after a host Option hold of 3.5 s is released past the cap", async () => {
		const host = hostOption(false);
		click();
		render(<Probe id="launch" boundedWait />);
		for (let elapsed = 0; elapsed < 44_000; elapsed += 1_000) { await advance(1_000); click(); }
		await advance(200);
		host.down = true;
		await advance(3_500);
		host.down = false;
		await advance(HOST_OPTION_POLL_MS);
		await advance(14_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(1_500);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("opens no window for a host hold of 2 s released past the cap", async () => {
		const host = hostOption(false);
		click();
		render(<Probe id="launch" boundedWait />);
		for (let elapsed = 0; elapsed < 44_000; elapsed += 1_000) { await advance(1_000); click(); }
		await advance(200);
		host.down = true;
		await advance(2_000);
		host.down = false;
		await advance(HOST_OPTION_POLL_MS + 1_500);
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

	it("is not held off past the cap by host Option holds of 1.2 s repeated every 10 s", async () => {
		const host = hostOption(false);
		click();
		render(<Probe id="launch" boundedWait />);
		const elapsed = await runUntilShown(host, (at) => at % 10_000 < 1_200, 10 * 60_000, 44_000);
		expect(elapsed).toBeGreaterThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS - 500);
		expect(elapsed).toBeLessThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS + LAUNCH_DIALOG_SHORT_PAUSE_MS);
	});

	it("is not held off past the cap by host Option holds of 2 s repeated every 10 s", async () => {
		const host = hostOption(false);
		click();
		render(<Probe id="launch" boundedWait />);
		const elapsed = await runUntilShown(host, (at) => at % 10_000 < 2_000, 10 * 60_000, 44_000);
		expect(elapsed).toBeGreaterThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS - 500);
		expect(elapsed).toBeLessThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS + LAUNCH_DIALOG_SHORT_PAUSE_MS);
	});

	it("opens a second queued launch at once when the 9 minute bound from its arrival passed while the first was on screen, under a stuck host Option", async () => {
		hostOption(true);
		const arrival = Date.now();
		const { rerender } = render(<Probe id="first" boundedWait boundFrom={arrival} />);
		let first = 0;
		while (first < 15 * 60_000 && !screen.queryByRole("dialog")) { await advance(1_000); first += 1_000; }
		expect(first).toBeGreaterThanOrEqual(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS - 1_000);
		expect(first).toBeLessThanOrEqual(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS + 1_000);

		rerender(<Probe id={null} boundedWait />);
		rerender(<Probe id="second" boundedWait boundFrom={arrival} />);
		await advance(2_000);
		expect(screen.getByRole("dialog")).toHaveTextContent("second");
	});

	it("opens no window for a one-sample host hold past the cap", async () => {
		const host = hostOption(false);
		click();
		render(<Probe id="launch" boundedWait />);
		for (let elapsed = 0; elapsed < 44_000; elapsed += 1_000) { await advance(1_000); click(); }
		await advance(200);
		host.down = true;
		await advance(500);
		host.down = false;
		await advance(3_000);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps a launch closed while the one down sample is the one at the cap, then opens it with no window", async () => {
		const host = hostOption(false);
		click();
		render(<Probe id="launch" boundedWait />);
		for (let elapsed = 0; elapsed < 44_000; elapsed += 1_000) { await advance(1_000); click(); }
		await advance(800);
		host.down = true;
		await advance(400);
		expect(screen.queryByRole("dialog")).toBeNull();
		host.down = false;
		await advance(1_000);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("is not held off past the cap by host Option samples that are down for one and up for two, repeated", async () => {
		const host = hostOption(false);
		click();
		render(<Probe id="launch" boundedWait />);
		await advance(250);
		let elapsed = 250;
		while (elapsed < 10 * 60_000 && !screen.queryByRole("dialog")) {
			host.down = true;
			await advance(HOST_OPTION_POLL_MS);
			host.down = false;
			await advance(2 * HOST_OPTION_POLL_MS);
			elapsed += 3 * HOST_OPTION_POLL_MS;
		}
		expect(elapsed).toBeGreaterThanOrEqual(LAUNCH_DIALOG_MAX_WAIT_MS - 1_500);
		expect(elapsed).toBeLessThan(50_000);
	});

	it("keeps a launch closed through a 5 minute Option hold, page and host together, and opens it 15 s after the release", async () => {
		const host = hostOption(true);
		pageOption(true);
		render(<Probe id="launch" boundedWait />);
		await advance(LAUNCH_DIALOG_MAX_WAIT_MS + 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(3 * 60_000 - LAUNCH_DIALOG_MAX_WAIT_MS);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(2 * 60_000 - 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(1_000);
		pageOption(false);
		host.down = false;
		await advance(UNSOLICITED_DIALOG_IDLE_MS - 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(2_000);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps a launch dialog off past the 45 s cap while the host says Option is down, then opens it 15 s after the release", async () => {
		const host = hostOption(false);
		click();
		render(<Probe id="launch" boundedWait />);
		for (let elapsed = 0; elapsed < 30_000; elapsed += 1_000) { await advance(1_000); click(); }
		host.down = true;
		await advance(40_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		host.down = false;
		await advance(UNSOLICITED_DIALOG_IDLE_MS - 500);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(1_500);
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

	it("with page and host both down at 30 s, host up at 60 s and the page keyup lost, opens the launch about 15 s later", async () => {
		const host = hostOption(false);
		click();
		render(<Probe id="launch" boundedWait />);
		for (let elapsed = 0; elapsed < 30_000; elapsed += 1_000) { await advance(1_000); click(); }
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true, bubbles: true })); });
		host.down = true;
		await advance(30_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		host.down = false;
		await advance(UNSOLICITED_DIALOG_IDLE_MS - 500);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(1_500);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps a page Option press made after the probe was asked, though that reply says up", async () => {
		let reply: (down: boolean) => void = () => {};
		setHostOptionProbe(() => new Promise<boolean>((resolve) => { reply = resolve; }));
		click();
		render(<Probe id="launch" boundedWait />);
		await advance(100);
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true, bubbles: true })); });
		await act(async () => { reply(false); });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});

	it("keeps a page Option press made in the same millisecond as the ask, though that reply says up", async () => {
		let reply: (down: boolean) => void = () => {};
		setHostOptionProbe(() => new Promise<boolean>((resolve) => { reply = resolve; }));
		click();
		render(<Probe id="launch" boundedWait />);
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltRight", altKey: true, bubbles: true })); });
		await act(async () => { reply(false); });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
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

	it("keeps a page Option hold while the host says Option is down", async () => {
		hostOption(true);
		act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", altKey: true, bubbles: true })); });
		render(<Probe id="launch" boundedWait />);
		await advance(LAUNCH_DIALOG_MAX_WAIT_MS + 5_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});

	it("lets a launch dialog through only at its 9 minute bound when the release is lost and the host keeps saying down", async () => {
		hostOption(true);
		render(<Probe id="launch" boundedWait />);
		await advance(LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS - 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(1_000 + 1_000);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("lets an ordinary dialog through at the 10 minute Option cap when the host never says up", async () => {
		hostOption(true);
		render(<Probe id="secret" />);
		await advance(OPTION_HOLD_MAX_MS - 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(1_000 + UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps the hold through a window blur, with no gap before the next poll", async () => {
		hostOption(true);
		render(<Probe id="secret" />);
		await advance(1_000);
		blur();
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		await advance(100);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(HOST_OPTION_POLL_MS);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("opens an ordinary dialog after the normal quiet window when the host says Option is up", async () => {
		hostOption(false);
		render(<Probe id="secret" />);
		await advance(100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("holds a dialog on an untouched page until the first answer, then ignores a host that errors", async () => {
		let reject: (reason?: unknown) => void = () => {};
		setHostOptionProbe(() => new Promise<boolean>((_, fail) => { reject = fail; }));
		render(<Probe id="secret" />);
		expect(screen.queryByRole("dialog")).toBeNull();
		await act(async () => { reject(new Error("no bridge")); });
		await advance(100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("leaves the hold as it was when the host errors later", async () => {
		const host = hostOption(true);
		render(<Probe id="secret" />);
		await advance(1_000);
		setHostOptionProbe(async () => { throw new Error("no bridge"); });
		await advance(HOST_OPTION_POLL_MS * 2);
		expect(host.calls).toBeGreaterThan(0);
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("does not wait forever for a host that never answers", async () => {
		setHostOptionProbe(() => new Promise<boolean>(() => {}));
		render(<Probe id="secret" />);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(1_100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});
});

describe("when the host is asked", () => {
	it("stopping the poll lets go of the hold without counting a release", async () => {
		hostOption(true);
		const { rerender } = render(<Probe id="launch" boundedWait />);
		await advance(LAUNCH_DIALOG_MAX_WAIT_MS + 100);
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		rerender(<Probe id={null} />);
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		expect(userInput.lastWorkInputAt).toBe(0);
		expect(userInput.lastInputAt).toBe(0);
	});

	it("never asks for a dialog that does not wait for quiet", async () => {
		const host = hostOption(true);
		render(<Probe id="merged" waitForQuiet={false} />);
		await advance(5_000);
		expect(host.calls).toBe(0);
	});

	it("gives up on a call that hangs, asks again on the next tick and keeps the hold as it was", async () => {
		let calls = 0;
		setHostOptionProbe(() => { calls += 1; return calls === 1 ? new Promise<boolean>(() => {}) : Promise.resolve(true); });
		click();
		render(<Probe id="secret" />);
		await advance(900);
		expect(calls).toBe(1);
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		await advance(1_000);
		expect(calls).toBeGreaterThan(1);
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});

	it("says once in the log that a call timed out", async () => {
		const lines: string[] = [];
		setHeldKeyLog((message) => lines.push(message));
		setHostOptionProbe(() => new Promise<boolean>(() => {}));
		click();
		render(<Probe id="secret" />);
		await advance(5_000);
		expect(lines).toEqual(["host probe failed"]);
	});

	it("ignores the late answer of an abandoned call", async () => {
		const replies: Array<(down: boolean) => void> = [];
		let calls = 0;
		setHostOptionProbe(() => {
			calls += 1;
			return calls === 1 ? new Promise<boolean>((resolve) => { replies.push(resolve); }) : Promise.resolve(false);
		});
		click();
		render(<Probe id="secret" />);
		await advance(1_600);
		expect(calls).toBeGreaterThan(1);
		await act(async () => { replies[0](true); });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});

	it("ignores a late reply from a stopped session: the next session's gate and hold stay", async () => {
		const replies: Array<(down: boolean) => void> = [];
		setHostOptionProbe(() => new Promise<boolean>((resolve) => { replies.push(resolve); }));
		const { rerender } = render(<Probe id="a" />);
		rerender(<Probe id={null} />);
		rerender(<Probe id="b" />);
		expect(replies).toHaveLength(2);
		expect(screen.queryByRole("dialog")).toBeNull();

		await act(async () => { replies[0](false); });
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(HOST_OPTION_POLL_MS);
		expect(replies).toHaveLength(2);

		await act(async () => { replies[1](true); });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});

	it("stops asking once no dialog waits, and lets go of the hold", async () => {
		const host = hostOption(true);
		const { rerender } = render(<Probe id="secret" />);
		await advance(2_000);
		expect(host.calls).toBeGreaterThan(1);
		expect(isWorkKeyHeld(Date.now())).toBe(true);

		rerender(<Probe id={null} />);
		const callsAtStop = host.calls;
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		await advance(5_000);
		expect(host.calls).toBe(callsAtStop);
	});

	it("never asks while nothing waits", async () => {
		const host = hostOption(true);
		await advance(5_000);
		expect(host.calls).toBe(0);
	});

	it("never asks in a remote browser tab", async () => {
		setDesktopMac(false);
		Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
		const host = hostOption(true);
		render(<Probe id="secret" />);
		await advance(5_000);
		expect(host.calls).toBe(0);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("never asks off macOS", async () => {
		(window as WebviewWindow).__electrobunWebviewId = 1;
		Object.defineProperty(navigator, "platform", { value: "Win32", configurable: true });
		const host = hostOption(true);
		render(<Probe id="secret" />);
		await advance(5_000);
		expect(host.calls).toBe(0);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});
});
