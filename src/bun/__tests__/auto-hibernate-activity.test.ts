import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../shared/types";

vi.mock("../pty-server", () => ({ getNativeTaskOutputTime: vi.fn(), getSessionTmuxName: vi.fn(() => "dev3-task") }));
vi.mock("../tmux", () => ({ PEEK_PANE_FORMAT: "activity", PANE_SPLIT_LAYOUT_FORMAT: "layout", DEFAULT_TMUX_SOCKET: "default", tmux: { listPanes: vi.fn(), hasSession: vi.fn() } }));
vi.mock("../native-task-panes", () => ({ nativeTaskPanesState: vi.fn() }));
vi.mock("../instance-broadcast", () => ({ discoverPeerSockets: vi.fn(() => []) }));
vi.mock("../rpc-handlers/tmux-pty/dev-servers", () => ({ readLiveDevServerNames: vi.fn(async () => []) }));
vi.mock("../scheduled-message-author", () => ({ liveAgentPaneIds: vi.fn() }));

import { readAutoHibernateOutputAt } from "../auto-hibernate-activity";
import { getNativeTaskOutputTime } from "../pty-server";
import { tmux, PEEK_PANE_FORMAT, PANE_SPLIT_LAYOUT_FORMAT } from "../tmux";
import { nativeTaskPanesState } from "../native-task-panes";
import { discoverPeerSockets } from "../instance-broadcast";
import { readLiveDevServerNames } from "../rpc-handlers/tmux-pty/dev-servers";

const task = { id: "task", projectId: "project", terminalBackend: "tmux", tmuxSocket: "task-socket" } as Task;
const pane = { paneId: "%1", windowActivity: 20, agentTag: "1", dead: false };

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(discoverPeerSockets).mockReturnValue([]);
	vi.mocked(readLiveDevServerNames).mockResolvedValue([]);
	vi.mocked(tmux.hasSession).mockResolvedValue(true);
	vi.mocked(tmux.listPanes).mockResolvedValue([pane] as never);
	vi.mocked(nativeTaskPanesState).mockResolvedValue({ panes: [{ paneId: "one", alive: true }] } as never);
	vi.mocked(getNativeTaskOutputTime).mockReturnValue(30_000);
});

describe("real automatic hibernation eligibility probe", () => {
	it("requires exactly one marked agent pane across every tmux window on the task socket", async () => {
		expect(await readAutoHibernateOutputAt(task)).toBe(20_000);
		expect(tmux.listPanes).toHaveBeenCalledWith(PANE_SPLIT_LAYOUT_FORMAT, { target: "dev3-task", scope: "session", socket: "task-socket" });
		expect(tmux.listPanes).toHaveBeenCalledWith(PEEK_PANE_FORMAT, { target: "dev3-task", scope: "session", socket: "task-socket" });
	});

	it("protects a live dev server even after its declaration is removed", async () => {
		vi.mocked(readLiveDevServerNames).mockResolvedValue(["removed-from-config"]);
		expect(await readAutoHibernateOutputAt(task)).toBeNull();
		expect(tmux.listPanes).not.toHaveBeenCalled();
	});

	it("propagates unknown server and terminal state so callers keep tasks awake", async () => {
		vi.mocked(readLiveDevServerNames).mockRejectedValueOnce(new Error("unreadable server"));
		await expect(readAutoHibernateOutputAt(task)).rejects.toThrow("unreadable server");
		vi.mocked(tmux.listPanes).mockRejectedValueOnce(new Error("unreadable terminal"));
		await expect(readAutoHibernateOutputAt(task)).rejects.toThrow("unreadable terminal");
	});
});

