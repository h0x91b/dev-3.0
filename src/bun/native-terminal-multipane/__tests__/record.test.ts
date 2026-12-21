import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSplitTree, serializeSplitTree, splitPane } from "../../../shared/split-tree";
import { isValidCoordinatorId, NATIVE_MULTIPANE_DIR_ENV, coordinatorRecordFile, paneSessionId } from "../paths";
import {
	listCoordinatorIds,
	NATIVE_MULTIPANE_SCHEMA_VERSION,
	parseMultipaneRecord,
	readMultipaneRecord,
	removeMultipaneRecord,
	serializeMultipaneRecord,
	writeMultipaneRecordAtomic,
	type NativeMultipaneRecord,
} from "../record";

function twoPaneRecord(coordinatorId = "mp"): NativeMultipaneRecord {
	const tree = splitPane(createSplitTree(), "pane-1", "horizontal");
	return {
		schemaVersion: NATIVE_MULTIPANE_SCHEMA_VERSION,
		coordinatorId,
		epoch: "2026-07-25T00:00:00.000Z",
		updatedAt: "2026-07-25T00:00:01.000Z",
		layout: serializeSplitTree({ ...tree, activePaneId: "pane-1", zoomedPaneId: null }),
		panes: [
			{ paneId: "pane-1", sessionId: paneSessionId(coordinatorId, "pane-1") },
			{ paneId: "pane-2", sessionId: paneSessionId(coordinatorId, "pane-2") },
		],
	};
}

describe("native multipane coordinator ids", () => {
	it("accepts short safe and real dev3-task ids, rejects traversal or oversized ones, and derives seam-valid pane session ids", () => {
		expect(isValidCoordinatorId("mp-demo_1.a")).toBe(true);
		// 46-char real coordinator id (dev3-task-<uuid>) must be accepted.
		expect(isValidCoordinatorId("dev3-task-00000000-0000-4000-8000-000000000001")).toBe(true);
		expect(isValidCoordinatorId("..")).toBe(false);
		expect(isValidCoordinatorId("a/b")).toBe(false);
		// 57 chars exceeds the new 56-char limit.
		expect(isValidCoordinatorId("x".repeat(57))).toBe(false);
		{
			expect(paneSessionId("mp", "pane-7")).toBe("mp-pane-7");
		}
		{
			// A real coordinator id: nativeTaskSessionId(uuid) = "dev3-task-<uuid>" = 46 chars.
			const coordId = "dev3-task-00000000-0000-4000-8000-000000000001";
			expect(coordId.length).toBe(46);
			expect(isValidCoordinatorId(coordId)).toBe(true);

			// The derived pane session id must fit the terminal-backend seam's rule (max 64 chars).
			const paneId = paneSessionId(coordId, "pane-1");
			expect(paneId).toBe(`${coordId}-pane-1`);
			expect(paneId.length).toBeLessThanOrEqual(64);
			// Verify it matches the seam's session-id pattern: /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
			expect(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(paneId)).toBe(true);
		}
	});

});

describe("native multipane record", () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-multipane-record-"));
		process.env[NATIVE_MULTIPANE_DIR_ENV] = root;
	});

	afterEach(() => {
		delete process.env[NATIVE_MULTIPANE_DIR_ENV];
		rmSync(root, { recursive: true, force: true });
	});

	it("round-trips a valid record", () => {
		const record = twoPaneRecord();
		expect(parseMultipaneRecord(serializeMultipaneRecord(record))).toEqual(record);
	});

	it("rejects mismatched bindings, a foreign schema version, duplicate sessions and malformed json", () => {
		const record = twoPaneRecord();
		const mismatched = { ...record, panes: [record.panes[0]!] };
		expect(parseMultipaneRecord(serializeMultipaneRecord(mismatched))).toBeNull();
		{
			const record = { ...twoPaneRecord(), schemaVersion: 2 };
			expect(parseMultipaneRecord(JSON.stringify(record))).toBeNull();
		}
		{
			const record = twoPaneRecord();
			const duplicated = { ...record, panes: [record.panes[0]!, record.panes[0]!] };
			expect(parseMultipaneRecord(JSON.stringify(duplicated))).toBeNull();
			expect(parseMultipaneRecord("{oops")).toBeNull();
		}
	});

	it("publishes atomically and leaves no temp file behind", () => {
		const record = twoPaneRecord();
		writeMultipaneRecordAtomic(record);
		expect(readMultipaneRecord("mp")).toEqual(record);
		expect(readFileSync(coordinatorRecordFile("mp"), "utf8")).toBe(serializeMultipaneRecord(record));
		expect(existsSync(`${coordinatorRecordFile("mp")}.${process.pid}.tmp`)).toBe(false);
	});

	it("removes state only when the epoch still matches, and treats already-absent state as success", () => {
		const record = twoPaneRecord();
		writeMultipaneRecordAtomic(record);
		expect(removeMultipaneRecord("mp", "stale-epoch")).toBe(false);
		expect(readMultipaneRecord("mp")).toEqual(record);
		expect(removeMultipaneRecord("mp", record.epoch)).toBe(true);
		expect(readMultipaneRecord("mp")).toBeNull();
		{
			expect(removeMultipaneRecord("mp", "any")).toBe(true);
			expect(removeMultipaneRecord("mp", "any")).toBe(true);
		}
	});

	it("lists discoverable coordinator ids", () => {
		writeMultipaneRecordAtomic(twoPaneRecord("beta"));
		writeMultipaneRecordAtomic(twoPaneRecord("alpha"));
		expect(listCoordinatorIds()).toEqual(["alpha", "beta"]);
	});
});

