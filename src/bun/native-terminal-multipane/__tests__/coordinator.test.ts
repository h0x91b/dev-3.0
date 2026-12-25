import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSplitTree } from "../../../shared/split-tree";
import { defineShellLaunchSpec } from "../../native-terminal-registry/shell-launch";
import { NativeMultipaneCoordinator, type PaneLaunchSpec } from "../coordinator";
import { CoordinatorExistsError, CoordinatorGoneError, ObserverMutationError } from "../errors";
import { NATIVE_MULTIPANE_DIR_ENV } from "../paths";
import { readMultipaneRecord, writeMultipaneRecordAtomic } from "../record";
import { createFakeRegistry, type FakeRegistry } from "./fake-panes";

const ID = "mp";

function launchFor(paneId: string): PaneLaunchSpec {
	return {
		launch: defineShellLaunchSpec({
			executable: "/bin/bash",
			argv: ["--norc", "--noprofile"],
			cwd: `/tmp/${paneId}`,
			env: { DEV3_NATIVE_PANE_ID: paneId },
		}),
		cols: 100,
		rows: 30,
	};
}

async function createWithPanes(deps: FakeRegistry, count: number): Promise<NativeMultipaneCoordinator> {
	const coordinator = await NativeMultipaneCoordinator.create(ID, launchFor("pane-1"), deps);
	let last = coordinator.paneIds()[0]!;
	for (let index = 1; index < count; index++) {
		last = await coordinator.split(last, index % 2 === 1 ? "horizontal" : "vertical", launchFor(`pane-${index + 1}`));
	}
	return coordinator;
}

describe("native multipane coordinator", () => {
	let root: string;
	let deps: FakeRegistry;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-multipane-"));
		process.env[NATIVE_MULTIPANE_DIR_ENV] = root;
		deps = createFakeRegistry();
	});

	afterEach(() => {
		delete process.env[NATIVE_MULTIPANE_DIR_ENV];
		rmSync(root, { recursive: true, force: true });
	});

	it("grows to six panes with a stable id and an independent shell each", async () => {
		const coordinator = await createWithPanes(deps, 6);
		expect(coordinator.paneIds()).toHaveLength(6);
		expect(new Set(deps.startCalls).size).toBe(6);
		const cwds = [...deps.panes.values()].map((pane) => pane.launch.cwd);
		expect(new Set(cwds).size).toBe(6);
		const shellPids = (await coordinator.listPanes()).map((pane) => pane.shellPid);
		expect(new Set(shellPids).size).toBe(6);
	});

	it("refuses to create a second coordinator over a live pane set", async () => {
		await createWithPanes(deps, 2);
		const before = deps.startCalls.length;
		await expect(NativeMultipaneCoordinator.create(ID, launchFor("pane-1"), deps)).rejects.toBeInstanceOf(
			CoordinatorExistsError,
		);
		expect(deps.startCalls).toHaveLength(before);
	});

	it("recovers the same panes, layout, and pids without respawning", async () => {
		const first = await createWithPanes(deps, 6);
		const expected = await first.listPanes();
		first.detach();

		const startsBefore = deps.startCalls.length;
		const recovered = await NativeMultipaneCoordinator.recover(ID, deps);
		expect(recovered).not.toBeNull();
		expect(recovered!.paneIds()).toEqual(first.paneIds());
		expect(await recovered!.listPanes()).toEqual(expected);
		expect(recovered!.layout).toEqual(first.layout);
		expect(deps.startCalls).toHaveLength(startsBefore);
	});

	it("recoverPaneSet drops a dead pane from both the layout and the snapshots", async () => {
		const coordinator = await createWithPanes(deps, 3);
		const [, second] = coordinator.paneIds();
		deps.kill(`mp-${second}`);

		const recovered = await NativeMultipaneCoordinator.recoverPaneSet(ID, deps);

		expect(recovered!.coordinator.paneIds()).not.toContain(second);
		expect(recovered!.panes.map((pane) => pane.paneId)).toEqual(recovered!.coordinator.paneIds());
		expect(recovered!.panes.every((pane) => pane.state === "running")).toBe(true);
	});

	it("closes only the requested pane's process tree", async () => {
		const coordinator = await createWithPanes(deps, 3);
		const target = coordinator.paneIds()[1]!;
		const result = await coordinator.closePane(target);
		expect(result.sessionTornDown).toBe(false);
		expect(deps.stopCalls).toEqual([`mp-${target}`]);
		expect(coordinator.paneIds()).toEqual(result.remainingPaneIds);
		expect(deps.panes.size).toBe(2);
	});

	it("tears the logical session down when the final pane closes", async () => {
		const coordinator = await NativeMultipaneCoordinator.create(ID, launchFor("pane-1"), deps);
		const result = await coordinator.closePane("pane-1");
		expect(result.sessionTornDown).toBe(true);
		expect(deps.panes.size).toBe(0);
		expect(readMultipaneRecord(ID)).toBeNull();
	});

	it("refuses layout mutations once another epoch owns the record", async () => {
		const coordinator = await createWithPanes(deps, 2);
		const record = readMultipaneRecord(ID)!;
		writeMultipaneRecordAtomic({ ...record, epoch: "someone-else" });
		await expect(coordinator.split("pane-1", "horizontal", launchFor("pane-3"))).rejects.toBeInstanceOf(
			CoordinatorGoneError,
		);
	});
});

describe("native multipane writer ownership", () => {
	let root: string;
	let deps: FakeRegistry;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-multipane-writer-"));
		process.env[NATIVE_MULTIPANE_DIR_ENV] = root;
		deps = createFakeRegistry();
	});

	afterEach(() => {
		delete process.env[NATIVE_MULTIPANE_DIR_ENV];
		rmSync(root, { recursive: true, force: true });
	});

	it("lets the writer resize and refuses the observer", async () => {
		const writer = await createWithPanes(deps, 2);
		await writer.resizePane("pane-1", 120, 40);
		expect(deps.panes.get("mp-pane-1")?.resizes).toEqual([{ cols: 120, rows: 40 }]);

		const observer = (await NativeMultipaneCoordinator.recover(ID, deps))!;
		await expect(observer.resizePane("pane-1", 10, 10)).rejects.toBeInstanceOf(ObserverMutationError);
		await expect(observer.writePane("pane-1", "echo hi")).rejects.toBeInstanceOf(ObserverMutationError);
		expect(deps.panes.get("mp-pane-1")?.resizes).toEqual([{ cols: 120, rows: 40 }]);
		expect(deps.panes.get("mp-pane-1")?.inputs).toEqual([]);
	});
});

describe("native multipane coordinator publishGeometry", () => {
	let root: string;
	let deps: FakeRegistry;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-multipane-geom-"));
		process.env[NATIVE_MULTIPANE_DIR_ENV] = root;
		deps = createFakeRegistry();
	});

	afterEach(() => {
		delete process.env[NATIVE_MULTIPANE_DIR_ENV];
		rmSync(root, { recursive: true, force: true });
	});

	it("rejects a tree whose pane set differs and leaves the record untouched", async () => {
		const { LayoutPaneSetMismatchError } = await import("../errors");
		const coordinator = await createWithPanes(deps, 2);
		const before = readMultipaneRecord(ID)!.epoch;
		// A 1-pane tree mismatches the 2-pane coordinator.
		await expect(coordinator.publishGeometry(createSplitTree())).rejects.toBeInstanceOf(
			LayoutPaneSetMismatchError,
		);
		expect(readMultipaneRecord(ID)!.epoch).toBe(before);
	});
});

// ── Ownership fan-out on the click path (seq 1382) ────────────────────────────

