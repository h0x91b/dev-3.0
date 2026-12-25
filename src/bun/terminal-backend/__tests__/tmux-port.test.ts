/**
 * The tmux port's mapping onto the typed tmux client: which client method each
 * product operation uses and with which arguments. Keeps tmux grammar assertions
 * in one place instead of leaking into the contract tests.
 */

import { describe, expect, it, vi } from "vitest";
import type { TmuxClient } from "../../tmux";
import { PANE_SWITCHER_FORMAT } from "../../tmux/formats";
import { tmuxBackendPort } from "../tmux-port";

function stubClient() {
	return {
		hasSession: vi.fn(async () => true),
		newSessionDetached: vi.fn(async () => ({ stderr: "" })),
		listPanes: vi.fn(async () => [{ paneId: "%1", active: true }]),
		activePaneId: vi.fn(async () => "%1"),
		splitWindow: vi.fn(async () => ({ paneId: "%2", stderr: "" })),
		selectPane: vi.fn(async () => undefined),
		sendKeys: vi.fn(async () => undefined),
		resizeWindow: vi.fn(async () => undefined),
		capturePane: vi.fn(async () => "text"),
		capturePaneWithFacts: vi.fn(async () => ({
			facts: {
				paneId: "%1",
				width: 120,
				height: 2,
				dead: false,
				pid: 7788,
				serverEpoch: 1785758259,
				historySize: 3,
				alternateScreen: false,
			},
			rows: ["old-1", "old-2", "old-3", "screen-1", "screen-2"],
		})),
		killPane: vi.fn(async () => undefined),
		killSession: vi.fn(async () => undefined),
	};
}

function portFor(client: ReturnType<typeof stubClient>) {
	return tmuxBackendPort(client as unknown as TmuxClient);
}

describe("tmuxBackendPort", () => {
	it("maps create, list, literal write, resize and best-effort teardown onto the typed client", async () => {
		const client = stubClient();
		const port = portFor(client);
		await port.newSessionDetached("task-a", { cwd: "/w", env: { A: "1" }, command: "sh" });
		expect(client.newSessionDetached).toHaveBeenCalledWith({
			sessionName: "task-a",
			cwd: "/w",
			env: { A: "1" },
			command: "sh",
		});

		await expect(port.listPanes("task-a")).resolves.toEqual([{ paneId: "%1", active: true }]);
		expect(client.listPanes).toHaveBeenCalledWith(PANE_SWITCHER_FORMAT, {
			target: "task-a",
			scope: "session",
		});

		// Literal, so control bytes are not read as key names.
		await port.writePane("%1", "echo hi\r");
		expect(client.sendKeys).toHaveBeenCalledWith("%1", ["echo hi\r"], { literal: true });

		await port.resize("task-a", 120, 40);
		expect(client.resizeWindow).toHaveBeenCalledWith({ target: "task-a", cols: 120, rows: 40 });

		await port.killPane("%1", true);
		await port.killSession("task-a", false);
		expect(client.killPane).toHaveBeenCalledWith("%1", { bestEffort: true });
		expect(client.killSession).toHaveBeenCalledWith("task-a", { bestEffort: false });
	});
});
