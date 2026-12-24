import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { MENU_FLOOR, POPOVER_FLOOR, Z_LAYER } from "../z-layers";

const ROOT = resolve(__dirname, "..");

/**
 * Every literal z-index above the toast layer, per file, exactly. Pinned in both
 * directions: a new surface climbing over the toasts fails, and so does a popover or
 * menu that drops beneath them (which is how toasts came to cover header flyouts).
 */
const ABOVE_TOAST: Record<string, number[]> = {
	"board-views/BoardViewChrome.tsx": [9999],
	"components/AgentAccountIndicator.tsx": [10000],
	"components/CompletionOwnerMenu.tsx": [9999],
	"components/ControlMenu.tsx": [10000, 10001],
	"components/Dev3AccountField.tsx": [10000],
	"components/FavoritesMenu.tsx": [10000],
	"components/FileExplorer.tsx": [10000, 10001],
	"components/HeaderFlyoutPanel.tsx": [1200],
	"components/HelpCard.tsx": [1250],
	"components/ImageSaveMenu.tsx": [10000],
	"components/MoveToProjectPicker.tsx": [1200],
	"components/OpenInMenu.tsx": [10000],
	"components/PriorityPicker.tsx": [9999],
	"components/Select.tsx": [9999, 9999],
	"components/TaskContextMenu.tsx": [10000],
	"components/TaskPrStatusPopover.tsx": [1200],
	"components/TaskRefPreviewCard.tsx": [1100, 1200],
	"components/TerminalWindowNav.tsx": [10000, 10001],
	"components/TmuxSessionManager.tsx": [1200],
	"components/Tooltip.tsx": [1200, 10100],
	"components/ViewportLab.tsx": [9999, 10000],
	"components/agent-traffic/traffic-nodes.css": [9999],
	"components/task-info-panel/PanelRestoreControl.tsx": [10000, 10001],
	"components/task-info-panel/TaskDevServer.tsx": [9999],
	"components/task-info-panel/TaskExposedPorts.tsx": [1150, 1200],
	"plugins/SlotItems.tsx": [10001],
	"task-header/builtin-git.tsx": [9999],
	"task-header/builtin-status.tsx": [9999],
};

/** Markup for a separate document (an artifact iframe): its own stacking context, not the app's. */
const OWN_DOCUMENT = new Set(["utils/artifactCommentScript.ts", "utils/artifactDocument.ts"]);

/** Attributes that mark an element as a menu, tooltip or anchored popover. */
const MENU_MARKER = /role="(menu|tooltip|listbox)"|data-menu-surface|data-header-flyout/;
const COMMENT_LINE = /^\s*(\/\/|\*|\/\*|\{\/\*)/;
const Z_VALUE = /\bz-\[(\d+)\]|z-index:\s*(\d+)|zIndex:\s*(\d+)/g;

interface ZHit {
	file: string;
	line: number;
	value: number;
	/** The hit's line and the eight before it: enough to reach the element's attributes. */
	context: string;
}

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return name === "__tests__" ? [] : sourceFiles(path);
		return /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
	});
}

function scan(): ZHit[] {
	return sourceFiles(ROOT).flatMap((path) => {
		const file = relative(ROOT, path);
		if (OWN_DOCUMENT.has(file)) return [];
		const lines = readFileSync(path, "utf8").split("\n").map((l) => (COMMENT_LINE.test(l) ? "" : l));
		return lines.flatMap((text, i) =>
			[...text.matchAll(Z_VALUE)].map((m) => ({
				file,
				line: i + 1,
				value: Number(m[1] ?? m[2] ?? m[3]),
				context: lines.slice(Math.max(0, i - 8), i + 1).join("\n"),
			})),
		);
	});
}

function inBand(v: number): boolean {
	return (
		v <= Z_LAYER.content ||
		v === Z_LAYER.dock ||
		(v >= 60 && v <= Z_LAYER.modal) ||
		(v >= POPOVER_FLOOR && v <= Z_LAYER.popover) ||
		(v >= MENU_FLOOR && v <= Z_LAYER.menu)
	);
}

describe("renderer z-index scale", () => {
	const hits = scan();

	it("keeps the tiers in ascending order", () => {
		expect(Z_LAYER.modal).toBeLessThan(Z_LAYER.toast);
		expect(Z_LAYER.toast).toBeLessThan(POPOVER_FLOOR);
		expect(POPOVER_FLOOR).toBeLessThanOrEqual(Z_LAYER.popover);
		expect(Z_LAYER.popover).toBeLessThan(MENU_FLOOR);
		expect(MENU_FLOOR).toBeLessThanOrEqual(Z_LAYER.menu);
	});

	it("puts every z-index inside a tier's band", () => {
		const stray = hits.filter((h) => !inBand(h.value)).map((h) => `${h.file}:${h.line} z ${h.value}`);
		expect(stray).toEqual([]);
	});

	it("keeps the app's UI-kit overlays between the chat layers and the lowest dialog layer", () => {
		const bridge = readFileSync(join(ROOT, "ui-kit/bridge.css"), "utf8");
		const overlay = Number(bridge.match(/--dev3-z-overlay:\s*(\d+)\s*;/)?.[1]);
		expect(overlay).toBeGreaterThan(30); // ChatSearch
		expect(overlay).toBeLessThan(50);
	});

	it("pins exactly which surfaces stack above the toasts", () => {
		const above: Record<string, number[]> = {};
		for (const h of hits) if (h.value > Z_LAYER.toast) (above[h.file] ??= []).push(h.value);
		for (const values of Object.values(above)) values.sort((a, b) => a - b);
		// A modal belongs at or below Z_LAYER.modal; a press-to-open menu or anchored
		// popover belongs above the toasts and gets its exact values listed here.
		expect(above).toEqual(ABOVE_TOAST);
	});

	it("keeps menus and popovers out of the bands under the toasts", () => {
		const buried = hits
			.filter((h) => h.value > Z_LAYER.dock && h.value < Z_LAYER.toast && MENU_MARKER.test(h.context))
			.map((h) => `${h.file}:${h.line} z ${h.value}`);
		expect(buried).toEqual([]);
	});
});
