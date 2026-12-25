import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../rpc", () => ({ api: { request: { clearAgentBinaryPath: vi.fn() } } }));

import { api } from "../rpc";
import { toast } from "../toast";
import { showStaleAgentPathToast } from "../stale-agent-path-toast";

const t = ((key: string, vars?: Record<string, string>) => (vars ? `${key} ${JSON.stringify(vars)}` : key)) as never;
const detail = { agentId: "builtin-claude", agentName: "Claude Code", path: "/Users/me/.nvm/bin/claude", command: "claude" };

describe("showStaleAgentPathToast", () => {
	beforeEach(() => vi.restoreAllMocks());

	it("warns without printing the home-directory path and resets it in one click", async () => {
		const warning = vi.spyOn(toast, "warning").mockImplementation(() => 1 as never);
		const success = vi.spyOn(toast, "success").mockImplementation(() => 1 as never);
		vi.mocked(api.request.clearAgentBinaryPath).mockResolvedValue(undefined as never);
		showStaleAgentPathToast(detail, t);
		const [message, opts] = warning.mock.calls[0];
		expect(message).not.toContain(detail.path);
		const reset = opts!.actions!.find((a) => a.label === "toast.staleAgentPathReset")!;
		reset.onClick();
		await vi.waitFor(() => expect(api.request.clearAgentBinaryPath).toHaveBeenCalledWith({ agentId: "builtin-claude" }));
		await vi.waitFor(() => expect(success).toHaveBeenCalled());
	});
});
