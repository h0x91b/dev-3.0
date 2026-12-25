import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));

import { sendRequest } from "../socket-client";
import { parseArgs } from "../args";
import { handleAgentExitedHook } from "../commands/agent-exited";

const mockSend = vi.mocked(sendRequest);
const SOCKET = "/tmp/test.sock";

// The exact argv the launch wrapper runs: `agentExitReportArgv` + the exit code.
const wrapperArgs = (code: string) => parseArgs(["--task", "task-1", "--session", "s-1", code]);

beforeEach(() => {
	vi.stubEnv("TMUX_PANE", "");
	vi.stubEnv("DEV3_PANE_ID", "");
	mockSend.mockReset();
	mockSend.mockResolvedValue({ id: "1", ok: true, data: {} });
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("dev3 hook agent-exited", () => {
	it("names the pane the agent ran in, tmux's or a native one's, so the app clears that pane's state only", async () => {
		const context = { projectId: "p-1", taskId: "task-1", socketPath: SOCKET };
		vi.stubEnv("DEV3_PANE_ID", "native-2");
		await handleAgentExitedHook(wrapperArgs("0"), SOCKET, context);
		expect(mockSend.mock.calls[0]![2]).toMatchObject({ paneId: "native-2" });
		vi.stubEnv("DEV3_PANE_ID", "");
		vi.stubEnv("TMUX_PANE", "%4");
		await handleAgentExitedHook(wrapperArgs("0"), SOCKET, context);
		expect(mockSend.mock.calls[1]![2]).toMatchObject({ paneId: "%4" });
		vi.stubEnv("DEV3_PANE_ID", "native-2");
		await handleAgentExitedHook(wrapperArgs("0"), SOCKET, context);
		expect(mockSend.mock.calls[2]![2]).toMatchObject({ paneId: "native-2" });
	});
});
