import { describe, it, expect, beforeEach } from "vitest";
import { classifyAgainstStartSnapshot, classifyAssignedPortOwners, clearCarriedPublished, clearDevServerStart, getDevServerStartSnapshot, recordDevServerStart } from "../dev-server-ports";

const DOCKER = { port: 10569, pid: 1380, processName: "com.docker.backend" };
const SQUATTER = { port: 10570, pid: 999, processName: "node" };

describe("classifyAssignedPortOwners", () => {
	it("publishes a holder that appeared after start and calls a pre-start holder a conflict", () => {
		const { published, conflicts } = classifyAssignedPortOwners([DOCKER, SQUATTER], [SQUATTER], true);
		expect(published).toEqual([DOCKER]);
		expect(conflicts).toEqual([SQUATTER]);
	});
});

describe("classifyAgainstStartSnapshot", () => {
	beforeEach(() => {
		clearDevServerStart("task-2", "dev");
		clearCarriedPublished("task-2");
	});

	it("keeps a squatter that was never published a conflict across a restart", () => {
		recordDevServerStart("task-2", "dev", [10570], [SQUATTER]);
		expect(classifyAgainstStartSnapshot("task-2", "dev", [SQUATTER], true).conflicts).toEqual([SQUATTER]);
		clearDevServerStart("task-2", "dev");

		recordDevServerStart("task-2", "dev", [10570], [SQUATTER]);
		expect(getDevServerStartSnapshot("task-2", "dev")?.preStartHolders).toEqual([SQUATTER]);
		expect(classifyAgainstStartSnapshot("task-2", "dev", [SQUATTER], true).conflicts).toEqual([SQUATTER]);
	});

	it("forgives only the exact port and pid that was published", () => {
		recordDevServerStart("task-2", "dev", [10569], []);
		classifyAgainstStartSnapshot("task-2", "dev", [DOCKER], true);
		clearDevServerStart("task-2", "dev");

		const otherPid = { ...DOCKER, pid: 4242, processName: "node" };
		recordDevServerStart("task-2", "dev", [10569], [otherPid]);
		expect(getDevServerStartSnapshot("task-2", "dev")?.preStartHolders).toEqual([otherPid]);
		expect(classifyAgainstStartSnapshot("task-2", "dev", [otherPid], true).conflicts).toEqual([otherPid]);
	});
});

