import { describe, expect, it, vi } from "vitest";
import type { AgentFamily } from "../../shared/types";

vi.mock("../tmux/binary", () => ({ getTmuxBinary: () => "/pinned/tmux" }));

import { agentLiveFlag } from "../agent-live-flag";

const FLAG = { tmuxBinary: "/pinned/tmux", option: "@dev3_agent_live" };
const flag = (baseCommand: string | undefined, family?: AgentFamily, tmuxBackend = true) =>
	agentLiveFlag({ baseCommand, family, tmuxBackend });

describe("agentLiveFlag", () => {
	it("flags a tmux launch of an agent CLI dev3 knows, detected or declared", () => {
		expect(flag("claude")).toEqual(FLAG);
		expect(flag("/usr/local/bin/codex")).toEqual(FLAG);
		// A wrapper around a real agent declares what it is.
		expect(flag("/opt/bin/my-claude-wrapper", "claude")).toEqual(FLAG);
	});

	// The review's live probes: `env bash --norc -i` and a script that execs bash both got the
	// flag under a first-word denylist, and the quote truncated victim.txt.
	it("never flags a generic harness, which may be a shell in disguise", () => {
		const disguised = ["env bash --norc -i", "/usr/bin/env zsh -l", "./my-agent", "nu", "xonsh", "pwsh", "elvish", "ssh devbox", "tmux attach", "nix-shell", "docker exec -it c bash"];
		for (const command of disguised) {
			expect(flag(command), command).toBeUndefined();
			expect(flag(command, "none"), `${command} (none)`).toBeUndefined();
		}
	});

	it("never flags a shell, a missing command, or a native launch", () => {
		for (const command of ["bash", "/bin/zsh", "-zsh", "sh -l", "fish", undefined, "", "  "]) {
			expect(flag(command), String(command)).toBeUndefined();
		}
		expect(flag("bash", "claude")).toBeUndefined();
		expect(flag("claude", undefined, false)).toBeUndefined();
	});
});
