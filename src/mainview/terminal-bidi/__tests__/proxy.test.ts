import type { GhosttyCell } from "ghostty-web";
import { describe, expect, it } from "vitest";
import {
	createBidiRenderable,
	createBidiScrollback,
	installBidiRender,
	isBidiRenderInstalled,
	uninstallBidiRender,
} from "../proxy";
import { paintedText, row } from "./fixtures";

function innerBuffer(rows: GhosttyCell[][], cursor = { x: 0, y: 0, visible: true }) {
	const state = { cursor, dirty: new Set<number>() };
	const calls = { getLine: [] as number[], grapheme: [] as [number, number][] };
	return {
		calls,
		state,
		getLine(y: number) {
			calls.getLine.push(y);
			return rows[y] ?? null;
		},
		getCursor: () => ({ ...state.cursor }),
		getDimensions: () => ({ cols: 80, rows: rows.length }),
		isRowDirty: (y: number) => state.dirty.has(y),
		needsFullRedraw: () => false,
		clearDirty: () => state.dirty.clear(),
		getGraphemeString(rowIndex: number, col: number) {
			calls.grapheme.push([rowIndex, col]);
			return `<${rowIndex}:${col}>`;
		},
	};
}

describe("createBidiRenderable", () => {
	it("returns cells in visual order for a right-to-left row", () => {
		const inner = innerBuffer([row("abc שלום")]);
		const proxy = createBidiRenderable(inner);
		proxy.beginFrame();

		expect(paintedText(proxy.getLine(0) ?? [])).toBe("abc םולש");
	});
});

describe("installBidiRender", () => {
	function fakeRenderer() {
		const seen: { buffer: unknown; scrollback: unknown; args: unknown[] }[] = [];
		return {
			seen,
			render(
				buffer: Parameters<typeof createBidiRenderable>[0],
				forceAll?: boolean,
				viewportY?: number,
				scrollback?: Parameters<typeof createBidiScrollback>[0],
				opacity?: number,
			) {
				seen.push({ buffer, scrollback, args: [forceAll, viewportY, opacity] });
			},
		};
	}

	it("restores the vendor's own render on uninstall", () => {
		const renderer = fakeRenderer();
		const original = renderer.render;
		installBidiRender(renderer);
		uninstallBidiRender(renderer);

		expect(renderer.render).toBe(original);
		expect(isBidiRenderInstalled(renderer)).toBe(false);

		const inner = innerBuffer([row("שלום")]);
		renderer.render(inner);
		expect(renderer.seen[0].buffer).toBe(inner);
	});
});
