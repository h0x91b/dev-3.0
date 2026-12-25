import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NATIVE_SESSIONS_DIR_ENV, NATIVE_SESSION_LOCKS_DIR_ENV, recordFile, sessionDir, tokenFile } from "../paths";
import { NATIVE_SESSION_CAPTURE_CAPABILITY, NATIVE_SESSION_SCHEMA_VERSION, parseRecord, readRecord, readToken, removeSessionState, serializeRecord, writeRecordAtomic, writeToken, type NativeSessionRecord } from "../record";

const LOCK_OPTIONS = {
	processEvidence: { inspect: async (pid: number) => ({ status: "alive" as const, startSignature: `${pid}@test` }) },
};

function sample(overrides: Partial<NativeSessionRecord> = {}): NativeSessionRecord {
	return {
		schemaVersion: NATIVE_SESSION_SCHEMA_VERSION,
		sessionId: "alpha",
		paneId: "alpha:0",
		protocolVersion: 1,
		hostArtifactVersion: "1",
		runtimeVersion: "1.3.14",
		platform: "darwin",
		host: { pid: 4242, executable: "/bin/bun", startSignature: "4242@t0" },
		shell: { pid: 4243, command: ["/bin/bash"], startSignature: "4243@t0" },
		endpoint: { transport: "ws", address: "127.0.0.1", port: 51234 },
		ownership: { evidenceKind: "posix-start-signature" },
		cols: 80,
		rows: 24,
		createdAt: "2026-07-20T00:00:00.000Z",
		updatedAt: "2026-07-20T00:00:00.000Z",
		...overrides,
	};
}

describe("native-session record — optional capture capability", () => {
	it("is readable by a build that predates the field — no schema bump, no migration", () => {
		const raw = JSON.parse(serializeRecord(sample())) as Record<string, unknown>;
		raw.capabilities = { capture: [NATIVE_SESSION_CAPTURE_CAPABILITY] };
		const parsed = parseRecord(JSON.stringify(raw));
		expect(parsed?.schemaVersion).toBe(NATIVE_SESSION_SCHEMA_VERSION);
		expect(parsed?.sessionId).toBe("alpha");
		expect(parsed?.host.startSignature).toBe("4242@t0");
	});
});

describe("native-session record (pure)", () => {
	it("refuses to surface a smuggled token field and never serialises one", () => {
		const withToken = { ...sample(), token: "leaked-secret" };
		expect(parseRecord(JSON.stringify(withToken))).toBeNull();
		{
			expect(serializeRecord(sample())).not.toContain("token");
		}
	});
});

describe("native-session record (on disk)", () => {
	let root: string;
	let prev: string | undefined;

	beforeEach(() => {
		prev = process.env[NATIVE_SESSIONS_DIR_ENV];
		root = mkdtempSync(join(tmpdir(), "dev3-native-record-"));
		process.env[NATIVE_SESSIONS_DIR_ENV] = root;
		process.env[NATIVE_SESSION_LOCKS_DIR_ENV] = join(root, "locks");
	});
	afterEach(() => {
		if (prev === undefined) delete process.env[NATIVE_SESSIONS_DIR_ENV];
		else process.env[NATIVE_SESSIONS_DIR_ENV] = prev;
		delete process.env[NATIVE_SESSION_LOCKS_DIR_ENV];
		rmSync(root, { recursive: true, force: true });
	});

	it("keeps the token in a private sibling file, never in the record", () => {
		writeRecordAtomic(sample());
		writeToken("alpha", "top-secret-token");
		expect(readToken("alpha")).toBe("top-secret-token");
		expect(readFileSync(recordFile("alpha"), "utf8")).not.toContain("top-secret-token");
	});

	it("removeSessionState only deletes token-matched state", async () => {
		writeRecordAtomic(sample());
		writeToken("alpha", "tok-A");

		// A stale caller with the wrong token cannot erase a newer session.
		expect(await removeSessionState("alpha", "tok-WRONG", LOCK_OPTIONS)).toBe(false);
		expect(readRecord("alpha")).not.toBeNull();
		expect(existsSync(tokenFile("alpha"))).toBe(true);

		// The rightful owner clears everything, record removed last.
		expect(await removeSessionState("alpha", "tok-A", LOCK_OPTIONS)).toBe(true);
		expect(readRecord("alpha")).toBeNull();
		expect(existsSync(sessionDir("alpha"))).toBe(false);
	});

	it("removeSessionState fails closed when no expected token is available", async () => {
		writeRecordAtomic(sample());
		expect(await removeSessionState("alpha", null, LOCK_OPTIONS)).toBe(false);
		expect(readRecord("alpha")).not.toBeNull();
	});
});
