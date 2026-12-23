import { afterEach, describe, expect, it } from "vitest";
import {
	conflictGroupOf,
	APP_SHORTCUTS,
	SHORTCUT_CATEGORY_KEY,
	SHORTCUT_CATEGORY_ORDER,
	SHORTCUT_SLOTS,
	appShortcutsForMode,
	bindingsFor,
	findConflict,
	isRemappable,
	matchesShortcut,
	overrideCount,
	paletteShortcutKeys,
	shortcutAppliesInMode,
	shortcutKeysFor,
	shortcutKeysForMode,
	shortcutsInCategory,
	slotBindings,
	slotDefaults,
} from "../keymap";
import { bindingsEqual, isControlCharBinding, serializeBinding } from "../keymap-bindings";
import { setAgentTrafficEnabledForTests } from "../agent-traffic-flag";
import { setShortcutOverrides, withoutOverride } from "../keymap-store";
import en from "../i18n/translations/en";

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
	it("has unique shortcut ids", () => {
		const ids = APP_SHORTCUTS.map((s) => s.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("every shortcut has a valid i18n description key", () => {
		for (const s of APP_SHORTCUTS) {
			expect(en, `missing description for ${s.id}`).toHaveProperty(s.descKey);
		}
	});

	it("every shortcut renders a non-empty combo on both platforms", () => {
		for (const s of APP_SHORTCUTS) {
			expect(shortcutKeysFor(s, true).length, `empty mac combo for ${s.id}`).toBeGreaterThan(0);
			expect(shortcutKeysFor(s, false).length, `empty other combo for ${s.id}`).toBeGreaterThan(0);
		}
	});

	it("a remappable shortcut has bindings and a fixed one has a stated reason", () => {
		for (const s of APP_SHORTCUTS) {
			if (isRemappable(s)) {
				expect(slotDefaults(s, "primary").length, `${s.id} is remappable but has no primary binding`).toBeGreaterThan(0);
			} else {
				expect(s.display, `${s.id} is fixed but has no display text`).toBeTruthy();
				expect(s.fixedReasonKey, `${s.id} is fixed without saying why`).toBeTruthy();
				expect(en).toHaveProperty(s.fixedReasonKey!);
			}
		}
	});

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

	it("an alias only exists where a second combo is genuinely offered", () => {
		const withAlias = APP_SHORTCUTS.filter((s) => slotDefaults(s, "alias").length > 0).map((s) => s.id);
		expect(withAlias).toEqual([
			"command-palette", "back", "forward", "task-hints", "new-task", "terminal-fullscreen",
			"pane-focus-left", "pane-focus-right", "pane-focus-up", "pane-focus-down",
		]);
		// A slot never carries platform variants of its own beyond the primary's.
		for (const s of APP_SHORTCUTS) {
			expect(slotDefaults(s, "alias").length, `${s.id} has more than one alias`).toBeLessThanOrEqual(1);
		}
	});

	it("every category used by a shortcut is in the display order and has a label key", () => {
		for (const s of APP_SHORTCUTS) {
			expect(SHORTCUT_CATEGORY_ORDER).toContain(s.category);
			expect(en).toHaveProperty(SHORTCUT_CATEGORY_KEY[s.category]);
		}
	});

	it("shortcutKeysFor picks the platform-appropriate combo", () => {
		const spec = APP_SHORTCUTS.find((s) => s.id === "go-to-project")!;
		expect(shortcutKeysFor(spec, true)).toBe("⇧⌘K");
		expect(shortcutKeysFor(spec, false)).toBe("Ctrl+Shift+K");
	});

	it("documents both route-history shortcut aliases", () => {
		expect(shortcutKeysFor(APP_SHORTCUTS.find((s) => s.id === "back")!, true)).toBe("⌘[ / ⌃-");
		expect(shortcutKeysFor(APP_SHORTCUTS.find((s) => s.id === "forward")!, true)).toBe("⌘] / ⌃⇧-");
	});

	it("keeps zoom-out distinct from the Ctrl-minus navigation alias", () => {
		const zoomOut = APP_SHORTCUTS.find((s) => s.id === "zoom-out")!;
		expect(shortcutKeysFor(zoomOut, true)).toBe("⌘-");
		expect(shortcutKeysFor(zoomOut, false)).toBe("Ctrl+Alt+-");
	});

	it("shortcutsInCategory returns only that category, in registry order", () => {
		const nav = shortcutsInCategory("navigation");
		expect(nav.length).toBeGreaterThan(0);
		expect(nav.every((s) => s.category === "navigation")).toBe(true);
		expect(nav[0].id).toBe("go-to-project");
	});

	it("only valid scopes are used", () => {
		for (const s of APP_SHORTCUTS) {
			expect(["both", "desktop", "remote", undefined]).toContain(s.scope);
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

	it("open-in yields to the browser in remote mode (desktop-scoped)", () => {
		// Cmd/Ctrl+O is the browser's native Open-File dialog, so the app-level
		// shortcut must not apply in remote — it opens an app on the host the
		// remote user can't see.
		const openIn = APP_SHORTCUTS.find((s) => s.id === "open-in")!;
		expect(openIn.scope).toBe("desktop");
		expect(appShortcutsForMode(true).map((s) => s.id)).not.toContain("open-in");
		expect(matchesShortcut(key("KeyO", { meta: true }), "open-in", { ...desktopMac, remote: true })).toBe(false);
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

	it("shortcutKeysForMode applies the remote display only in remote mode", () => {
		const switchProject = APP_SHORTCUTS.find((s) => s.id === "switch-project")!;
		expect(shortcutKeysForMode(switchProject, true, false)).toBe("⌘1–9");
		expect(shortcutKeysForMode(switchProject, true, true)).toBe("G then 1–9");
		const palette = APP_SHORTCUTS.find((s) => s.id === "command-palette")!;
		expect(shortcutKeysForMode(palette, true, true)).toBe(shortcutKeysForMode(palette, true, false));
	});

	it("drops a browser-owned binding from the remote combo but keeps its sibling", () => {
		// ⌘N opens a browser window that we cannot cancel, so remote falls back to `C`.
		const newTask = APP_SHORTCUTS.find((s) => s.id === "new-task")!;
		expect(shortcutKeysForMode(newTask, true, false)).toBe("⌘N / C");
		expect(shortcutKeysForMode(newTask, true, true)).toBe("C");
		expect(matchesShortcut(key("KeyN", { meta: true }), "new-task", { ...desktopMac, remote: true })).toBe(false);
		expect(matchesShortcut(key("KeyC"), "new-task", { ...desktopMac, remote: true })).toBe(true);
	});

	it("go-to-task yields ⇧⌘J to the browser in remote and points at ⇧⌘K + Tab", () => {
		// Chrome keeps ⇧⌘J (downloads) / Ctrl+Shift+J (DevTools console) for itself.
		const goToTask = APP_SHORTCUTS.find((s) => s.id === "go-to-task")!;
		expect(matchesShortcut(key("KeyJ", { meta: true, shift: true }), "go-to-task", desktopMac)).toBe(true);
		expect(matchesShortcut(key("KeyJ", { meta: true, shift: true }), "go-to-task", { ...desktopMac, remote: true })).toBe(false);
		expect(shortcutKeysForMode(goToTask, true, true)).toBe("⇧⌘K then ⇥");
	});
});

describe("matchesShortcut", () => {
	it("matches the platform modifier exactly, not either one", () => {
		expect(matchesShortcut(key("KeyK", { meta: true, shift: true }), "go-to-project", desktopMac)).toBe(true);
		expect(matchesShortcut(key("KeyK", { ctrl: true, shift: true }), "go-to-project", desktopMac)).toBe(false);
		// On Linux the same registry entry means Ctrl.
		expect(matchesShortcut(key("KeyK", { ctrl: true, shift: true }), "go-to-project", { ...desktopMac, mac: false })).toBe(true);
	});

	it("leaves plain ⌘K / Ctrl+K free for the terminal", () => {
		expect(matchesShortcut(key("KeyK", { meta: true }), "go-to-project", desktopMac)).toBe(false);
		// ⌃K is kill-to-end-of-line in the shell — it must reach the terminal.
		expect(matchesShortcut(key("KeyK", { ctrl: true }), "go-to-project", { ...desktopMac, mac: false })).toBe(false);
	});

	it("keeps a combo and its Shift sibling apart", () => {
		expect(matchesShortcut(key("BracketLeft", { meta: true }), "back", desktopMac)).toBe(true);
		expect(matchesShortcut(key("BracketLeft", { meta: true }), "previous-variant", desktopMac)).toBe(false);
		expect(matchesShortcut(key("BracketLeft", { meta: true, shift: true }), "previous-variant", desktopMac)).toBe(true);
		expect(matchesShortcut(key("BracketLeft", { meta: true, shift: true }), "back", desktopMac)).toBe(false);
	});

	it("suppresses bare-key bindings while typing, but not modifier combos", () => {
		expect(matchesShortcut(key("KeyC"), "new-task", desktopMac)).toBe(true);
		expect(matchesShortcut(key("KeyC"), "new-task", { ...desktopMac, typing: true })).toBe(false);
		expect(matchesShortcut(key("KeyN", { meta: true }), "new-task", { ...desktopMac, typing: true })).toBe(true);
	});

	it("honours the platform field on a default binding", () => {
		expect(matchesShortcut(key("Minus", { meta: true }), "zoom-out", desktopMac)).toBe(true);
		expect(matchesShortcut(key("Minus", { ctrl: true, alt: true }), "zoom-out", desktopMac)).toBe(false);
		expect(
			matchesShortcut(key("Minus", { ctrl: true, alt: true }), "zoom-out", { ...desktopMac, mac: false }),
		).toBe(true);
	});

	it("an unknown id never matches", () => {
		expect(matchesShortcut(key("KeyK", { meta: true }), "no-such-shortcut", desktopMac)).toBe(false);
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

	it("a nulled slot means deliberately unbound", () => {
		setShortcutOverrides({ "go-to-project": { primary: null } });
		expect(matchesShortcut(key("KeyK", { meta: true }), "go-to-project", desktopMac)).toBe(false);
		expect(bindingsFor(specFor("go-to-project"))).toEqual([]);
	});

	it("an unparsable stored binding is dropped, not fatal", () => {
		setShortcutOverrides({ back: { primary: "Bogus+KeyJ" } });
		// The junk primary empties, the untouched alias keeps firing.
		expect(slotBindings(specFor("back"), "primary")).toEqual([]);
		expect(bindingsFor(specFor("back"))).toEqual([{ code: "Minus", mods: ["Ctrl"] }]);
	});

	it("a fixed shortcut ignores an override that somehow reached the store", () => {
		setShortcutOverrides({ escape: { primary: "Mod+KeyE" } });
		expect(bindingsFor(specFor("escape"))).toEqual([]);
	});

	it("overriding the alias leaves the primary on its default", () => {
		setShortcutOverrides({ back: { alias: "Mod+KeyB" } });
		expect(slotBindings(specFor("back"), "primary")).toEqual(slotDefaults(specFor("back"), "primary"));
		expect(matchesShortcut(key("BracketLeft", { meta: true }), "back", desktopMac)).toBe(true);
		expect(matchesShortcut(key("KeyB", { meta: true }), "back", desktopMac)).toBe(true);
		expect(matchesShortcut(key("Minus", { ctrl: true }), "back", desktopMac)).toBe(false);
	});

	it("overriding the primary leaves the alias on its default", () => {
		setShortcutOverrides({ back: { primary: "Mod+KeyB" } });
		expect(slotBindings(specFor("back"), "alias")).toEqual(slotDefaults(specFor("back"), "alias"));
		expect(matchesShortcut(key("KeyB", { meta: true }), "back", desktopMac)).toBe(true);
		expect(matchesShortcut(key("BracketLeft", { meta: true }), "back", desktopMac)).toBe(false);
		expect(matchesShortcut(key("Minus", { ctrl: true }), "back", desktopMac)).toBe(true);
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

	it("findConflict names the alias slot when the alias holds the combo", () => {
		// ⌃- is `back`'s alternative, not its main combo — stealing it must empty
		// only that slot, so the caller has to be told which one it is.
		expect(findConflict("settings", { code: "Minus", mods: ["Ctrl"] })).toEqual({
			ownerId: "back",
			ownerSlot: "alias",
			binding: { code: "Minus", mods: ["Ctrl"] },
		});

		setShortcutOverrides({ "task-hints": { alias: "Mod+KeyJ" } });
		const rebound = findConflict("go-to-project", { code: "KeyJ", mods: ["Mod"] });
		expect(rebound?.ownerId).toBe("task-hints");
		expect(rebound?.ownerSlot).toBe("alias");
	});

	it("counts only shortcuts that still exist, and keeps a removed one's saved override", () => {
		const removed = { "harness-effort-up": { primary: "Shift+ArrowUp" }, "harness-effort-down": { primary: "Mod+KeyJ" } };
		setShortcutOverrides(removed);
		expect(overrideCount()).toBe(0);
		setShortcutOverrides({ ...removed, back: { primary: "Mod+KeyB" } });
		expect(overrideCount()).toBe(1);
		expect(withoutOverride("back")).toEqual(removed);
	});
});

describe("terminal pane shortcuts", () => {
	const paneIds = [
		"pane-close",
		"pane-split-vertical",
		"pane-split-horizontal",
		"pane-zoom",
		"pane-swap-next",
		"pane-swap-prev",
		"tmux-new-window",
	];

	it("are registered as always-on terminal-group shortcuts", () => {
		for (const id of paneIds) {
			const spec = specFor(id);
			expect(spec, `${id} missing from the registry`).toBeTruthy();
			expect(spec.category).toBe("terminal");
			expect(spec.conflictGroup).toBe("terminal");
			expect(isRemappable(spec)).toBe(true);
		}
		expect(shortcutKeysFor(specFor("pane-close"), true)).toBe("⌘W");
		expect(shortcutKeysFor(specFor("pane-split-vertical"), true)).toBe("⌘D");
		expect(shortcutKeysFor(specFor("pane-split-horizontal"), true)).toBe("⇧⌘D");
		expect(shortcutKeysFor(specFor("tmux-new-window"), true)).toBe("⌘T");
		expect(shortcutKeysFor(specFor("pane-zoom"), true)).toBe("⇧⌘Enter");
		expect(shortcutKeysFor(specFor("pane-swap-prev"), true)).toBe("⇧⌘,");
		expect(shortcutKeysFor(specFor("pane-swap-next"), true)).toBe("⇧⌘.");
	});

	it("zoom and swap do not shadow variant cycling or Settings", () => {
		// ⇧⌘[ / ⇧⌘] cycle variants and ⌘, opens Settings. A terminal holds focus most
		// of the time here, so a terminal-group shortcut sitting on those combos would
		// silently kill them — different conflict groups would NOT have caught it.
		const stolen = [
			{ code: "BracketLeft", mods: ["Mod", "Shift"] },
			{ code: "BracketRight", mods: ["Mod", "Shift"] },
			{ code: "Comma", mods: ["Mod"] },
		] as const;
		for (const id of ["pane-zoom", "pane-swap-next", "pane-swap-prev"]) {
			for (const binding of bindingsFor(specFor(id))) {
				expect(
					stolen.some((s) => bindingsEqual(binding, { code: s.code, mods: [...s.mods] })),
					`${id} took ${serializeBinding(binding)} from an app-level shortcut`,
				).toBe(false);
			}
		}
	});

	it("do not compete with the app-level combo space", () => {
		// They fire only while a terminal has focus, so an app-group shortcut is
		// free to claim ⌘W / ⌘D / ⌘T without a conflict warning.
		for (const binding of [
			{ code: "KeyW", mods: ["Mod"] as const },
			{ code: "KeyD", mods: ["Mod"] as const },
			{ code: "KeyD", mods: ["Mod", "Shift"] as const },
			{ code: "KeyT", mods: ["Mod"] as const },
		]) {
			expect(
				findConflict("go-to-project", { code: binding.code, mods: [...binding.mods] }),
				`${serializeBinding({ code: binding.code, mods: [...binding.mods] })} leaked into the app group`,
			).toBeNull();
		}
		// Inside the terminal group they still guard each other.
		expect(findConflict("terminal-search", { code: "KeyW", mods: ["Mod"] })?.ownerId).toBe("pane-close");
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

	it("Ctrl+D splits no pane on Linux — it reaches the shell", () => {
		const inTerminal = { ...desktopLinux, terminal: true };
		expect(matchesShortcut(key("KeyD", { ctrl: true }), "pane-split-vertical", inTerminal)).toBe(false);
		// The Linux default is the terminal-emulator convention instead.
		expect(matchesShortcut(key("KeyE", { ctrl: true, shift: true }), "pane-split-vertical", inTerminal)).toBe(true);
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

describe("keyboard lock", () => {
	it("revives browser-owned bindings while the lock is held", () => {
		const locked = { ...desktopMac, remote: true, keyboardLocked: true };
		expect(matchesShortcut(key("KeyN", { meta: true }), "new-task", { ...locked, keyboardLocked: false })).toBe(false);
		expect(matchesShortcut(key("KeyN", { meta: true }), "new-task", locked)).toBe(true);
		expect(matchesShortcut(key("Digit0", { meta: true }), "jump-operations", locked)).toBe(true);
	});
});

describe("user overrides", () => {
	it("re-recording a default combo keeps its browser protection", () => {
		// An override stores only the combo, so a naive round-trip would drop
		// `desktopOnly` and re-arm ⌘N in the browser.
		setShortcutOverrides({ "new-task": { primary: "Mod+KeyN" } });
		expect(matchesShortcut(key("KeyN", { meta: true }), "new-task", { ...desktopMac, remote: true })).toBe(false);
		expect(matchesShortcut(key("KeyN", { meta: true }), "new-task", desktopMac)).toBe(true);
	});
});

describe("paletteShortcutKeys", () => {
	it("shows one platform-correct combo, not the whole alternatives list", () => {
		expect(paletteShortcutKeys("go-to-task", true, false)).toBe("⇧⌘J");
		expect(paletteShortcutKeys("go-to-task", false, false)).toBe("Ctrl+Shift+J");
		expect(paletteShortcutKeys("back", true, false)).toBe("⌘[");
	});

	it("follows the browser's rules in remote mode", () => {
		expect(paletteShortcutKeys("go-to-task", true, true)).toBe("⇧⌘K then ⇥");
		// ⌘N belongs to the browser there; the bare-key alias is what still works.
		expect(paletteShortcutKeys("new-task", true, true)).toBe("C");
	});

	it("is empty when nothing pressable applies", () => {
		expect(paletteShortcutKeys("no-such-shortcut", true, false)).toBe("");
		expect(paletteShortcutKeys("zoom-in", true, true)).toBe("");
	});

	it("shows the user's rebind", () => {
		setShortcutOverrides({ settings: { primary: "Mod+Shift+Comma" } });
		expect(paletteShortcutKeys("settings", true, false)).toBe("⇧⌘,");
	});
});
