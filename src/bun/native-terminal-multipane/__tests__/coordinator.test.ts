import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSplitTree, listPaneIds, setSplitRatio, swapPanes } from "../../../shared/split-tree";
import { defineShellLaunchSpec } from "../../native-terminal-registry/shell-launch";
import { NativeMultipaneCoordinator, type PaneLaunchSpec } from "../coordinator";
import {
	CoordinatorExistsError,
	CoordinatorGoneError,
	ObserverMutationError,
	PaneNotFoundError,
	PaneResizeNotAppliedError,
} from "../errors";
import { NATIVE_MULTIPANE_DIR_ENV, coordinatorRecordFile } from "../paths";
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

	it("creates one logical session bound to one registry-owned host", async () => {
		const coordinator = await NativeMultipaneCoordinator.create(ID, launchFor("pane-1"), deps);
		expect(coordinator.paneIds()).toEqual(["pane-1"]);
		expect(deps.startCalls).toEqual(["mp-pane-1"]);
		expect(readMultipaneRecord(ID)?.panes).toEqual([{ paneId: "pane-1", sessionId: "mp-pane-1" }]);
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

	it("recoverPaneSet classifies each pane once and answers what listPanes would", async () => {
		const first = await createWithPanes(deps, 6);
		const expected = await first.listPanes();
		first.detach();

		let classifications = 0;
		const counted: FakeRegistry = {
			...deps,
			classifyPane: (record, token) => {
				classifications++;
				return deps.classifyPane(record, token);
			},
		};
		const recovered = await NativeMultipaneCoordinator.recoverPaneSet(ID, counted);

		// One sweep for six panes — recover-then-listPanes classified each twice.
		expect(classifications).toBe(6);
		expect(recovered!.panes).toEqual(expected);
		expect(recovered!.panes.map((pane) => pane.paneId)).toEqual(recovered!.coordinator.paneIds());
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

	it("recoverPaneSet reports the same gone verdict as recover when every host died", async () => {
		const coordinator = await createWithPanes(deps, 2);
		for (const paneId of coordinator.paneIds()) deps.kill(`mp-${paneId}`);
		expect(await NativeMultipaneCoordinator.recoverPaneSet(ID, deps)).toBeNull();
		expect(existsSync(coordinatorRecordFile(ID))).toBe(false);
	});

	it("reconciles a host that died while the controller was gone", async () => {
		const coordinator = await createWithPanes(deps, 3);
		const [, second] = coordinator.paneIds();
		deps.kill(`mp-${second}`);

		const recovered = await NativeMultipaneCoordinator.recover(ID, deps);
		expect(recovered!.paneIds()).not.toContain(second);
		expect(recovered!.paneIds()).toHaveLength(2);
		expect(listPaneIds(recovered!.layout)).toEqual(readMultipaneRecord(ID)?.panes.map((pane) => pane.paneId));
	});

	it("reports no coordinator and drops the record when every host is gone", async () => {
		const coordinator = await createWithPanes(deps, 2);
		for (const paneId of coordinator.paneIds()) deps.kill(`mp-${paneId}`);
		expect(await NativeMultipaneCoordinator.recover(ID, deps)).toBeNull();
		expect(existsSync(coordinatorRecordFile(ID))).toBe(false);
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

	it("is safe to clean up repeatedly", async () => {
		const coordinator = await createWithPanes(deps, 2);
		await coordinator.cleanup();
		const stopsAfterFirst = deps.stopCalls.length;
		await coordinator.cleanup();
		await coordinator.cleanup();
		expect(deps.stopCalls).toHaveLength(stopsAfterFirst);
		expect(readMultipaneRecord(ID)).toBeNull();
	});

	it("rejects an unknown logical pane", async () => {
		const coordinator = await NativeMultipaneCoordinator.create(ID, launchFor("pane-1"), deps);
		await expect(coordinator.closePane("pane-99")).rejects.toBeInstanceOf(PaneNotFoundError);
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

	it("waits for the host to republish the new size before resolving", async () => {
		const coordinator = await createWithPanes(deps, 2);
		const pane = deps.panes.get("mp-pane-1")!;
		const applyLater = { ...deps, async connectPane(record: Parameters<typeof deps.connectPane>[0], token: string) {
			const connection = await deps.connectPane(record, token);
			return { ...connection, resize: (cols: number, rows: number) => {
				setTimeout(() => { pane.record.cols = cols; pane.record.rows = rows; }, 60);
			} };
		} };
		const delayed = (await NativeMultipaneCoordinator.recover(ID, applyLater))!;
		await delayed.resizePane("pane-1", 200, 60);
		expect(deps.readPaneRecord("mp-pane-1")).toMatchObject({ cols: 200, rows: 60 });
		coordinator.detach();
	});

	it("reports a resize the host never applied instead of claiming success", async () => {
		const coordinator = await createWithPanes(deps, 2);
		const neverApplies = { ...deps, async connectPane(record: Parameters<typeof deps.connectPane>[0], token: string) {
			const connection = await deps.connectPane(record, token);
			return { ...connection, resize: () => undefined };
		} };
		const stuck = (await NativeMultipaneCoordinator.recover(ID, neverApplies))!;
		await expect(stuck.resizePane("pane-1", 200, 60, { timeoutMs: 100 })).rejects.toBeInstanceOf(
			PaneResizeNotAppliedError,
		);
		coordinator.detach();
	});

	it("keeps two clients' focus and zoom independent over one pane set", async () => {
		const coordinator = await createWithPanes(deps, 4);
		const [first, , third] = coordinator.paneIds();
		const panes = coordinator.paneIds();
		const lastPane = panes[panes.length - 1]!;
		const viewA = coordinator.attachClient("a");
		const viewB = coordinator.attachClient("b");

		viewA.focus(third!);
		viewA.zoom(third!);
		expect(viewB.focusedPaneId).toBe(first);
		expect(viewB.zoomedPaneId).toBeNull();
		expect(coordinator.layout.zoomedPaneId).toBeNull();
		// The shared activePaneId is set by the last split, not by client-local focus.
		expect(coordinator.layout.activePaneId).toBe(lastPane);
	});

	it("moves client focus through the shared geometry without writing to it", async () => {
		const coordinator = await createWithPanes(deps, 2);
		const before = coordinator.layout;
		const view = coordinator.attachClient("a");
		view.focus("pane-1");
		view.focusDirection(coordinator.layout, "right");
		expect(view.focusedPaneId).toBe("pane-2");
		expect(coordinator.layout).toEqual(before);
	});
});

describe("native multipane coordinator background split", () => {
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

	/** Every layout the coordinator publishes, in order. */
	function recordPublishes(coordinator: NativeMultipaneCoordinator): Array<{ panes: string[]; active: string }> {
		const seen: Array<{ panes: string[]; active: string }> = [];
		type Publish = (current: unknown, tree: ReturnType<typeof createSplitTree>, ...rest: unknown[]) => void;
		const original = (coordinator as unknown as { publish: Publish }).publish.bind(coordinator);
		(coordinator as unknown as { publish: Publish }).publish = (current, tree, ...rest) => {
			seen.push({ panes: listPaneIds(tree), active: tree.activePaneId });
			original(current, tree, ...rest);
		};
		return seen;
	}

	it("adds the pane in one publish that never makes it the active pane", async () => {
		const coordinator = await createWithPanes(deps, 1);
		const seen = recordPublishes(coordinator);

		const created = await coordinator.split("pane-1", "horizontal", { ...launchFor("pane-2"), background: true });

		expect(seen).toEqual([{ panes: ["pane-1", created], active: "pane-1" }]);
		expect(coordinator.layout.activePaneId).toBe("pane-1");
	});

	it("keeps the active pane for a different anchor, and clears zoom like a tmux split does", async () => {
		const coordinator = await createWithPanes(deps, 2);
		await coordinator.publishGeometry({ ...coordinator.layout, activePaneId: "pane-2" });

		const created = await coordinator.split("pane-1", "vertical", { ...launchFor("pane-3"), background: true });

		expect(coordinator.paneIds()).toContain(created);
		expect(coordinator.layout.activePaneId).toBe("pane-2");

		await coordinator.publishGeometry({ ...coordinator.layout, activePaneId: "pane-1", zoomedPaneId: "pane-1" });
		await coordinator.split("pane-1", "vertical", { ...launchFor("pane-4"), background: true });

		expect(coordinator.layout.activePaneId).toBe("pane-1");
		expect(coordinator.layout.zoomedPaneId).toBeNull();
	});

	it("a foreground split still focuses the new pane", async () => {
		const coordinator = await createWithPanes(deps, 1);
		const seen = recordPublishes(coordinator);

		const created = await coordinator.split("pane-1", "horizontal", launchFor("pane-2"));

		expect(seen).toEqual([{ panes: ["pane-1", created], active: created }]);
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

	// The zoomed pane must persist too, or the toolbar's Zoom is a no-op.
	it("persists the new geometry and zoomed pane, and the recovery sees the same layout", async () => {
		const coordinator = await createWithPanes(deps, 2);
		await coordinator.publishGeometry({ ...coordinator.layout, activePaneId: "pane-2", zoomedPaneId: "pane-2" });
		expect(coordinator.layout.activePaneId).toBe("pane-2");
		expect(coordinator.layout.zoomedPaneId).toBe("pane-2");

		// A fresh coordinator via recover must see the published layout.
		coordinator.detach();
		const recovered = await NativeMultipaneCoordinator.recover(ID, deps);
		expect(recovered!.layout.activePaneId).toBe("pane-2");
		expect(recovered!.layout.zoomedPaneId).toBe("pane-2");
	});

	it("accepts the same panes in a new order and persists it, record panes included", async () => {
		const coordinator = await createWithPanes(deps, 3);
		const tree = coordinator.layout;
		const reordered = swapPanes(tree, "pane-1", "pane-3");
		expect(listPaneIds(reordered)).toEqual(["pane-3", "pane-2", "pane-1"]);

		await coordinator.publishGeometry(reordered);
		expect(coordinator.paneIds()).toEqual(["pane-3", "pane-2", "pane-1"]);
		expect(readMultipaneRecord(ID)!.panes.map((pane) => pane.paneId)).toEqual(["pane-3", "pane-2", "pane-1"]);
		const recovered = await NativeMultipaneCoordinator.recover(ID, deps);
		expect(recovered!.paneIds()).toEqual(["pane-3", "pane-2", "pane-1"]);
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

describe("native multipane coordinator main-half baseline", () => {
	let root: string;
	let deps: FakeRegistry;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-multipane-mainhalf-"));
		process.env[NATIVE_MULTIPANE_DIR_ENV] = root;
		deps = createFakeRegistry();
	});

	afterEach(() => {
		delete process.env[NATIVE_MULTIPANE_DIR_ENV];
		rmSync(root, { recursive: true, force: true });
	});

	const stored = () => readMultipaneRecord(ID)?.mainHalf;

	it("a new coordinator starts with no baseline, even over a dead one that had it", async () => {
		const first = await createWithPanes(deps, 2);
		await first.setMainHalf("manual");
		for (const paneId of first.paneIds()) deps.kill(`mp-${paneId}`);
		await NativeMultipaneCoordinator.create(ID, launchFor("pane-1"), deps);
		expect(stored()).toBeUndefined();
	});

	it("split, close, focus and a geometry publish without a baseline all carry it forward", async () => {
		const coordinator = await createWithPanes(deps, 2);
		await coordinator.setMainHalf({ pending: true });

		const created = await coordinator.split("pane-1", "vertical", launchFor("pane-3"));
		expect(stored()).toEqual({ pending: true });
		await coordinator.closePane(created);
		expect(stored()).toEqual({ pending: true });
		await coordinator.publishGeometry({ ...coordinator.layout, activePaneId: "pane-2" });
		expect(stored()).toEqual({ pending: true });
		expect((await NativeMultipaneCoordinator.recoverPaneSet(ID, deps))?.mainHalf).toEqual({ pending: true });
	});

	it("carries the baseline another process wrote, not the one this controller last saw", async () => {
		const coordinator = await createWithPanes(deps, 2);
		const other = (await NativeMultipaneCoordinator.recover(ID, deps))!;
		await other.setMainHalf("manual");
		await coordinator.publishGeometry({ ...coordinator.layout, activePaneId: "pane-2" });
		expect(stored()).toBe("manual");
	});

	it.each(["geometry", "applied", "pending"])("preserves another controller's manual layout during automatic %s", async (mode) => {
		const coordinator = await createWithPanes(deps, 2);
		const other = (await NativeMultipaneCoordinator.recover(ID, deps))!;
		const tree = coordinator.layout;
		const baseline = { tree, grid: { cols: 100, rows: 30 }, reported: null };
		await other.publishGeometry(setSplitRatio(tree, "split-1", 0.7), { mainHalf: "manual" });
		const manual = readMultipaneRecord(ID);
		expect(manual?.mainHalf).toBe("manual");
		expect(other.layout).not.toEqual(tree);

		if (mode === "geometry") await coordinator.publishGeometry(tree, { mainHalf: baseline });
		else await coordinator.setMainHalf(mode === "pending" ? { pending: true } : baseline);
		expect(readMultipaneRecord(ID)).toEqual(manual);
	});

	it("a cut the user asked for replaces a manual marker, an automatic one still does not", async () => {
		const coordinator = await createWithPanes(deps, 2);
		await coordinator.publishGeometry(setSplitRatio(coordinator.layout, "split-1", 0.7), { mainHalf: "manual" });
		const manual = readMultipaneRecord(ID);
		const cut = setSplitRatio(coordinator.layout, "split-1", 0.5);
		const baseline = { tree: cut, grid: { cols: 100, rows: 30 }, reported: null, arrangement: "columns" as const };

		await coordinator.publishGeometry(cut, { mainHalf: baseline });
		expect(readMultipaneRecord(ID)).toEqual(manual);

		await coordinator.publishGeometry(cut, { mainHalf: baseline, replaceManual: true });
		expect(stored()).toMatchObject({ arrangement: "columns", grid: { cols: 100, rows: 30 } });
		expect(coordinator.layout.root).toEqual(cut.root);
		const reread = await NativeMultipaneCoordinator.recoverPaneSet(ID, deps);
		expect(reread?.mainHalf).toMatchObject({ arrangement: "columns" });
	});

	it("a stale lone-pane reset cannot clear another controller's manual split", async () => {
		const coordinator = await createWithPanes(deps, 1);
		await coordinator.setMainHalf({ pending: true });
		const other = (await NativeMultipaneCoordinator.recover(ID, deps))!;
		await other.split("pane-1", "vertical", launchFor("pane-2"), "manual");
		await coordinator.setMainHalf(undefined);
		expect(stored()).toBe("manual");
	});

	it("a reset leaves the marker alone when only a side pane remains", async () => {
		const coordinator = await createWithPanes(deps, 2);
		await coordinator.setMainHalf("manual");
		await coordinator.closePane("pane-1");
		await coordinator.setMainHalf(undefined);
		expect(stored()).toBe("manual");
	});

	it("a stale marker reset preserves a lone pane's applied baseline", async () => {
		const coordinator = await createWithPanes(deps, 1);
		const baseline = { tree: coordinator.layout, grid: { cols: 100, rows: 30 }, reported: null };
		await coordinator.setMainHalf(baseline);
		await coordinator.setMainHalf(undefined);
		expect(stored()).toEqual(baseline);
	});

	it("publishGeometry writes tree and baseline in one record", async () => {
		const coordinator = await createWithPanes(deps, 2);
		const tree = { ...coordinator.layout, activePaneId: "pane-2" };
		const baseline = { tree, grid: { cols: 100, rows: 30 }, reported: null };
		await coordinator.publishGeometry(tree, { mainHalf: baseline });
		const record = readMultipaneRecord(ID)!;
		expect(JSON.parse(record.layout).activePaneId).toBe("pane-2");
		expect(record.mainHalf).toEqual(baseline);
	});

	it("setMainHalf changes only the field and is refused once the coordinator was replaced", async () => {
		const coordinator = await createWithPanes(deps, 2);
		const before = readMultipaneRecord(ID)!;
		await coordinator.setMainHalf("manual");
		const after = readMultipaneRecord(ID)!;
		expect({ ...after, updatedAt: "", mainHalf: undefined }).toEqual({ ...before, updatedAt: "", mainHalf: undefined });

		for (const paneId of coordinator.paneIds()) deps.kill(`mp-${paneId}`);
		await NativeMultipaneCoordinator.create(ID, launchFor("pane-1"), deps);
		await expect(coordinator.setMainHalf({ pending: true })).rejects.toBeInstanceOf(CoordinatorGoneError);
		expect(stored()).toBeUndefined();
	});

	it("a reconcile that drops a dead pane rewrites the record and keeps the baseline", async () => {
		const coordinator = await createWithPanes(deps, 3);
		await coordinator.setMainHalf("manual");
		deps.kill("mp-pane-3");
		const recovered = await NativeMultipaneCoordinator.recover(ID, deps);
		expect(recovered!.paneIds()).toHaveLength(2);
		expect(stored()).toBe("manual");
	});
});

describe("native multipane coordinator capture source", () => {
	let root: string;
	let deps: FakeRegistry;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-multipane-capture-"));
		process.env[NATIVE_MULTIPANE_DIR_ENV] = root;
		deps = createFakeRegistry();
	});

	afterEach(() => {
		delete process.env[NATIVE_MULTIPANE_DIR_ENV];
		rmSync(root, { recursive: true, force: true });
	});

	it("sources a capture from the pane's parser snapshot without connecting, and rejects an unknown pane", async () => {
		const coordinator = await createWithPanes(deps, 2);
		await coordinator.writePane("pane-1", "hello\r");
		const source = coordinator.readPaneCaptureSource("pane-1");
		expect(source.kind).toBe("snapshot");
		if (source.kind !== "snapshot") throw new Error("expected a snapshot source");
		expect(source.state.screen.map((line) => line.text).join("\n")).toContain("hello");
		expect(() => coordinator.readPaneCaptureSource("ghost")).toThrow(PaneNotFoundError);
	});

	it("reports a host that advertises capture but has not published yet as empty", async () => {
		const coordinator = await createWithPanes(deps, 2);
		const pane = deps.panes.get(`${coordinator.coordinatorId}-pane-1`);
		if (!pane) throw new Error("fake pane missing");
		pane.parserState = "absent"; // capability still advertised — genuinely "not yet"
		const source = coordinator.readPaneCaptureSource("pane-1");
		expect(source.kind).toBe("empty");
		if (source.kind !== "empty") throw new Error("expected empty");
		expect(source.reason).toContain("not published its first screen");
	});

	it("reports a host that advertises no capture surface as disabled, without reading a snapshot", async () => {
		const coordinator = await createWithPanes(deps, 2);
		const pane = deps.panes.get(`${coordinator.coordinatorId}-pane-1`);
		if (!pane) throw new Error("fake pane missing");
		// What an OLD record looks like: no capabilities block at all. The verdict
		// comes from the host's own statement, never from a timer.
		delete pane.record.capabilities;
		pane.parserState = "absent";
		let inspected = 0;
		const inner = deps.inspectPaneParserState!.bind(deps);
		deps.inspectPaneParserState = (sessionId) => {
			inspected++;
			return inner(sessionId);
		};
		expect(coordinator.readPaneCaptureSource("pane-1").kind).toBe("disabled");
		expect(inspected).toBe(0);
	});

	it("reports an unbelievable snapshot as unreadable", async () => {
		const coordinator = await createWithPanes(deps, 2);
		const pane = deps.panes.get(`${coordinator.coordinatorId}-pane-1`);
		if (!pane) throw new Error("fake pane missing");
		pane.parserState = "rejected";
		expect(coordinator.readPaneCaptureSource("pane-1").kind).toBe("unreadable");
	});
});

// ── Ownership fan-out on the click path (seq 1382) ────────────────────────────

describe("native multipane coordinator ownership fan-out", () => {
	let root: string;
	let deps: FakeRegistry;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-multipane-fanout-"));
		process.env[NATIVE_MULTIPANE_DIR_ENV] = root;
		deps = createFakeRegistry();
	});

	afterEach(() => {
		delete process.env[NATIVE_MULTIPANE_DIR_ENV];
		rmSync(root, { recursive: true, force: true });
	});

	/** Count how many classifications are in flight at the same moment. */
	function gateClassify(deps: FakeRegistry): { peak: () => number; release: () => void } {
		const original = deps.classifyPane;
		let inFlight = 0;
		let peak = 0;
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		deps.classifyPane = async (record, token) => {
			inFlight++;
			peak = Math.max(peak, inFlight);
			await gate;
			inFlight--;
			return original(record, token);
		};
		return { peak: () => peak, release };
	}

	it("classifies every pane at once when listing a 6-pane set", async () => {
		const coordinator = await createWithPanes(deps, 6);
		const gate = gateClassify(deps);
		const listing = coordinator.listPanes();
		await Promise.resolve();
		expect(gate.peak()).toBe(6);
		gate.release();
		expect(await listing).toHaveLength(6);
	});

	it("classifies every pane at once while recovering a 6-pane set", async () => {
		await createWithPanes(deps, 6);
		const gate = gateClassify(deps);
		const recovering = NativeMultipaneCoordinator.recover(ID, deps);
		await Promise.resolve();
		expect(gate.peak()).toBe(6);
		gate.release();
		expect((await recovering)?.paneIds()).toHaveLength(6);
	});
});
