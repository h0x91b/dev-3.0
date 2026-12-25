import { describe, expect, it } from "vitest";
import { agentInstallCommand } from "../../shared/agent-install";
import { DEFAULT_AGENTS } from "../../shared/types";

const omp = DEFAULT_AGENTS.find((a) => a.id === "builtin-omp")!;
DEFAULT_AGENTS.find((a) => a.id === "builtin-pi")!;

describe("agentInstallCommand", () => {
	it("never overrides a command the user edited", () => {
		expect(agentInstallCommand({ ...omp, installCommand: "bun install -g @oh-my-pi/pi-coding-agent" }, "win32"))
			.toBe("bun install -g @oh-my-pi/pi-coding-agent");
	});
});

