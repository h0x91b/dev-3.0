import { describe, expect, it } from "vitest";
import { bindingsEqual, isBareKeyBinding, matchesBinding, parseBinding, rejectBinding, serializeBinding, type Binding } from "../keymap-bindings";

function key(
	code: string,
	mods: { meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean } = {},
	overrides: Partial<KeyboardEvent> = {},
): KeyboardEvent {
	return {
		code,
		key: "",
		metaKey: !!mods.meta,
		ctrlKey: !!mods.ctrl,
		shiftKey: !!mods.shift,
		altKey: !!mods.alt,
		...overrides,
	} as KeyboardEvent;
}

const ctx = { mac: true, remote: false, typing: false, terminal: false, keyboardLocked: false };

describe("serialization", () => {
	it("round-trips through the persisted string form", () => {
		const b: Binding = { code: "KeyP", mods: ["Mod", "Shift"] };
		expect(serializeBinding(b)).toBe("Shift+Mod+KeyP");
		const parsed = parseBinding(serializeBinding(b));
		expect(parsed).toEqual({ code: "KeyP", mods: ["Shift", "Mod"] });
		expect(bindingsEqual(parsed!, b)).toBe(true);
	});

	it("rejects an unknown modifier token instead of guessing", () => {
		expect(parseBinding("Hyper+KeyP")).toBeNull();
		expect(parseBinding("")).toBeNull();
		expect(parseBinding("Mod+ShiftLeft")).toBeNull();
	});
});

describe("matching", () => {
	it("requires the exact modifier set — extras do not match", () => {
		const b: Binding = { code: "KeyK", mods: ["Mod"] };
		expect(matchesBinding(key("KeyK", { meta: true }), b, ctx)).toBe(true);
		expect(matchesBinding(key("KeyK", { meta: true, shift: true }), b, ctx)).toBe(false);
		expect(matchesBinding(key("KeyK", { meta: true, alt: true }), b, ctx)).toBe(false);
		expect(matchesBinding(key("KeyK"), b, ctx)).toBe(false);
	});

	it("suppresses bare and Shift-only bindings while typing", () => {
		expect(isBareKeyBinding({ code: "KeyC", mods: [] })).toBe(true);
		expect(isBareKeyBinding({ code: "KeyC", mods: ["Shift"] })).toBe(true);
		expect(isBareKeyBinding({ code: "KeyC", mods: ["Mod"] })).toBe(false);
		const bare: Binding = { code: "KeyC", mods: [] };
		expect(matchesBinding(key("KeyC"), bare, ctx)).toBe(true);
		expect(matchesBinding(key("KeyC"), bare, { ...ctx, typing: true })).toBe(false);
	});
});

describe("recording", () => {
	it("refuses the keys that are the way out of every dialog", () => {
		expect(rejectBinding({ code: "Escape", mods: [] })).toBe("reserved");
		expect(rejectBinding({ code: "Tab", mods: [] })).toBe("reserved");
		expect(rejectBinding({ code: "Space", mods: [] })).toBe("reserved");
		expect(rejectBinding({ code: "ControlLeft", mods: [] })).toBe("modifier-only");
		// With a modifier they are ordinary keys again.
		expect(rejectBinding({ code: "Tab", mods: ["Mod", "Shift"] })).toBeNull();
		expect(rejectBinding({ code: "KeyJ", mods: ["Mod"] })).toBeNull();
	});
});
