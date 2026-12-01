import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { Z_LAYER } from "../z-layers";

const ROOT = resolve(__dirname, "..");

/** Every place in the renderer allowed at or above the toast layer, and why. */
const ABOVE_TOAST: Record<string, string> = {
	"board-views/BoardViewChrome.tsx": "anchored board-view settings panel",
	"components/AgentAccountIndicator.tsx": "account switcher dropdown",
	"components/CompletionOwnerMenu.tsx": "anchored menu",
	"components/FavoritesMenu.tsx": "anchored menu",
	"components/ImageSaveMenu.tsx": "anchored menu",
	"components/OpenInMenu.tsx": "anchored menu",
	"components/PriorityPicker.tsx": "anchored dropdown",
	"components/Select.tsx": "dropdown panel",
	"components/TaskContextMenu.tsx": "context menu",
	"components/Tooltip.tsx": "popover-tier tooltip that rides on menus",
	"components/ViewportLab.tsx": "developer viewport diagnostics overlay",
	"components/agent-traffic/traffic-nodes.css": "calendar dropdown",
	"components/task-info-panel/TaskDevServer.tsx": "anchored hint popover",
	"task-header/builtin-git.tsx": "anchored menu",
	"task-header/builtin-status.tsx": "anchored hover popover",
};

/** Markup for a separate document (an artifact iframe): its own stacking context, not the app's. */
const OWN_DOCUMENT = new Set(["utils/artifactCommentScript.ts", "utils/artifactDocument.ts"]);

const Z_PATTERNS = [/\bz-\[(\d+)\]/g, /z-index:\s*(\d+)/g, /zIndex:\s*(\d+)/g];

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return name === "__tests__" ? [] : sourceFiles(path);
		return /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
	});
}

function zValuesByFile(): Map<string, number[]> {
	const out = new Map<string, number[]>();
	for (const path of sourceFiles(ROOT)) {
		const text = readFileSync(path, "utf8");
		const values = Z_PATTERNS.flatMap((pattern) => [...text.matchAll(pattern)].map((m) => Number(m[1])));
		if (values.length > 0) out.set(relative(ROOT, path), values);
	}
	return out;
}

describe("renderer z-index scale", () => {
	const files = zValuesByFile();

	it("keeps the tiers in ascending order", () => {
		const tiers = Object.values(Z_LAYER);
		expect([...tiers].sort((a, b) => a - b)).toEqual(tiers);
	});

	it("lets nothing but anchored menus reach the toast layer", () => {
		const offenders = [...files]
			.filter(([file]) => !(file in ABOVE_TOAST) && !OWN_DOCUMENT.has(file))
			.flatMap(([file, values]) => values.filter((v) => v >= Z_LAYER.toast).map((v) => `${file}: ${v}`));
		// A modal or overlay here hides every toast it raises. Put it in the modal tier
		// (≤ Z_LAYER.modal); only a press-to-open menu may go above, via ABOVE_TOAST.
		expect(offenders).toEqual([]);
	});

	it("keeps the menu tier capped and the allowlist honest", () => {
		for (const file of Object.keys(ABOVE_TOAST)) {
			const above = (files.get(file) ?? []).filter((v) => v >= Z_LAYER.toast);
			expect(above.length, `${file} no longer needs ABOVE_TOAST`).toBeGreaterThan(0);
			expect(Math.max(...above), file).toBeLessThanOrEqual(Z_LAYER.menu);
		}
	});
});