describe("native multipane record mainHalf", () => {
	const applied = (record: NativeMultipaneRecord) => ({
		kind: "applied" as const,
		layout: record.layout,
		grid: { cols: 120, rows: 40 },
		reported: { cols: 60, rows: 40 },
	});
	const parseWith = (mainHalf: unknown) => parseMultipaneRecord(JSON.stringify({ ...twoPaneRecord(), mainHalf }));

	it("round-trips every kind and keeps every other field valid", () => {
		const base = twoPaneRecord();
		for (const mainHalf of [applied(base), { ...applied(base), reported: null }, { kind: "manual" as const }, { kind: "pending" as const }, { kind: "pending" as const, arrangement: "columns" as const }]) {
			const record = parseWith(mainHalf)!;
			expect(JSON.parse(serializeMultipaneRecord(record))).toEqual({ ...base, mainHalf });
		}
	});

	it("persists the arrangement of an applied cut, and an old record without it reads as rows", () => {
		const base = twoPaneRecord();
		for (const arrangement of ["rows", "columns", "grid"] as const) {
			const record = parseWith({ ...applied(base), arrangement })!;
			expect(record.mainHalf).toMatchObject({ arrangement });
			const reread = parseMultipaneRecord(serializeMultipaneRecord(record))!;
			expect(reread.mainHalf).toMatchObject({ arrangement });
			expect(JSON.parse(serializeMultipaneRecord(reread)).mainHalf.arrangement).toBe(arrangement);
		}
		// Written by a build that never knew the field: still loads, arrangement absent (rows).
		const old = parseWith(applied(base))!;
		expect(old.mainHalf).not.toHaveProperty("arrangement");
		expect(JSON.parse(serializeMultipaneRecord(old)).mainHalf).not.toHaveProperty("arrangement");
	});

	it("an unknown arrangement is dropped without rejecting the cut", () => {
		const base = twoPaneRecord();
		for (const arrangement of ["diagonal", 3, null, ["rows"]]) {
			const record = parseWith({ ...applied(base), arrangement })!;
			expect(record.mainHalf).toMatchObject({ grid: { cols: 120, rows: 40 } });
			expect(record.mainHalf).not.toHaveProperty("arrangement");
		}
	});

	it("a record without the field parses with the field absent", () => {
		expect(parseMultipaneRecord(serializeMultipaneRecord(twoPaneRecord()))).not.toHaveProperty("mainHalf");
	});

	it("a malformed or unknown value is absent and never makes the record unreadable", () => {
		const base = twoPaneRecord();
		const bad: unknown[] = [
			"manual",
			42,
			[],
			{},
			{ kind: "future-kind" },
			{ kind: "applied" },
			{ ...applied(base), layout: "not json" },
			{ ...applied(base), layout: JSON.stringify({ root: null }) },
			{ ...applied(base), grid: { cols: 0, rows: 40 } },
			{ ...applied(base), grid: { cols: 1.5, rows: 40 } },
			{ ...applied(base), grid: null },
			{ ...applied(base), reported: { cols: -1, rows: 3 } },
			{ ...applied(base), reported: "x" },
		];
		for (const mainHalf of bad) {
			const record = parseWith(mainHalf);
			expect(record, JSON.stringify(mainHalf)).not.toBeNull();
			expect(record).toEqual(base);
		}
	});

	it("keeps a stored tree whose panes are not the record's current panes", () => {
		const base = twoPaneRecord();
		const stale = serializeSplitTree(splitPane(splitPane(createSplitTree(), "pane-1", "horizontal"), "pane-2", "vertical"));
		expect(parseWith({ ...applied(base), layout: stale })?.mainHalf).toMatchObject({ tree: JSON.parse(stale) });
	});

	it("ignores unknown fields when reading a newer record", () => {
		const base = twoPaneRecord();
		expect(parseMultipaneRecord(JSON.stringify({ ...base, futureField: { a: 1 } }))).toEqual(base);
	});
});
