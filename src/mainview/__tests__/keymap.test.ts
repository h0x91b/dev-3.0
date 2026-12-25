import { afterEach, describe, expect, it } from "vitest";
import { conflictGroupOf, APP_SHORTCUTS, SHORTCUT_SLOTS, appShortcutsForMode, bindingsFor, findConflict, matchesShortcut, shortcutAppliesInMode, shortcutKeysFor, slotBindings, slotDefaults } from "../keymap";
import { isControlCharBinding, serializeBinding } from "../keymap-bindings";
import { setAgentTrafficEnabledForTests } from "../agent-traffic-flag";
import { setShortcutOverrides } from "../keymap-store";

afterEach(() => setShortcutOverrides({}));

/** A minimal keydown stand-in — the matcher only reads these fields. */
function key(
	code: string,
	mods: { meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean } = {},
): KeyboardEvent {
	return {
		code,
		key: "",
		metaKey: !!mods.meta,
		ctrlKey: !!mods.ctrl,
		shiftKey: !!mods.shift,
		altKey: !!mods.alt,
	} as KeyboardEvent;
}
const desktopMac = { mac: true, remote: false, typing: false, terminal: false, keyboardLocked: false };
const desktopLinux = { ...desktopMac, mac: false };

describe("keymap registry", () => {
	it("no two shortcuts ship the same default binding within a conflict group", () => {
		for (const spec of APP_SHORTCUTS) {
			for (const slot of SHORTCUT_SLOTS) {
				for (const binding of slotDefaults(spec, slot)) {
					const clash = findConflict(spec.id, binding);
					expect(
						clash,
						`${spec.id} (${slot}) clashes with ${clash?.ownerId} (${clash?.ownerSlot}) on ${serializeBinding(binding)}`,
					).toBeNull();
				}
			}
		}
	});
});

describe("transport-aware keymap", () => {
	it("shortcutAppliesInMode keeps `both`, drops `desktop` in remote", () => {
		const both = APP_SHORTCUTS.find((s) => s.id === "go-to-project")!;
		const desktopOnly = APP_SHORTCUTS.find((s) => s.id === "quit")!;
		expect(shortcutAppliesInMode(both, false)).toBe(true);
		expect(shortcutAppliesInMode(both, true)).toBe(true);
		expect(shortcutAppliesInMode(desktopOnly, false)).toBe(true);
		expect(shortcutAppliesInMode(desktopOnly, true)).toBe(false);
	});

	it("appShortcutsForMode(remote) excludes every desktop-only shortcut", () => {
		// Transport is the axis under test; experimental gating is the other axis and
		// has its own suite, so switch its feature on to compare full registries.
		setAgentTrafficEnabledForTests(true);
		const remote = appShortcutsForMode(true);
		const ids = remote.map((s) => s.id);
		for (const id of ["quit", "hide", "new-window", "zoom-in", "zoom-out", "zoom-reset", "hard-refresh", "open-in"]) {
			expect(ids, `${id} should be hidden in remote`).not.toContain(id);
		}
		expect(appShortcutsForMode(false).length).toBe(APP_SHORTCUTS.length);
		expect(remote.length).toBeLessThan(APP_SHORTCUTS.length);
		setAgentTrafficEnabledForTests(false);
	});
});

describe("matchesShortcut", () => {
	it("leaves plain ⌘K / Ctrl+K free for the terminal", () => {
		expect(matchesShortcut(key("KeyK", { meta: true }), "go-to-project", desktopMac)).toBe(false);
		// ⌃K is kill-to-end-of-line in the shell — it must reach the terminal.
		expect(matchesShortcut(key("KeyK", { ctrl: true }), "go-to-project", { ...desktopMac, mac: false })).toBe(false);
	});

	it("suppresses bare-key bindings while typing, but not modifier combos", () => {
		expect(matchesShortcut(key("KeyC"), "new-task", desktopMac)).toBe(true);
		expect(matchesShortcut(key("KeyC"), "new-task", { ...desktopMac, typing: true })).toBe(false);
		expect(matchesShortcut(key("KeyN", { meta: true }), "new-task", { ...desktopMac, typing: true })).toBe(true);
	});
});

