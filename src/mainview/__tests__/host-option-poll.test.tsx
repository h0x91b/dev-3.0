import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOST_OPTION_POLL_MS, resetHostOptionPoll, setHostOptionProbe } from "../host-option-poll";
import { HELD_KEY_MAX_MS, isWorkKeyHeld, resetUserInputActivity } from "../user-input-activity";
import { LAUNCH_DIALOG_MAX_WAIT_MS, LAUNCH_DIALOG_SHORT_PAUSE_MS, UNSOLICITED_DIALOG_IDLE_MS, resetUnsolicitedDialogTurn, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";
import { resetArtifactActivity } from "../artifact-activity";

type WebviewWindow = Window & { __electrobunWebviewId?: number };
const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");

function Probe({ id, boundedWait = false }: { id: string | null; boundedWait?: boolean }) {
	const turn = useUnsolicitedDialogTurn(id, true, false, { boundedWait });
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
	const win = window as WebviewWindow;
	if (on) win.__electrobunWebviewId = 1;
	else Reflect.deleteProperty(win, "__electrobunWebviewId");
	Object.defineProperty(navigator, "platform", { value: on ? "MacIntel" : "Linux x86_64", configurable: true });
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
	it("keeps a launch dialog off while the host says down, though the page saw no key, and opens it shortly after the host release", async () => {
		const host = hostOption(true);
		render(<Probe id="launch" boundedWait />);
		await advance(30_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(isWorkKeyHeld(Date.now())).toBe(true);

		host.down = false;
		await advance(HOST_OPTION_POLL_MS);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(LAUNCH_DIALOG_SHORT_PAUSE_MS + 100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("lets a launch dialog through at the 45 s cap when the release is lost and the host keeps saying down", async () => {
		hostOption(true);
		render(<Probe id="launch" boundedWait />);
		await advance(LAUNCH_DIALOG_MAX_WAIT_MS - 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(1_000 + 100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("lets an ordinary dialog through at the 3 minute cap when the host never says up", async () => {
		hostOption(true);
		render(<Probe id="secret" />);
		await advance(HELD_KEY_MAX_MS - 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(1_000 + UNSOLICITED_DIALOG_IDLE_MS);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("keeps the hold through a window blur: the next poll adds it back", async () => {
		hostOption(true);
		render(<Probe id="secret" />);
		await advance(1_000);
		blur();
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		await advance(HOST_OPTION_POLL_MS);
		expect(isWorkKeyHeld(Date.now())).toBe(true);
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

	it("does not wait forever for a host that never answers", async () => {
		setHostOptionProbe(() => new Promise<boolean>(() => {}));
		render(<Probe id="secret" />);
		expect(screen.queryByRole("dialog")).toBeNull();
		await advance(1_100);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});
});

describe("when the host is asked", () => {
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
