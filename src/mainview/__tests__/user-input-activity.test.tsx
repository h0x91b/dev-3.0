import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AgentRequestDialogScope from "../components/AgentRequestDialogScope";
import { HELD_KEY_MAX_MS, keyHeldAsWork, resetUserInputActivity, userInput } from "../user-input-activity";
import { resetArtifactActivity } from "../artifact-activity";
import { UNSOLICITED_DIALOG_IDLE_MS, agentRequestsHeldForInput, queuedAgentRequests, resetUnsolicitedDialogTurn, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";

function Probe({ id }: { id: string | null }) {
	const turn = useUnsolicitedDialogTurn(id);
	return turn ? <div role="dialog">{id}</div> : null;
}

function keyEvent(type: "keydown" | "keyup", init: KeyboardEventInit, target: EventTarget = document.body) {
	act(() => { target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, ...init })); });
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
		expect(keyHeldAsWork(Date.now())).toBe(true);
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
		queuedAgentRequests.ids = ["req-1"];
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

	it("ignores the repeats of a key and counts only its first press", () => {
		down("KeyA");
		advance(1_000);
		up("KeyA");
		const released = userInput.lastWorkInputAt;
		down("KeyB");
		advance(500);
		down("KeyB", { repeat: true });
		up("KeyB");
		expect(userInput.lastWorkInputAt).toBeGreaterThan(released);
		expect(keyHeldAsWork(Date.now())).toBe(false);
	});
});

describe("a key whose release never arrives", () => {
	it("is forgotten when the window loses focus", () => {
		down("AltLeft", { altKey: true });
		act(() => { window.dispatchEvent(new Event("blur")); });
		expect(keyHeldAsWork(Date.now())).toBe(false);
	});

	it("is forgotten when the page becomes hidden", () => {
		down("AltLeft", { altKey: true });
		setVisibility("hidden");
		act(() => { document.dispatchEvent(new Event("visibilitychange")); });
		expect(keyHeldAsWork(Date.now())).toBe(false);
	});

	it("keeps the hold on a visibilitychange that leaves the page visible", () => {
		down("AltLeft", { altKey: true });
		act(() => { document.dispatchEvent(new Event("visibilitychange")); });
		expect(keyHeldAsWork(Date.now())).toBe(true);
	});

	it("drops a stuck modifier when a later pointer event shows its flag is off", () => {
		down("AltLeft", { altKey: true });
		act(() => { document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, altKey: false })); });
		expect(keyHeldAsWork(Date.now())).toBe(false);
	});

	it("keeps a modifier whose flag is still on", () => {
		down("AltLeft", { altKey: true });
		act(() => { document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, altKey: true })); });
		expect(keyHeldAsWork(Date.now())).toBe(true);
	});

	it("forgets every key after Cmd is released, since macOS sends no keyup for keys pressed under it", () => {
		down("MetaLeft", { metaKey: true });
		down("KeyK", { metaKey: true });
		up("MetaLeft");
		expect(keyHeldAsWork(Date.now())).toBe(false);
	});

	it("stops counting once it is older than the cap", () => {
		down("KeyA");
		advance(HELD_KEY_MAX_MS - 1_000);
		expect(keyHeldAsWork(Date.now())).toBe(true);
		advance(2_000);
		expect(keyHeldAsWork(Date.now())).toBe(false);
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
	it("never holds on CapsLock, which WebKit reports as a toggle", () => {
		down("CapsLock");
		expect(keyHeldAsWork(Date.now())).toBe(false);
	});

	it("never holds on a key without a code", () => {
		down("");
		expect(keyHeldAsWork(Date.now())).toBe(false);
	});

	it("does not start a hold from a key typed inside an agent-request dialog", () => {
		render(<AgentRequestDialogScope><button type="button">Approve</button></AgentRequestDialogScope>);
		keyEvent("keydown", { code: "Enter", key: "Enter" }, screen.getByRole("button", { name: "Approve" }));
		expect(keyHeldAsWork(Date.now())).toBe(false);
		expect(userInput.lastWorkInputAt).toBe(0);
	});
});
