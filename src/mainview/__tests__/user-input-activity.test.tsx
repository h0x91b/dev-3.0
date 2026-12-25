import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AgentRequestDialogScope from "../components/AgentRequestDialogScope";
import { HELD_KEY_MAX_MS, OPTION_HOLD_MAX_MS, isWorkKeyHeld, msUntilQuiet, msUntilDictationQuiet, noteAgentRequestInput, noteHostOptionDown, resetUserInputActivity, userInput } from "../user-input-activity";
import { resetArtifactActivity } from "../artifact-activity";
import { UNSOLICITED_DIALOG_IDLE_MS, queuedAgentRequests, resetUnsolicitedDialogTurn, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";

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
	queuedAgentRequests.ids = [];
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

	it("drops a stuck modifier when a later pointer event shows its flag is off", () => {
		down("AltLeft", { altKey: true });
		act(() => { document.body.dispatchEvent(trusted(new MouseEvent("pointerdown", { bubbles: true, altKey: false }))); });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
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
});

describe("keys that are not held work", () => {
	it("does not start a hold from a key typed inside an agent-request dialog", () => {
		render(<AgentRequestDialogScope><button type="button">Approve</button></AgentRequestDialogScope>);
		keyEvent("keydown", { code: "Enter", key: "Enter" }, screen.getByRole("button", { name: "Approve" }));
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		expect(userInput.lastWorkInputAt).toBe(0);
	});
});

describe("a held key's age and release", () => {
	it("does not start a hold for a key pressed with Cmd down, but holds Cmd itself", () => {
		down("KeyK", { metaKey: true });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		down("MetaLeft", { metaKey: true });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
	});

	it("leaves no hold, and the work clock where it was, for a lone key reclaimed from an agent-request dialog", () => {
		const answer = new KeyboardEvent("keydown", { code: "KeyA", key: "a", bubbles: true });
		act(() => { document.body.dispatchEvent(answer); });
		expect(isWorkKeyHeld(Date.now())).toBe(true);
		act(() => { noteAgentRequestInput(answer); });
		expect(isWorkKeyHeld(Date.now())).toBe(false);
		expect(userInput.lastWorkInputAt).toBe(0);
	});
});

describe("the window after an Option hold", () => {
	it("opens only for a page Option hold of 3 s or more, not for 2.9 s or for another key", () => {
		down("AltLeft", { altKey: true });
		advance(2_900);
		up("AltLeft");
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(0);

		down("KeyA");
		advance(5_000);
		up("KeyA");
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(0);

		down("AltRight", { altKey: true });
		advance(3_000);
		up("AltRight");
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(15_000);
	});

	it("holds on the host's word like a key, keeps the first press time for the cap, and opens the window on a live release", () => {
		noteHostOptionDown(true, Date.now());
		advance(OPTION_HOLD_MAX_MS - 1_000);
		noteHostOptionDown(true, Date.now());
		expect(isWorkKeyHeld(Date.now())).toBe(true);

		noteHostOptionDown(false, Date.now());
		expect(msUntilDictationQuiet(15_000, Date.now())).toBe(15_000);
	});
});

describe("msUntilQuiet", () => {
	it("is the full window while a key is held, however long ago the last input was", () => {
		const pressedAt = Date.now();
		down("AltLeft", { altKey: true });
		userInput.lastDeliberateInputAt = pressedAt - 120_000;
		expect(msUntilQuiet(30_000, pressedAt + 60_000, { includeAnswers: true })).toBe(30_000);
	});
});

