import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(),
	loadTasks: vi.fn(),
	newTaskTerminalBackend: vi.fn(),
	readPreference: vi.fn(),
	getAllAgents: vi.fn(),
	loadSettings: vi.fn(),
	detectRosetta: vi.fn(),
	resolveInstallMethod: vi.fn(),
	resolveInstallDate: vi.fn(),
}));

vi.mock("../data", () => ({
	loadProjects: mocks.loadProjects,
	loadVirtualProjects: mocks.loadVirtualProjects,
	loadTasks: mocks.loadTasks,
	newTaskTerminalBackend: mocks.newTaskTerminalBackend,
}));
vi.mock("../terminal-backend-preference", () => ({
	readNewTaskTerminalBackendPreference: mocks.readPreference,
}));
vi.mock("../agents", () => ({ getAllAgents: mocks.getAllAgents }));
vi.mock("../settings", () => ({ loadSettings: mocks.loadSettings }));
vi.mock("../rosetta", () => ({ detectRosetta: mocks.detectRosetta }));
vi.mock("../self-update", () => ({ resolveInstallMethod: mocks.resolveInstallMethod }));
vi.mock("../install-date", () => ({ resolveInstallDate: mocks.resolveInstallDate }));

import { collectTelemetryProfile } from "../telemetry-profile";

const NOW = Date.UTC(2026, 7, 27);
const DAY = 86_400_000;

const project = (id: string) => ({ id, name: `name-of-${id}`, path: `/secret/${id}` }) as never;
const tasks = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, title: "secret" }));

beforeEach(() => {
	vi.clearAllMocks();
	mocks.loadProjects.mockResolvedValue([project("a"), project("b")]);
	mocks.loadVirtualProjects.mockResolvedValue([]);
	mocks.loadTasks.mockResolvedValue(tasks(3));
	mocks.newTaskTerminalBackend.mockReturnValue(null);
	mocks.readPreference.mockReturnValue(null);
	mocks.getAllAgents.mockResolvedValue([{ id: "a1", name: "Claude Code", isDefault: true }]);
	mocks.loadSettings.mockResolvedValue({ defaultAgentId: "a1" });
	mocks.detectRosetta.mockReturnValue(false);
	mocks.resolveInstallMethod.mockReturnValue("brew-formula");
	mocks.resolveInstallDate.mockResolvedValue(NOW - 100 * DAY);
});

describe("collectTelemetryProfile", () => {
	it("reports Bobr instead of its terminal fallback only while the harness is enabled", async () => {
		const settings = { defaultLaunchAgentId: "builtin-dev3", defaultAgentId: "builtin-claude" };
		mocks.getAllAgents.mockResolvedValue([{ id: "builtin-claude" }]);
		mocks.loadSettings.mockResolvedValue(settings);
		expect((await collectTelemetryProfile(NOW)).defaultAgent).toBe("builtin-dev3");
		mocks.loadSettings.mockResolvedValue({ ...settings, experimentalOwnHarness: false });
		expect((await collectTelemetryProfile(NOW)).defaultAgent).toBe("builtin-claude");
	});

	it("reports counts as buckets, never as numbers", async () => {
		mocks.loadTasks.mockResolvedValue(tasks(60));
		const profile = await collectTelemetryProfile(NOW);
		expect(profile.projectCountBucket).toBe("2-5");
		expect(profile.taskCountBucket).toBe("51-200");
	});

	// Analytics must never be why a launch fails.
	it("survives every probe throwing and still returns a whole profile", async () => {
		mocks.loadProjects.mockRejectedValue(new Error("no disk"));
		mocks.getAllAgents.mockRejectedValue(new Error("no agents"));
		mocks.readPreference.mockImplementation(() => { throw new Error("no settings"); });
		mocks.resolveInstallMethod.mockImplementation(() => { throw new Error("no path"); });
		mocks.resolveInstallDate.mockRejectedValue(new Error("no stat"));

		const profile = await collectTelemetryProfile(NOW);
		expect(profile).toEqual({
			cpuArch: process.arch,
			osVersion: profile.osVersion,
			installType: "unknown",
			terminalBackend: "unknown",
			defaultAgent: "unknown",
			projectCountBucket: "0",
			taskCountBucket: "0",
			installAgeBucket: "day-0",
		});
	});

	// The telemetry contract: names, paths and titles never leave the machine.
	it("leaks no project name, path, task title or typed agent name into the profile", async () => {
		mocks.getAllAgents.mockResolvedValue([{ id: "a1", name: "typed-name", isDefault: true }]);
		const serialized = JSON.stringify(await collectTelemetryProfile(NOW));
		expect(serialized).not.toContain("typed-name");
		expect(serialized).not.toContain("name-of-");
		expect(serialized).not.toContain("/secret/");
		expect(serialized).not.toContain("secret");
	});
});