const specFor = (id: string) => APP_SHORTCUTS.find((s) => s.id === id)!;

describe("user overrides", () => {
	it("an override replaces the slot's default wholesale", () => {
		setShortcutOverrides({ "go-to-project": { primary: "Mod+KeyJ" } });
		expect(matchesShortcut(key("KeyJ", { meta: true }), "go-to-project", desktopMac)).toBe(true);
		expect(matchesShortcut(key("KeyK", { meta: true }), "go-to-project", desktopMac)).toBe(false);
		expect(shortcutKeysFor(specFor("go-to-project"), true)).toBe("⌘J");
	});

	it("an unparsable stored binding is dropped, not fatal", () => {
		setShortcutOverrides({ back: { primary: "Bogus+KeyJ" } });
		// The junk primary empties, the untouched alias keeps firing.
		expect(slotBindings(specFor("back"), "primary")).toEqual([]);
		expect(bindingsFor(specFor("back"))).toEqual([{ code: "Minus", mods: ["Ctrl"] }]);
	});

	it("a nulled slot goes silent while the other slot still fires", () => {
		setShortcutOverrides({ "new-task": { primary: null } });
		expect(matchesShortcut(key("KeyN", { meta: true }), "new-task", desktopMac)).toBe(false);
		expect(matchesShortcut(key("KeyC"), "new-task", desktopMac)).toBe(true);
		expect(shortcutKeysFor(specFor("new-task"), true)).toBe("C");
	});

	it("findConflict sees a rebind, and stays inside the conflict group", () => {
		setShortcutOverrides({ "go-to-project": { primary: "Mod+Comma" } });
		const clash = findConflict("settings", { code: "Comma", mods: ["Mod"] });
		expect(clash?.ownerId).toBe("go-to-project");
		expect(clash?.ownerSlot).toBe("primary");
		// ⌘F is the terminal search and the artifact search at once — different
		// groups, so neither steals from the other.
		expect(findConflict("terminal-search", { code: "KeyF", mods: ["Mod"] })).toBeNull();
	});
});

describe("Ctrl belongs to the shell", () => {
	// The app modifier is ⌘ on macOS but Ctrl elsewhere, and the app's main
	// content is a terminal: a plain Ctrl combo is a control character there
	// (^D end-of-file, ^W kill-word, ^[ Escape), never a shortcut.
	it("no terminal-group default is a plain Ctrl combo off macOS", () => {
		for (const spec of APP_SHORTCUTS) {
			if (conflictGroupOf(spec) !== "terminal") continue;
			for (const binding of bindingsFor(spec)) {
				if (binding.platform === "mac") continue;
				expect(
					isControlCharBinding(binding, false),
					`${spec.id} would steal ^${binding.code} from the shell`,
				).toBe(false);
			}
		}
	});

	it("app-level Ctrl shortcuts stand down while a terminal has focus", () => {
		for (const [id, code] of [["settings", "Comma"], ["add-project", "KeyP"], ["back", "BracketLeft"]] as const) {
			expect(matchesShortcut(key(code, { ctrl: true }), id, desktopLinux)).toBe(true);
			expect(matchesShortcut(key(code, { ctrl: true }), id, { ...desktopLinux, terminal: true })).toBe(false);
		}
		// ⌘ carries no shell meaning, so macOS keeps firing them in the terminal.
		expect(matchesShortcut(key("KeyK", { meta: true, shift: true }), "go-to-project", { ...desktopMac, terminal: true })).toBe(true);
		// Ctrl+Shift is not a control character, so the palette also opens from a Linux terminal.
		expect(matchesShortcut(key("KeyK", { ctrl: true, shift: true }), "go-to-project", { ...desktopLinux, terminal: true })).toBe(true);
	});

	it("the command palette stays reachable from inside a terminal, on both platforms", () => {
		for (const ctx of [desktopMac, desktopLinux]) {
			const mods = ctx.mac ? { meta: true, shift: true } : { ctrl: true, shift: true };
			expect(matchesShortcut(key("Space", mods), "command-palette", { ...ctx, terminal: true, remote: true })).toBe(true);
		}
	});
});

