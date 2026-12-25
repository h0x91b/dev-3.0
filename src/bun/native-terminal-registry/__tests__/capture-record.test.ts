/**
 * The compact plain-text capture record: bounding, atomicity, and
 * fail-closed parsing. These are the properties that let a reader trust one file
 * read without defending itself.
 */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NATIVE_SESSIONS_DIR_ENV, NATIVE_SESSION_LOCKS_DIR_ENV, sessionDir } from "../paths";
import { CAPTURE_RECORD_MAX_BYTES, CAPTURE_RECORD_SCHEMA, CAPTURE_RECORD_VERSION, captureRecordOf, inspectCaptureRecordText, readCaptureRecord, serializeCaptureRecord, captureProducerDigest, CaptureSessionReplacedError, writeCaptureRecordAtomic, type CaptureRecord } from "../capture-record";
import { writeToken } from "../record";

const TOKEN = "capture-owner-token";
const LOCK_OPTIONS = {
	processEvidence: { inspect: async (pid: number) => ({ status: "alive" as const, startSignature: `${pid}@test` }) },
};

/** The parsed record, or null when the text is not believable. */
function recordOrNull(record: CaptureRecord, sessionId: string): CaptureRecord | null {
	const inspection = inspectCaptureRecordText(serializeCaptureRecord(record), sessionId);
	return inspection.kind === "present" ? inspection.record : null;
}

function sample(overrides: Partial<CaptureRecord> = {}): CaptureRecord {
	return {
		schema: CAPTURE_RECORD_SCHEMA,
		version: CAPTURE_RECORD_VERSION,
		sessionId: "alpha",
		producer: {
			hostPid: 4242,
			hostStartSignature: "h-4242",
			shellPid: 4243,
			shellStartSignature: "s-4243",
		},
		updatedAt: "2026-08-03T10:00:00.000Z",
		watermarkSeq: 7,
		activeBuffer: "normal",
		cols: 120,
		rows: 40,
		viewport: ["row-a", "row-b"],
		history: ["old-a", "old-b"],
		historyTotal: 2,
		viewportRowsOmitted: 0,
		health: { status: "live", droppedBytes: 0, droppedChunks: 0, resyncGaps: 0 },
		...overrides,
	};
}

describe("capture record — shape and parsing", () => {
	it("carries no colours, cursor, modes, command, or environment", () => {
		const text = serializeCaptureRecord(sample());
		for (const forbidden of ["foreground", "background", "cursor", "modes", "command", "env"]) {
			expect(text).not.toContain(forbidden);
		}
	});

	it("is fail-closed on schema, version, and session identity", () => {
		expect(recordOrNull(sample(), "beta")).toBeNull();
		const broken: Array<Partial<CaptureRecord>> = [
			{ schema: "something-else" as never },
			{ version: 2 as never },
			{ activeBuffer: "sixel" as never },
			{ viewport: [1, 2] as never },
			{ history: "not-an-array" as never },
			{ health: { status: "wat", droppedBytes: 0, droppedChunks: 0, resyncGaps: 0 } as never },
			{ producer: { hostPid: 1, hostStartSignature: "h" } as never },
		];
		for (const overrides of broken) {
			expect(recordOrNull(sample(overrides), "alpha")).toBeNull();
		}
		expect(inspectCaptureRecordText("not json", "alpha").kind === "present" ? {} : null).toBeNull();
	});
});

describe("capture record — bounding", () => {
	const projection = (viewport: string[], history: string[], historyTotal = history.length) => ({
		watermarkSeq: 1,
		activeBuffer: "normal" as const,
		cols: 120,
		rows: 40,
		viewport,
		history,
		historyTotal,
		status: "live" as const,
		droppedBytes: 0,
		droppedChunks: 0,
		resyncGaps: 0,
	});

	it("stays under the ceiling by dropping the OLDEST history rows", () => {
		const row = "x".repeat(200);
		const history = Array.from({ length: 5000 }, (_, i) => `${i}-${row}`);
		const record = captureRecordOf("alpha", sample().producer, projection(["screen"], history, 5000));
		expect(Buffer.byteLength(serializeCaptureRecord(record), "utf8")).toBeLessThanOrEqual(CAPTURE_RECORD_MAX_BYTES);
		// The newest rows survive; the total depth is still reported honestly.
		expect(record.history[record.history.length - 1]).toBe(history[history.length - 1]);
		expect(record.history.length).toBeLessThan(history.length);
		expect(record.historyTotal).toBe(5000);
		expect(record.viewport).toEqual(["screen"]);
		expect(record.viewportRowsOmitted).toBe(0);
	});
});

describe("capture record — on disk", () => {
	let root = "";
	const digest = () => captureProducerDigest(sample().producer);

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-capture-record-"));
		process.env[NATIVE_SESSIONS_DIR_ENV] = root;
		process.env[NATIVE_SESSION_LOCKS_DIR_ENV] = join(root, "locks");
		writeToken("alpha", TOKEN);
	});

	afterEach(() => {
		delete process.env[NATIVE_SESSIONS_DIR_ENV];
		delete process.env[NATIVE_SESSION_LOCKS_DIR_ENV];
		rmSync(root, { recursive: true, force: true });
	});

	it("cannot overwrite another producer's artifact, however late its write lands", async () => {
		const older = { hostPid: 1001, hostStartSignature: "h-old", shellPid: 1002, shellStartSignature: "s-old" };
		const newer = { hostPid: 2001, hostStartSignature: "h-new", shellPid: 2002, shellStartSignature: "s-new" };
		await writeCaptureRecordAtomic(sample({ producer: newer, viewport: ["successor-rows"] }), TOKEN, LOCK_OPTIONS);
		// The stale producer publishes AFTER its successor. There is no shared name to
		// race for, so there is no ownership check left to get wrong.
		await writeCaptureRecordAtomic(sample({ producer: older, viewport: ["stale-rows"] }), TOKEN, LOCK_OPTIONS);
		expect(readCaptureRecord("alpha", captureProducerDigest(newer))?.viewport).toEqual(["successor-rows"]);
		expect(captureProducerDigest(newer)).not.toBe(captureProducerDigest(older));
	});

	it("does not publish or recreate state after its session token is replaced", async () => {
		const successor = sample({ viewport: ["successor"] });
		await writeCaptureRecordAtomic(successor, TOKEN, LOCK_OPTIONS);
		writeToken("alpha", "successor-token");

		await expect(
			writeCaptureRecordAtomic(sample({ viewport: ["stale"] }), TOKEN, LOCK_OPTIONS),
		).rejects.toBeInstanceOf(CaptureSessionReplacedError);
		expect(readCaptureRecord("alpha", digest())?.viewport).toEqual(["successor"]);

		rmSync(sessionDir("alpha"), { recursive: true });
		await expect(writeCaptureRecordAtomic(sample(), TOKEN, LOCK_OPTIONS)).rejects.toBeInstanceOf(CaptureSessionReplacedError);
		expect(existsSync(sessionDir("alpha"))).toBe(false);
	});
});

