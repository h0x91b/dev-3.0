/**
 * Integration test: our Shift+key fix running through ghostty-web's
 * real InputHandler and WASM KeyEncoder.
 *
 * No mocking — we instantiate the actual InputHandler with the real
 * Ghostty WASM instance, attach our custom handler, simulate keydown
 * events, and verify the escape sequences that come out.
 *
 * If ghostty-web changes its encoding or fixes the bug upstream,
 * these tests will catch the behavioral change.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { InputHandler, Ghostty } from "ghostty-web";
import { applyShiftToBarKey, getShiftKeySequence } from "../shift-key-sequences";

/**
 * Build a custom key handler using the production getShiftKeySequence().
 * The only difference from TerminalView: sends to `sent[]` instead of ws.
 */
function makeCustomHandler(sent: string[]) {
	return (event: KeyboardEvent): boolean => {
		const seq = getShiftKeySequence(event);
		if (seq) {
			sent.push(seq);
			return true;
		}
		return false;
	};
}

// Helpers
const SHIFT = 1, CTRL = 2, ALT = 4;

function keyEvent(code: string, key: string, mods = 0): KeyboardEvent {
	return {
		type: "keydown",
		code,
		key,
		shiftKey: !!(mods & SHIFT),
		ctrlKey: !!(mods & CTRL),
		altKey: !!(mods & ALT),
		metaKey: false,
		keyCode: 0,
		isComposing: false,
		preventDefault: () => {},
		stopPropagation: () => {},
	} as unknown as KeyboardEvent;
}

/**
 * Minimal container stub — InputHandler only needs addEventListener
 * to register its keydown listener.  We capture the listener so we
 * can fire synthetic events through it.
 */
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

describe("Shift+key integration (ghostty-web InputHandler)", () => {
	let ghostty: InstanceType<typeof Ghostty>;

	beforeAll(async () => {
		ghostty = await Ghostty.load();
	});

	/** Create a fresh InputHandler wired to our custom handler. */
	function setup() {
		const sent: string[] = [];
		const container = makeContainer();
		new InputHandler(
			ghostty,
			container.obj as any,
			(data: string) => sent.push(data),   // onData (ghostty-web output)
			() => {},                              // onBell
			null as any,                           // onKey
			makeCustomHandler(sent),               // our fix
			null as any,                           // getMode
		);
		return { sent, fire: container.fire };
	}

	// ── Shift+key combinations (our handler intercepts) ──────────

	it("Shift+Tab sends back-tab (CSI Z)", () => {
		const { sent, fire } = setup();
		fire(keyEvent("Tab", "Tab", SHIFT));
		expect(sent).toEqual(["\x1b[Z"]);
	});

	it("Shift+Enter sends ESC+CR (newline without submit)", () => {
		const { sent, fire } = setup();
		fire(keyEvent("Enter", "Enter", SHIFT));
		expect(sent).toEqual(["\x1b\r"]);
	});

	// ── Unmodified keys (our handler does NOT intercept) ─────────

	// ── Multi-modifier combos (our handler does NOT intercept) ───

	// ── Guard: exactly one sequence per keypress ─────────────────

	it("our handler prevents double-send (handler + encoder)", () => {
		const { sent, fire } = setup();
		fire(keyEvent("Tab", "Tab", SHIFT));
		// If our handler returns true but ghostty-web ALSO sends,
		// we'd see two entries.  Must be exactly one.
		expect(sent).toHaveLength(1);
	});

	// ── Without our handler: demonstrates the bug ────────────────

	// ── Mobile key bar Shift matches a physical keyboard ─────────

	it("bar Shift+arrows send the same bytes the desktop encoder does", () => {
		for (const [code, plain] of [["ArrowUp", "\x1b[A"], ["ArrowDown", "\x1b[B"], ["ArrowRight", "\x1b[C"], ["ArrowLeft", "\x1b[D"]]) {
			const { sent, fire } = setup();
			fire(keyEvent(code, code, SHIFT));
			expect(sent, code).toEqual([applyShiftToBarKey(plain)]);
		}
		expect(applyShiftToBarKey("\x1b[D")).toBe("\x1b[1;2D");
	});

	// ── SHIFT_KEY_SEQUENCES map sanity checks ────────────────────
});
