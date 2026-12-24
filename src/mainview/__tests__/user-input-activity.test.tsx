import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AgentRequestDialogScope from "../components/AgentRequestDialogScope";
import { HELD_KEY_MAX_MS, OPTION_HOLD_MAX_MS, isWorkKeyHeld, msUntilQuiet, msUntilDictationQuiet, logHostOptionProbeFailure, noteAgentRequestInput, noteHostOptionDown, resetUserInputActivity, setHeldKeyLog, userInput } from "../user-input-activity";
import { artifactActivity, resetArtifactActivity } from "../artifact-activity";
import { UNSOLICITED_DIALOG_IDLE_MS, agentRequestsHeldForInput, queuedAgentRequests, resetUnsolicitedDialogTurn, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";

function Probe({ id }: { id: string | null }) {
	const turn = useUnsolicitedDialogTurn(id);
	return turn ? <div role="dialog">{id}</div> : null;
}

/** Marks a test event as the browser's own: only those may prove a modifier is up. */
function trusted<T extends Event>(event: T): T {
	Object.defineProperty(event, "isTrusted", { value: true });
	return event;
}

function keyEvent(type: "keydown" | "keyup", init: KeyboardEventInit, target: EventTarget = document.body) {
	act(() => { target.dispatchEvent(trusted(new KeyboardEvent(type, { bubbles: true, ...init }))); });
}

const down = (code: string, init: KeyboardEventInit = {}) => keyEvent("keydown", { code, key: code, ...init });
const up = (code: string, init: KeyboardEventInit = {}) => keyEvent("keyup", { code, key: code, ...init });

function advance(ms: number) {
	act(() => { vi.advanceTimersByTime(ms); });
}

function setVisibility(state: "visible" | "hidden") {
	Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
}

beforeEach(() => {
	vi.useFakeTimers();
	setVisibility("visible");
	resetUserInputActivity();
	resetArtifactActivity();
	resetUnsolicitedDialogTurn(UNSOLICITED_DIALOG_IDLE_MS);
	queuedAgentRequests.requests = [];
});

afterEach(() => {
	vi.useRealTimers();
});

describe("a key held down counts as the user working", () => {
	it("keeps a dialog off while Option is held past 15 seconds, and opens it 15 seconds after release", () => {
		down("AltLeft", { altKey: true });
		render(<Probe id="a" />);
		advance(UNSOLICITED_DIALOG_IDLE_MS * 3);
		expect(screen.queryByRole("dialog")).toBeNull();

		up("AltLeft");
		advance(UNSOLICITED_DIALOG_IDLE_MS - 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(200);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("holds back for a non-modifier key pressed once, without repeat or keyup", () => {
		down("KeyA");
		render(<Probe id="a" />);
		advance(UNSOLICITED_DIALOG_IDLE_MS * 2);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});

	it("restarts the window from dictated input that arrives after the release", () => {
		down("AltLeft", { altKey: true });
		render(<Probe id="a" />);
		advance(20_000);
		up("AltLeft");
		advance(10_000);
		act(() => { document.body.dispatchEvent(new Event("input", { bubbles: true })); });
		advance(UNSOLICITED_DIALOG_IDLE_MS - 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(200);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("does not take away a dialog already on screen when a key is pressed and held", () => {
		render(<Probe id="a" />);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		down("AltLeft", { altKey: true });
		advance(UNSOLICITED_DIALOG_IDLE_MS * 2);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("lists queued requests as held while a key stays down past the quiet window", () => {
		queuedAgentRequests.requests = [{ id: "req-1" }];
		down("AltLeft", { altKey: true });
		advance(UNSOLICITED_DIALOG_IDLE_MS * 2);
		expect(agentRequestsHeldForInput()).toEqual(["req-1"]);
		up("AltLeft");
		advance(UNSOLICITED_DIALOG_IDLE_MS);
		expect(agentRequestsHeldForInput()).toEqual([]);
	});

	it("does not treat a keyup of a key it never saw go down as input", () => {
		up("KeyA");
		expect(userInput.lastWorkInputAt).toBe(0);
		expect(userInput.lastDeliberateInputAt).toBe(0);
		expect(userInput.lastInputAt).toBe(0);
	});

	it("starts no hold from a lone repeat", () => {
		down("KeyA", { repeat: true });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});

	it("does not refresh the age of a hold on a repeat", () => {
		down("KeyA");
		advance(HELD_KEY_MAX_MS - 1_000);
		down("KeyA", { repeat: true });
		advance(2_000);
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});
});

describe("a key whose release never arrives", () => {
	it("is forgotten when the window loses focus", () => {
		down("AltLeft", { altKey: true });
		act(() => { window.dispatchEvent(new Event("blur")); });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});

	it("is forgotten when the page becomes hidden", () => {
		down("AltLeft", { altKey: true });
		setVisibility("hidden");
		act(() => { document.dispatchEvent(new Event("visibilitychange")); });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});

	it("keeps the hold on a visibilitychange that leaves the page visible", () => {
		down("AltLeft", { altKey: true });
		act(() => { document.dispatchEvent(new Event("visibilitychange")); });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});

	it("drops a stuck modifier when a later pointer event shows its flag is off", () => {
		down("AltLeft", { altKey: true });
		act(() => { document.body.dispatchEvent(trusted(new MouseEvent("pointerdown", { bubbles: true, altKey: false }))); });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});

	it("keeps a modifier whose flag is still on", () => {
		down("AltLeft", { altKey: true });
		act(() => { document.body.dispatchEvent(trusted(new MouseEvent("pointerdown", { bubbles: true, altKey: true }))); });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});

	it("forgets every key after Cmd is released, since macOS sends no keyup for keys pressed under it", () => {
		down("MetaLeft", { metaKey: true });
		down("KeyK", { metaKey: true });
		up("MetaLeft");
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});

	it("stops counting once it is older than the cap", () => {
		down("KeyA");
		advance(HELD_KEY_MAX_MS - 1_000);
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		advance(2_000);
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});

	it("lets a dialog through once a stuck key passes the cap", () => {
		down("KeyA");
		render(<Probe id="a" />);
		advance(HELD_KEY_MAX_MS - 1_000);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(UNSOLICITED_DIALOG_IDLE_MS + 1_000);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("lets an Option hold count for 10 minutes and any other key for 3", () => {
		down("AltLeft", { altKey: true });
		down("KeyA", { altKey: true });
		advance(HELD_KEY_MAX_MS + 1_000);
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		up("AltLeft", { altKey: true });
		expect(isWorkKeyHeld(Date.now())).toBe(false);

		down("AltRight", { altKey: true });
		advance(OPTION_HOLD_MAX_MS - 1_000);
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		advance(2_000);
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});
});

describe("keys that are not held work", () => {
	it("never holds on CapsLock, which WebKit reports as a toggle", () => {
		down("CapsLock");
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});

	it("never holds on a key without a code", () => {
		down("");
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});

	it("does not start a hold from a key typed inside an agent-request dialog", () => {
		render(<AgentRequestDialogScope><button type="button">Approve</button></AgentRequestDialogScope>);
		keyEvent("keydown", { code: "Enter", key: "Enter" }, screen.getByRole("button", { name: "Approve" }));
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		expect(userInput.lastWorkInputAt).toBe(0);
	});
});

describe("a held key's age and release", () => {
	it("starts a fresh press from now even when a lost keyup left an expired entry behind", () => {
		down("KeyA");
		advance(HELD_KEY_MAX_MS + 1_000);
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		down("KeyA");
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		advance(HELD_KEY_MAX_MS - 1_000);
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});

	it("counts a modifier cleared by a later event as a release: the quiet window restarts from it", () => {
		down("AltLeft", { altKey: true });
		render(<Probe id="a" />);
		advance(20_000);
		act(() => { window.dispatchEvent(trusted(new MouseEvent("pointermove", { screenX: 7, screenY: 7, altKey: false }))); });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		expect(userInput.lastWorkInputAt).toBe(Date.now());
		advance(UNSOLICITED_DIALOG_IDLE_MS - 100);
		expect(screen.queryByRole("dialog")).toBeNull();
		advance(200);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
	});

	it("does not start a hold for a key pressed with Cmd down, but holds Cmd itself", () => {
		down("KeyK", { metaKey: true });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		down("MetaLeft", { metaKey: true });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});

	it("takes back only the hold of the event it reclaims from an agent-request dialog", () => {
		down("KeyB");
		const answer = new KeyboardEvent("keydown", { code: "KeyA", key: "a", bubbles: true });
		act(() => { document.body.dispatchEvent(answer); });
		act(() => { noteAgentRequestInput(answer); });
		up("KeyB");
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		expect(userInput.lastWorkInputAt).toBe(Date.now());
	});

	it("leaves no hold, and the work clock where it was, for a lone key reclaimed from an agent-request dialog", () => {
		const answer = new KeyboardEvent("keydown", { code: "KeyA", key: "a", bubbles: true });
		act(() => { document.body.dispatchEvent(answer); });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		act(() => { noteAgentRequestInput(answer); });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		expect(userInput.lastWorkInputAt).toBe(0);
	});

	it("opens the post-release window for a page Option hold of 3 s, not for 2.9 s or for another key", () => {
		down("AltLeft", { altKey: true });
		advance(2_900);
		up("AltLeft");
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(0);

		down("KeyA");
		advance(5_000);
		up("KeyA");
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(0);
		expect(userInput.lastWorkInputAt).toBe(Date.now());

		down("AltRight", { altKey: true });
		advance(3_000);
		up("AltRight");
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(15_000);
	});
});

describe("msUntilQuiet", () => {
	const NOW = 1_000_000;
	const quiet = (includeAnswers = true) => msUntilQuiet(30_000, NOW, { includeAnswers });

	it("is 0 on a page nobody has touched", () => {
		expect(quiet()).toBe(0);
	});

	it("counts the window down from the last input, and is 0 once it has passed", () => {
		userInput.lastDeliberateInputAt = NOW - 12_500;
		expect(quiet()).toBe(17_500);
		userInput.lastDeliberateInputAt = NOW - 30_001;
		expect(quiet()).toBe(0);
	});

	it("reads the answers clock only with includeAnswers", () => {
		userInput.lastDeliberateInputAt = NOW - 1_000;
		expect(quiet(true)).toBe(29_000);
		expect(quiet(false)).toBe(0);
		userInput.lastWorkInputAt = NOW - 2_000;
		expect(quiet(false)).toBe(28_000);
	});

	it("ignores pointer movement and scrolling", () => {
		userInput.lastInputAt = NOW;
		expect(quiet()).toBe(0);
	});

	it("takes the later of the page's input and input inside an artifact frame", () => {
		userInput.lastDeliberateInputAt = NOW - 25_000;
		artifactActivity.lastInputAt = NOW - 5_000;
		expect(quiet()).toBe(25_000);
	});

	it("is the full window while a key is held, however long ago the last input was", () => {
		const pressedAt = Date.now();
		down("AltLeft", { altKey: true });
		userInput.lastDeliberateInputAt = pressedAt - 120_000;
		expect(msUntilQuiet(30_000, pressedAt + 60_000, { includeAnswers: true })).toBe(30_000);
	});
});

describe("late and spurious releases", () => {
	it("does not count a moving pointer that only drops an expired modifier hold", () => {
		down("AltLeft", { altKey: true });
		const pressedAt = userInput.lastWorkInputAt;
		advance(OPTION_HOLD_MAX_MS + 1_000);
		act(() => { window.dispatchEvent(trusted(new MouseEvent("pointermove", { screenX: 11, screenY: 11, altKey: false }))); });
		expect(userInput.lastWorkInputAt).toBe(pressedAt);
		expect(msUntilQuiet(15_000, Date.now(), { includeAnswers: false })).toBe(0);
	});

	it("does not count the keyup of a hold that already expired", () => {
		down("KeyA");
		const pressedAt = userInput.lastWorkInputAt;
		advance(HELD_KEY_MAX_MS + 1_000);
		up("KeyA");
		expect(userInput.lastWorkInputAt).toBe(pressedAt);
	});

	it("does not count a Cmd keyup that only clears expired holds, in a dialog or out of one", () => {
		down("KeyA");
		const pressedAt = userInput.lastWorkInputAt;
		advance(HELD_KEY_MAX_MS + 1_000);
		up("MetaLeft");
		expect(userInput.lastWorkInputAt).toBe(pressedAt);

		down("KeyB");
		const second = userInput.lastWorkInputAt;
		advance(HELD_KEY_MAX_MS + 1_000);
		render(<AgentRequestDialogScope><button type="button">Approve</button></AgentRequestDialogScope>);
		keyEvent("keyup", { code: "MetaRight", key: "Meta" }, screen.getByRole("button", { name: "Approve" }));
		expect(userInput.lastWorkInputAt).toBe(second);
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});

	it("counts a Cmd keyup that clears a live hold, and keeps the input clocks in order", () => {
		down("KeyA");
		advance(1_000);
		up("MetaLeft");
		expect(userInput.lastWorkInputAt).toBe(Date.now());
		expect(userInput.lastInputAt).toBeGreaterThanOrEqual(userInput.lastDeliberateInputAt);
		expect(userInput.lastDeliberateInputAt).toBeGreaterThanOrEqual(userInput.lastWorkInputAt);
	});

	it("keeps a hold when a script dispatches an event with the modifier flag off", () => {
		down("AltLeft", { altKey: true });
		act(() => { document.body.dispatchEvent(new MouseEvent("wheel", { bubbles: true, altKey: false })); });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});

	it("keeps a hold when a pointermove fires over a still cursor, which content scrolling causes", () => {
		down("AltLeft", { altKey: true });
		act(() => { window.dispatchEvent(trusted(new MouseEvent("pointermove", { screenX: 3, screenY: 3, altKey: true }))); });
		act(() => { window.dispatchEvent(trusted(new MouseEvent("pointermove", { screenX: 3, screenY: 3, altKey: false }))); });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});
});

describe("Cmd keyup and the modifiers still down", () => {
	it("keeps an Option hold when the Cmd keyup shows Alt still down", () => {
		down("AltLeft", { altKey: true });
		down("MetaLeft", { altKey: true, metaKey: true });
		up("MetaLeft", { altKey: true });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		expect(msUntilQuiet(15_000, Date.now(), { includeAnswers: false })).toBe(15_000);
	});

	it("drops the Option hold, and counts a release, when the Cmd keyup shows Alt up", () => {
		down("AltLeft", { altKey: true });
		down("MetaLeft", { altKey: true, metaKey: true });
		advance(1_000);
		up("MetaLeft", { altKey: false });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		expect(userInput.lastWorkInputAt).toBe(Date.now());
	});

	it("drops ordinary keys on Cmd keyup even when a modifier stays", () => {
		down("AltLeft", { altKey: true });
		down("KeyA", { altKey: true });
		up("MetaLeft", { altKey: true });
		up("AltLeft", { altKey: false });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
	});

	it("never drops the host's Option hold on a Cmd keyup or a flag-off event", () => {
		noteHostOptionDown(true, Date.now());
		down("KeyA", { metaKey: true });
		up("MetaLeft", { altKey: false });
		act(() => { window.dispatchEvent(trusted(new MouseEvent("pointerdown", { altKey: false }))); });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});
});

describe("the host's word that Option is down", () => {
	it("holds like a key, keeps the first press time for the cap, and restarts the quiet window on a live release", () => {
		noteHostOptionDown(true, Date.now());
		advance(OPTION_HOLD_MAX_MS - 1_000);
		noteHostOptionDown(true, Date.now());
		expect(isWorkKeyHeld(Date.now())).toBe(true);

		noteHostOptionDown(false, Date.now());
		expect(userInput.lastWorkInputAt).toBe(Date.now());
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(15_000);
	});

	it("counts the release of a host hold that outlived its cap as nothing", () => {
		noteHostOptionDown(true, Date.now());
		advance(OPTION_HOLD_MAX_MS + 1_000);
		noteHostOptionDown(true, Date.now());
		expect(isWorkKeyHeld(Date.now())).toBe(false);

		noteHostOptionDown(false, Date.now());
		expect(userInput.lastWorkInputAt).toBe(0);
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(0);
	});

	it("opens the post-release window only for a host hold of 3 s or more, like a page Option key", () => {
		noteHostOptionDown(true, Date.now());
		advance(2_900);
		noteHostOptionDown(false, Date.now());
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(0);
		expect(userInput.lastWorkInputAt).toBe(Date.now());

		noteHostOptionDown(true, Date.now());
		advance(3_000);
		noteHostOptionDown(false, Date.now());
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(15_000);
	});

	it("measures a host hold between the samples' ask times, not between their replies", () => {
		const start = Date.now();
		advance(20);
		noteHostOptionDown(true, start);
		advance(2_985);
		noteHostOptionDown(false, start + 3_000);
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(15_000);
	});

	it("gives no window to a short host hold whose release reply came late", () => {
		const start = Date.now();
		noteHostOptionDown(true, start);
		advance(3_100);
		noteHostOptionDown(false, start + 2_900);
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(0);
		expect(userInput.lastWorkInputAt).toBe(Date.now());
	});

	it("opens nothing on a host release with no hold behind it", () => {
		noteHostOptionDown(false, Date.now());
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(0);
		expect(userInput.lastWorkInputAt).toBe(0);
	});

	it("counts a release of a live hold as input", () => {
		noteHostOptionDown(true, Date.now());
		advance(5_000);
		noteHostOptionDown(false, Date.now());
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		expect(userInput.lastWorkInputAt).toBe(Date.now());
		expect(msUntilQuiet(15_000, Date.now(), { includeAnswers: false })).toBe(15_000);
	});

	it("survives a blur and a hidden page, which clear only the page's own holds", () => {
		noteHostOptionDown(true, Date.now());
		down("KeyA");
		act(() => { window.dispatchEvent(new Event("blur")); });
		setVisibility("hidden");
		act(() => { document.dispatchEvent(new Event("visibilitychange")); });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		advance(HELD_KEY_MAX_MS - 100);
		noteHostOptionDown(false, Date.now());
		expect(userInput.lastWorkInputAt).toBe(Date.now());
	});
});

describe("held-key diagnostics", () => {
	function collect() {
		const lines: Array<{ message: string; extra: Record<string, string | number> }> = [];
		setHeldKeyLog((message, extra) => lines.push({ message, extra }));
		return lines;
	}

	it("logs Option's start and its keyup with the held time, and never another key", () => {
		const lines = collect();
		down("KeyA");
		up("KeyA");
		down("ShiftLeft", { shiftKey: true });
		up("ShiftLeft");
		down("AltLeft", { altKey: true });
		advance(2_500);
		up("AltLeft");
		expect(lines).toEqual([
			{ message: "hold started", extra: { code: "AltLeft" } },
			{ message: "hold ended", extra: { code: "AltLeft", reason: "keyup", heldMs: 2_500 } },
		]);
	});

	it("names why a hold ended: cmd-up, flag-off, blur, cap, host-release", () => {
		const lines = collect();
		const endReasons = () => lines.filter((line) => line.message === "hold ended").map((line) => line.extra.reason);

		down("AltLeft", { altKey: true });
		up("MetaLeft", { altKey: false });
		down("AltLeft", { altKey: true });
		act(() => { window.dispatchEvent(trusted(new MouseEvent("pointerdown", { altKey: false }))); });
		down("AltRight", { altKey: true });
		act(() => { window.dispatchEvent(new Event("blur")); });
		down("AltRight", { altKey: true });
		advance(OPTION_HOLD_MAX_MS + 1_000);
		up("AltRight");
		noteHostOptionDown(true, Date.now());
		noteHostOptionDown(false, Date.now());
		expect(endReasons()).toEqual(["cmd-up", "flag-off", "blur", "cap", "host-release"]);
		expect(lines.some((line) => line.extra.code === "HostOption")).toBe(true);
	});

	it("says once that the host probe failed", () => {
		const lines = collect();
		logHostOptionProbeFailure(new Error("no bridge"));
		logHostOptionProbeFailure(new Error("no bridge"));
		expect(lines).toEqual([{ message: "host probe failed", extra: { error: "Error: no bridge" } }]);
	});

	it("logs the hold an agent-dialog input is taken back from", () => {
		const lines = collect();
		render(<AgentRequestDialogScope><button type="button">Approve</button></AgentRequestDialogScope>);
		const outside = document.createElement("button");
		document.body.appendChild(outside);
		const event = trusted(new KeyboardEvent("keydown", { code: "AltLeft", key: "Alt", altKey: true, bubbles: true }));
		act(() => { outside.dispatchEvent(event); });
		act(() => { noteAgentRequestInput(event); });
		expect(lines.map((line) => line.extra.reason).filter(Boolean)).toEqual(["agent-dialog-reclaim"]);
		outside.remove();
	});
});
