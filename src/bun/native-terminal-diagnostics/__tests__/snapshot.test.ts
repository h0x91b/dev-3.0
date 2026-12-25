import { describe, expect, it } from "vitest";
import { buildDiagnosticsSnapshot, type DiagnosticsLiveInput, type DiagnosticsRecordInput, type NativeTerminalDiagnosticsInput } from "../snapshot";

const NOW = "2026-07-24T12:00:00.000Z";

/**
 * A caller's real record type is richer than the diagnostics input; this mirrors
 * the registry record so the redaction test can prove the extra secret-bearing
 * fields never reach the snapshot.
 */
interface RecordWithSecrets extends DiagnosticsRecordInput {
	host?: { pid?: number; executable?: string; startSignature?: string };
	shell?: { pid?: number; command?: string[]; startSignature?: string };
	endpoint?: { transport: string; address: string; port: number };
	ownership?: { evidenceKind: string };
	cols?: number;
	rows?: number;
}

/** A record laced with everything the snapshot must NEVER surface. */
function record(overrides: RecordWithSecrets = {}): RecordWithSecrets {
	return {
		sessionId: "alpha",
		paneId: "alpha:0",
		protocolVersion: 1,
		hostArtifactVersion: "1",
		runtimeVersion: "1.3.14",
		platform: "darwin",
		host: { pid: 4242, executable: "/secret/home/user/bun", startSignature: "4242@SIGNATURE-SECRET" },
		shell: { pid: 4243, command: ["/bin/bash", "-lc", "export API_KEY=SECRET_COMMAND"], startSignature: "4243@SIGNATURE-SECRET" },
		endpoint: { transport: "ws", address: "127.0.0.1", port: 51234 },
		ownership: { evidenceKind: "posix-start-signature" },
		cols: 80,
		rows: 24,
		createdAt: "2026-07-24T11:00:00.000Z",
		updatedAt: "2026-07-24T11:59:59.000Z",
		...overrides,
	};
}

function live(overrides: DiagnosticsLiveInput = {}): DiagnosticsLiveInput {
	return {
		sessionId: "alpha",
		paneId: "alpha:0",
		hostPid: 4242,
		shellPid: 4243,
		alive: true,
		startedAt: "2026-07-24T11:00:05.000Z",
		clientRole: "writer",
		writerAttached: true,
		...overrides,
	};
}

function healthyInput(overrides: Partial<NativeTerminalDiagnosticsInput> = {}): NativeTerminalDiagnosticsInput {
	return {
		now: NOW,
		record: record(),
		live: live(),
		verdict: "owned",
		lastAttachAt: "2026-07-24T11:59:58.000Z",
		queue: { pendingBytes: 128, pendingEvents: 3, lastSeq: 42, droppedChunks: 0, droppedBytes: 0, droppedResizes: 0 },
		snapshot: {
			updatedAt: "2026-07-24T11:59:59.500Z",
			watermarkSeq: 42,
			health: "live",
			frames: 100,
			bytes: 4096,
			resizes: 2,
			replies: 5,
		},
		...overrides,
	};
}

describe("buildDiagnosticsSnapshot", () => {
	it("redaction: no secret, command, endpoint, executable, signature, or token reaches the snapshot", () => {
		const serialized = JSON.stringify(buildDiagnosticsSnapshot(healthyInput()));
		for (const secret of ["SECRET_COMMAND", "SIGNATURE-SECRET", "/secret/home/user/bun", "/bin/bash", "127.0.0.1", "51234", "API_KEY"]) {
			expect(serialized).not.toContain(secret);
		}
	});
});

