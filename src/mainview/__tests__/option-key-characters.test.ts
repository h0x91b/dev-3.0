/**
 * Option+key characters from macOS keyboard layouts (for example Option+Hyphen
 * on the Birman layout, which types "—") through ghostty-web's real InputHandler
 * and WASM KeyEncoder.
 *
 * ghostty-web treats every keydown with altKey as a non-printable chord, and only
 * passes the character to its KeyEncoder when event.key is ASCII. A non-ASCII
 * Option character (key "—", U+2014) reaches the encoder without utf8, encodes to
 * zero bytes — and the event has already been prevented — so nothing is typed.
 * Our custom handler sends the character the layout produced (event.key).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { InputHandler, Ghostty } from "ghostty-web";
import { getTerminalKeyOverride } from "../terminal-key-overrides";
import { inputTypesText, keyTypesText } from "../terminal-history-input";

const SHIFT = 1, CTRL = 2, ALT = 4, META = 8;

function keyEvent(code: string, key: string, mods = 0, type = "keydown"): KeyboardEvent {
	return {
		type,
		code,
		key,
		shiftKey: !!(mods & SHIFT),
		ctrlKey: !!(mods & CTRL),
		altKey: !!(mods & ALT),
		metaKey: !!(mods & META),
		keyCode: 0,
		isComposing: false,
		preventDefault: () => {},
		stopPropagation: () => {},
	} as unknown as KeyboardEvent;
}

function makeContainer() {
	const listeners: Record<string, Function> = {};
	return {
		obj: {
			hasAttribute: () => false,
			setAttribute: () => {},
			style: {},
			addEventListener: (type: string, fn: Function) => { listeners[type] = fn; },
			removeEventListener: () => {},
		},
		fire(event: KeyboardEvent) { listeners.keydown?.(event); },
	};
}

describe("Option+key characters (macOS keyboard layouts)", () => {
	let ghostty: InstanceType<typeof Ghostty>;

	beforeAll(async () => {
		ghostty = await Ghostty.load();
	});

	/** Production handler shape from TerminalView: override first, else ghostty. */
	function setup(mac = true) {
		const sent: string[] = [];
		const container = makeContainer();
		const custom = (event: KeyboardEvent): boolean => {
			const seq = getTerminalKeyOverride(event, true, mac);
			if (!seq) return false;
			sent.push(seq);
			return true;
		};
		new InputHandler(
			ghostty,
			container.obj as any,
			(data: string) => sent.push(data),
			() => {},
			null as any,
			custom,
			null as any,
		);
		return { sent, fire: container.fire };
	}

	// ── BUG REPRO: without a custom handler, the character is dropped ──

	it("BUG REPRO: without the fix ghostty sends nothing for an Option character", () => {
		const sent: string[] = [];
		const container = makeContainer();
		new InputHandler(
			ghostty,
			container.obj as any,
			(data: string) => sent.push(data),
			() => {},
			null as any,
			null as any, // no custom handler
			null as any,
		);
		container.fire(keyEvent("Minus", "—", ALT));
		expect(sent).toEqual([]);
	});

	// ── With the fix: the layout character is sent as-is ──

	it("Option+Hyphen on a typographic layout types the em dash", () => {
		const { sent, fire } = setup();
		fire(keyEvent("Minus", "—", ALT));
		expect(sent).toEqual(["—"]);
	});

	it("Option+Shift+Hyphen types the character the layout produced", () => {
		const { sent, fire } = setup();
		fire(keyEvent("Minus", "—", ALT | SHIFT));
		expect(sent).toEqual(["—"]);
	});

	it("Option+letter types its layout character", () => {
		const { sent, fire } = setup();
		fire(keyEvent("KeyA", "å", ALT));
		expect(sent).toEqual(["å"]);
	});

	it("Option+Space types a plain space, not the layout's no-break space", () => {
		// macOS layouts give U+00A0 for Option+Space; "| grep" typed on a German
		// layout must not carry an invisible no-break space into the shell.
		expect(getTerminalKeyOverride(keyEvent("Space", "\u00a0", ALT), true, true)).toBe(" ");
		const { sent, fire } = setup();
		fire(keyEvent("Space", "\u00a0", ALT));
		expect(sent).toEqual([" "]);
	});

	it("is typed text for the tmux copy-mode guard, not a tmux history command", () => {
		// keyTypesText() sees altKey and would hand the key to tmux; the override sends the
		// layout character, and inputTypesText() decides that output is text.
		expect(keyTypesText(keyEvent("Minus", "—", ALT))).toBe(false);
		expect(inputTypesText("—")).toBe(true);
		const { sent, fire } = setup();
		fire(keyEvent("Minus", "—", ALT));
		expect(sent).toEqual(["—"]);
	});

	it("a plain non-ASCII character without Option is untouched", () => {
		const { sent, fire } = setup();
		fire(keyEvent("Minus", "—"));
		expect(sent).toEqual(["—"]);
	});

	// ── Keys the override must NOT take over ──

	it("Option+ArrowLeft stays with ghostty's encoder (word motion)", () => {
		expect(getTerminalKeyOverride(keyEvent("ArrowLeft", "ArrowLeft", ALT), true, true)).toBeNull();
		const { sent, fire } = setup();
		fire(keyEvent("ArrowLeft", "ArrowLeft", ALT));
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatch(/^\x1b/);
	});

	it("Option+Backspace stays with ghostty", () => {
		expect(getTerminalKeyOverride(keyEvent("Backspace", "Backspace", ALT), true, true)).toBeNull();
	});

	it("Option dead keys and modifier presses are not intercepted", () => {
		expect(getTerminalKeyOverride(keyEvent("KeyE", "Dead", ALT), true, true)).toBeNull();
		expect(getTerminalKeyOverride(keyEvent("AltLeft", "Alt", ALT), true, true)).toBeNull();
	});

	it("Option combines with Ctrl or Cmd are left to ghostty and the app shortcuts", () => {
		expect(getTerminalKeyOverride(keyEvent("Minus", "—", ALT | CTRL), true, true)).toBeNull();
		expect(getTerminalKeyOverride(keyEvent("Minus", "—", ALT | META), true, true)).toBeNull();
	});

	it("only macOS Option (not Ctrl+Alt/AltGr) is treated as a layout character", () => {
		expect(getTerminalKeyOverride(keyEvent("Minus", "—", ALT), true, false)).toBeNull();
	});

	it("ignores keyup", () => {
		expect(getTerminalKeyOverride(keyEvent("Minus", "—", ALT, "keyup"), true, true)).toBeNull();
	});
});
