import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodingAgent } from "../../shared/types";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const ompAgent: CodingAgent = {
	id: "builtin-omp",
	name: "Oh My Pi",
	baseCommand: "omp",
	installCommand: "curl -fsSL https://omp.sh/install | sh",
	configurations: [{ id: "omp-default", name: "Default" }],
	defaultConfigId: "omp-default",
};
const claudeAgent: CodingAgent = {
	id: "builtin-claude",
	name: "Claude",
	baseCommand: "claude",
	configurations: [
		{ id: "claude-default", name: "Default" },
		{ id: "claude-wrapper", name: "Wrapper", baseCommandOverride: "my-claude" },
		{ id: "claude-opus", name: "Opus", model: "claude-opus-5" },
	],
	defaultConfigId: "claude-default",
};

// The async wrapper hands out a promise the spy never observes — vi.fn attaches
// handlers to its own return value, which would hide an unhandled rejection.
const getAllAgentsSpy = vi.fn(async () => [ompAgent, claudeAgent]);
vi.mock("../agents", () => ({
	getAllAgents: async () => await getAllAgentsSpy(),
	findConfig: (agent: CodingAgent, configId: string | null | undefined) =>
		agent.configurations.find((c) => c.id === configId) ?? agent.configurations[0],
}));
vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => ({ defaultAgentId: "builtin-claude", defaultConfigId: "claude-default" })),
}));
const installedBinaries = new Set<string>();
vi.mock("../rpc-handlers/shared-pure", () => ({
	resolveBinaryPath: vi.fn((name: string, override?: string) => ({
		resolvedPath: override ?? (installedBinaries.has(name) ? `/usr/local/bin/${name}` : undefined),
		customPathError: false,
	})),
}));

import { loadSettings } from "../settings";
import { assertLaunchAgentsInstalled, findMissingLaunchAgent } from "../agent-launch-availability";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

beforeEach(() => {
	installedBinaries.clear();
	installedBinaries.add("claude");
});

describe("findMissingLaunchAgent", () => {
	it("reports a missing harness with its install command", async () => {
		const missing = await findMissingLaunchAgent([{ agentId: "builtin-omp", configId: "omp-default" }]);
		expect(missing).toEqual({
			agentId: "builtin-omp",
			agentName: "Oh My Pi",
			binaryName: "omp",
			installCommand: process.platform === "win32" ? "irm https://omp.sh/install.ps1 | iex" : "curl -fsSL https://omp.sh/install | sh",
		});
	});

	it("reports the agent missing when its custom path is broken, even though the binary is on PATH", async () => {
		installedBinaries.add("omp");
		vi.mocked(loadSettings).mockResolvedValueOnce({ agentCustomBinaryPaths: { "builtin-omp": "/gone/omp" }, strictAgentCustomBinaryPaths: { "builtin-omp": "/gone/omp" } } as never);
		expect((await findMissingLaunchAgent([{ agentId: "builtin-omp", configId: null }]))?.agentId).toBe("builtin-omp");
	});

	it("never blocks when the PATH lookup throws or the probe itself fails", async () => {
		const { resolveBinaryPath } = await import("../rpc-handlers/shared-pure");
		vi.mocked(resolveBinaryPath).mockImplementationOnce(() => { throw new Error("which crashed"); });
		expect(await findMissingLaunchAgent([{ agentId: "builtin-omp", configId: null }]), "PATH lookup throws").toBeNull();
		getAllAgentsSpy.mockRejectedValueOnce(new Error("agents.json unreadable"));
		expect(await findMissingLaunchAgent([{ agentId: "builtin-omp", configId: null }]), "probe fails").toBeNull();
	});

	it("leaves no unhandled rejection when settings throw synchronously", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on("unhandledRejection", onUnhandled);
		try {
			vi.mocked(loadSettings).mockImplementationOnce(() => { throw new Error("no loadSettings"); });
			getAllAgentsSpy.mockImplementationOnce(() => Promise.reject(new Error("agents also failed")));
			expect(await findMissingLaunchAgent([{ agentId: "builtin-omp", configId: null }])).toBeNull();
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(unhandled).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});
});

describe("assertLaunchAgentsInstalled", () => {
	it("passes a dev3 variant while Own harness is on and refuses it while off, whatever else the launch holds", async () => {
		installedBinaries.add("claude");
		const launches = [{ agentId: "builtin-claude" }, { agentId: "builtin-dev3", configId: "dev3-never-ask" }];
		setOwnHarnessEnabled(true);
		try {
			await expect(assertLaunchAgentsInstalled(launches)).resolves.toBeUndefined();
		} finally {
			setOwnHarnessEnabled(false);
		}
		await expect(assertLaunchAgentsInstalled(launches)).rejects.toThrow(OWN_AGENT_NAME);
	});
});

