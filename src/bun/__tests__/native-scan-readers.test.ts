import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Task } from "../../shared/types";

vi.mock("../logger", () => ({
	createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock("../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn() }));

const mocks = vi.hoisted(() => ({
	backend: vi.fn(() => "native"),
	readPanes: vi.fn(),
}));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: mocks.backend }));
vi.mock("../task-aux-panes", () => ({
	auxPaneMarker: (taskId: string, _purpose: string, slot?: string) => `/tmp/${taskId}-${slot}.`,
}));
vi.mock("../native-task-panes", () => ({
	nativeTaskIdsOnDisk: async () => [],
	nativeTaskPaneRecords: mocks.readPanes,
}));

import { setNativePaneRecordsReader } from "../port-scanner";
import { nativePaneRecordsReader, probeNativeDevServer } from "../native-scan-readers";

const task = { id: "aaaabbbb-1111-2222-3333-444455556666" } as Task;

beforeEach(() => {
	vi.clearAllMocks();
	mocks.backend.mockReturnValue("native");
	mocks.readPanes.mockResolvedValue([
		{ paneId: "pane-1", hostPid: 10, shellPid: 11, command: ["zsh", "/tmp/agent.sh"] },
		{ paneId: "pane-2", hostPid: 20, shellPid: 21, command: ["sh", `/tmp/${task.id}-dev-web.sh`] },
	]);
	setNativePaneRecordsReader(nativePaneRecordsReader);
});

describe("probeNativeDevServer", () => {
	it("reports a pane whose shell is gone as not alive", async () => {
		expect(await probeNativeDevServer(task, "", "web", new Map([[1, [10, 20]], [10, [11]]]))).toEqual({
			alive: false,
			rootPid: null,
		});
	});
});
