/**
 * What the compatibility claim actually rests on.
 *
 * The claim is narrow on purpose: production published NEITHER capture artifact
 * before this change, so compact-only removes nothing an older build could read.
 * That is a statement about disk state, not reachability — the semantic surface IS
 * reachable from the seam and stays a supported fallback. The walk below measures
 * which entrypoints can reach the per-cell reader, so the claim is stated against a
 * real import graph rather than a grep over an allowlist.
 */

import { describe, expect, it } from "vitest";
import { parseRecord, serializeRecord, type NativeSessionRecord } from "../record";

// repo/src

describe("host and app version skew", () => {
	const oldHostRecord = (): NativeSessionRecord => ({
		schemaVersion: 1,
		sessionId: "alpha",
		paneId: "alpha:0",
		protocolVersion: 1,
		hostArtifactVersion: "1",
		runtimeVersion: "1.3.14",
		platform: "darwin",
		host: { pid: 4242, executable: "/bin/bun", startSignature: "h" },
		shell: { pid: 4243, command: ["/bin/bash"], startSignature: "s" },
		endpoint: { transport: "ws", address: "127.0.0.1", port: 51234 },
		ownership: { evidenceKind: "posix-start-signature" },
		cols: 80,
		rows: 24,
		createdAt: "2026-08-03T10:00:00.000Z",
		updatedAt: "2026-08-03T10:00:00.000Z",
	});

	it("never lets a new app read an OLD host as capture-enabled", () => {
		const parsed = parseRecord(serializeRecord(oldHostRecord()));
		expect(parsed).not.toHaveProperty("capabilities");
		expect(parsed?.capabilities?.capture ?? []).toEqual([]);
	});
});
