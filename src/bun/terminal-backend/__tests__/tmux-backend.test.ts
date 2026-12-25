/**
 * tmux-adapter specifics the shared conformance suite cannot express: multi-view
 * focus bookkeeping, best-effort teardown of an unknown view, and the wrapping
 * of a tmux-side failure that is NOT a missing view.
 */

import { describe, expect, it } from "vitest";
import { TmuxTerminalBackend } from "../tmux-backend";
import { FakeTmuxWorld } from "./fake-tmux-world";

const SESSION = "task-tmux";

// ── Read-only capture ──────────────────────────────────────────────

describe("TmuxTerminalBackend read-only capture", () => {
	it("reports a pane replaced mid-capture instead of returning its successor's screen", async () => {
		const world = new FakeTmuxWorld();
		const port = world.port();
		let paneId = "";
		const backend = new TmuxTerminalBackend({
			port: {
				...port,
				async capturePane(target, historyLines) {
					// The pane's process is swapped exactly between the two identity checks.
					if (target === paneId) world.replacePaneProcess(target);
					return port.capturePane(target, historyLines);
				},
			},
		});
		const created = await backend.openSession({ id: SESSION, cwd: "/tmp" });
		paneId = created.views[0].id;

		const capture = await backend.captureView(SESSION, paneId);
		expect(capture.availability).toBe("replaced");
		if (capture.availability === "captured") throw new Error("must not carry content");
		expect(capture.reason).toContain("incarnation changed");
	});

	it("keeps the viewport and the history contiguous when output lands mid-capture", async () => {
		const world = new FakeTmuxWorld();
		const port = world.port();
		let paneId = "";
		const backend = new TmuxTerminalBackend({
			port: {
				...port,
				async capturePane(target, historyLines) {
					const captured = await port.capturePane(target, historyLines);
					// Output arriving at the OLD two-call boundary: with two independent
					// reads this shifted the split and duplicated or dropped a row.
					if (target === paneId) await port.writePane(target, "late-row\r");
					return captured;
				},
			},
		});
		const created = await backend.openSession({ id: SESSION, cwd: "/tmp" });
		paneId = created.views[0].id;
		const attachment = await backend.attachView(SESSION, paneId);
		for (let i = 0; i < 40; i++) await attachment.write(`row-${i}\r`);

		const capture = await backend.captureView(SESSION, paneId, { historyLines: 100 });
		if (capture.availability !== "captured") throw new Error(capture.reason);
		const rows = [...capture.content.history, ...capture.content.viewport].filter((row) => row.trim() !== "");
		// Every row appears exactly once, and the sequence has no hole.
		expect(new Set(rows).size).toBe(rows.length);
		const numbers = rows.filter((row) => row.startsWith("row-")).map((row) => Number(row.slice(4)));
		for (let i = 1; i < numbers.length; i++) expect(numbers[i]).toBe(numbers[i - 1]! + 1);
	});
});
