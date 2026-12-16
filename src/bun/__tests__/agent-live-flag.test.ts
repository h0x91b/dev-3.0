import { describe, expect, it, vi } from "vitest";

vi.mock("../tmux/binary", () => ({ getTmuxBinary: () => "/pinned/tmux" }));

import { agentLiveFlag } from "../agent-live-flag";

describe("agentLiveFlag", () => {
	it("flags an agent launch with the pinned tmux binary", () => {
		expect(agentLiveFlag("claude")).toEqual({ tmuxBinary: "/pinned/tmux", option: "@dev3_agent_live" });
		expect(agentLiveFlag("/usr/local/bin/codex --no-alt-screen")).toEqual({ tmuxBinary: "/pinned/tmux", option: "@dev3_agent_live" });
	});

	// A shell as the "agent" would read a quote line as `> file`: it never gets the flag.
	it("never flags a shell or a missing command", () => {
		for (const command of ["bash", "/bin/zsh", "-zsh", "sh -l", "fish", undefined, "", "  "]) {
			expect(agentLiveFlag(command), String(command)).toBeUndefined();
		}
	});
});
