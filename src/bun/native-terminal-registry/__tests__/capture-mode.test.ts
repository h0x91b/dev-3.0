/**
 * The four-mode artifact and capability matrix, the independence of the two
 * persist sinks, and the N-2 compatibility claim the compact-only mode rests on.
 */

import { describe, expect, it } from "vitest";
import { type NativeCaptureMode } from "../capture-mode";
import {
	NATIVE_SESSION_CAPTURE_CAPABILITY,
	NATIVE_SESSION_TEXT_CAPTURE_CAPABILITY,
	parseRecord,
	serializeRecord,
	type NativeSessionCaptureSurface,
	type NativeSessionRecord,
} from "../record";
import { captureRecordOf, serializeCaptureRecord } from "../capture-record";
import { n2CaptureText, n2ParseRecord } from "./n2-fixtures/n2-reader";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What each mode is contractually required to do. */
const MATRIX: Array<{
	mode: NativeCaptureMode;
	parser: boolean;
	semantic: boolean;
	compact: boolean;
	surfaces: NativeSessionCaptureSurface[];
}> = [
	{ mode: "none", parser: false, semantic: false, compact: false, surfaces: [] },
	{
		mode: "semantic",
		parser: true,
		semantic: true,
		compact: false,
		surfaces: [NATIVE_SESSION_CAPTURE_CAPABILITY],
	},
	{
		mode: "compact",
		parser: true,
		semantic: false,
		compact: true,
		surfaces: [NATIVE_SESSION_TEXT_CAPTURE_CAPABILITY],
	},
	{
		mode: "semantic-and-compact",
		parser: true,
		semantic: true,
		compact: true,
		// Compact first: a reader prefers the cheap surface and falls back.
		surfaces: [NATIVE_SESSION_TEXT_CAPTURE_CAPABILITY, NATIVE_SESSION_CAPTURE_CAPABILITY],
	},
];

describe("capture mode — N-2 compatibility of the compact-only mode", () => {
	function newRecord(surfaces: NativeSessionCaptureSurface[]): NativeSessionRecord {
		return {
			schemaVersion: 1,
			sessionId: "alpha",
			paneId: "alpha:0",
			...(surfaces.length ? { capabilities: { capture: surfaces } } : {}),
			protocolVersion: 1,
			hostArtifactVersion: "1",
			runtimeVersion: "1.3.14",
			platform: "darwin",
			host: { pid: 4242, executable: "/bin/bun", startSignature: "h" },
			shell: { pid: 4243, command: ["/bin/bash"], startSignature: "s" },
			endpoint: { transport: "ws", address: "127.0.0.1", port: 51234 },
			ownership: { evidenceKind: "posix-start-signature" },
			cols: 120,
			rows: 40,
			createdAt: "2026-08-03T10:00:00.000Z",
			updatedAt: "2026-08-03T10:00:00.000Z",
		};
	}

	it("the frozen N-2 parser accepts a record from every mode, unchanged", () => {
		// The vendored 3228bbd parser validates all 17 fields the old build did, so a
		// record it accepts is genuinely readable by that build — not by a subset of it.
		for (const row of MATRIX) {
			const parsed = n2ParseRecord(serializeRecord(newRecord(row.surfaces)));
			expect(parsed).not.toBeNull();
			expect(parsed?.sessionId).toBe("alpha");
			expect(parsed?.host).toEqual({ pid: 4242, executable: "/bin/bun", startSignature: "h" });
			expect(parsed?.shell).toEqual({ pid: 4243, command: ["/bin/bash"], startSignature: "s" });
			expect(parsed?.endpoint).toEqual({ transport: "ws", address: "127.0.0.1", port: 51234 });
			expect(parsed?.ownership).toEqual({ evidenceKind: "posix-start-signature" });
			expect(parsed?.cols).toBe(120);
			expect(parsed?.rows).toBe(40);
			// The capability block is simply not in the old shape — ignored, not rejected.
			expect(parsed).not.toHaveProperty("capabilities");
		}
	});

	it("a compact-only session looks EXACTLY like parser-off to the frozen reader", () => {
		const root = mkdtempSync(join(tmpdir(), "dev3-n2-compat-"));
		try {
			// Parser-off: nothing published at all.
			const off = n2CaptureText(root, "alpha", true);

			// Compact-only: capture.json exists, parser-state.json does not.
			const record = captureRecordOf(
				"alpha",
				{ hostPid: 4242, hostStartSignature: "h", shellPid: 4243, shellStartSignature: "s" },
				{
					watermarkSeq: 3,
					activeBuffer: "normal",
					cols: 120,
					rows: 40,
					viewport: ["hello"],
					history: [],
					historyTotal: 0,
					status: "live",
					droppedBytes: 0,
					droppedChunks: 0,
					resyncGaps: 0,
				},
			);
			writeFileSync(join(root, "capture.json"), serializeCaptureRecord(record));
			const compactOnly = n2CaptureText(root, "alpha", true);

			// The whole compatibility claim in one assertion: compact-only removes
			// nothing an N-2 build could read, because there was nothing there.
			expect(compactOnly).toBe(off);
			expect(compactOnly).toBeNull();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("an unrecognised future surface degrades to fewer capabilities, never a lost session", () => {
		const raw = JSON.parse(serializeRecord(newRecord([]))) as Record<string, unknown>;
		raw.capabilities = { capture: ["semantic-snapshot-v1", "screenshot-v9"] };
		const parsed = parseRecord(JSON.stringify(raw));
		expect(parsed?.capabilities).toEqual({ capture: [NATIVE_SESSION_CAPTURE_CAPABILITY] });
		expect(n2ParseRecord(JSON.stringify(raw))?.sessionId).toBe("alpha");
	});
});
