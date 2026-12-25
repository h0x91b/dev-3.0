import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import type { RemoteServerState } from "../../shared/types";

// Redirect DEV3_HOME to an isolated tmp dir so the real fs round-trips never
// touch the developer's actual ~/.dev3.0. `vi.hoisted` keeps the path available
// to the (hoisted) vi.mock factory without a TDZ crash; process.pid keeps it
// unique + stable across this run.
const TEST_HOME = vi.hoisted(() => {
	const base = (process.env.TMPDIR || process.env.TMP || "/tmp").replace(/\/$/, "");
	return `${base}/dev3-remote-state-test-${process.pid}`;
});
vi.mock("../paths", () => ({ DEV3_HOME: TEST_HOME }));

import { REMOTE_DIR, REMOTE_STATE_FILE, REMOTE_START_LOCK_FILE, acquireStartLock, clearRemoteStateIfOwnedBy, readRemoteState, recordUpdateFailure, releaseStartLock, writeRemoteState } from "../remote-state";

function sampleState(overrides: Partial<RemoteServerState> = {}): RemoteServerState {
	return {
		pid: process.pid,
		port: 41234,
		socketPath: "/tmp/dev3-test.sock",
		tunnelRequested: true,
		staticCode: null,
		logFile: `${REMOTE_DIR}/remote.log`,
		startedAt: "2026-06-28T10:00:00.000Z",
		version: "1.27.0",
		...overrides,
	};
}

beforeEach(() => {
	rmSync(TEST_HOME, { recursive: true, force: true });
	mkdirSync(TEST_HOME, { recursive: true });
});

afterEach(() => {
	rmSync(TEST_HOME, { recursive: true, force: true });
});

describe("writeRemoteState / readRemoteState", () => {
	it("round-trips a full state record, creating the remote dir if needed", () => {
		const state = sampleState();
		writeRemoteState(state);
		expect(existsSync(REMOTE_STATE_FILE)).toBe(true);
		expect(readRemoteState()).toEqual(state);
		rmSync(REMOTE_DIR, { recursive: true, force: true });
		writeRemoteState(sampleState());
		expect(existsSync(REMOTE_STATE_FILE)).toBe(true);
	});

	it("returns null without a state file, for corrupt JSON, or with required fields missing", () => {
		expect(readRemoteState()).toBeNull();
		mkdirSync(REMOTE_DIR, { recursive: true });
		writeFileSync(REMOTE_STATE_FILE, "{ not json");
		expect(readRemoteState()).toBeNull();
		mkdirSync(REMOTE_DIR, { recursive: true });
		writeFileSync(REMOTE_STATE_FILE, JSON.stringify({ pid: 123 }));
		expect(readRemoteState()).toBeNull();
	});
});

describe("clearRemoteStateIfOwnedBy", () => {
	it("clears only a record whose pid matches", () => {
		writeRemoteState(sampleState({ pid: 777 }));
		clearRemoteStateIfOwnedBy(888);
		expect(readRemoteState()).not.toBeNull();
		writeRemoteState(sampleState({ pid: 777 }));
		clearRemoteStateIfOwnedBy(777);
		expect(readRemoteState()).toBeNull();
	});
});

describe("acquireStartLock / releaseStartLock (F4)", () => {
	it("grants the lock to the first caller and refuses a concurrent second", () => {
		const fd = acquireStartLock();
		expect(typeof fd).toBe("number");
		expect(existsSync(REMOTE_START_LOCK_FILE)).toBe(true);
		// Second concurrent launch must be refused while the first holds it.
		expect(acquireStartLock()).toBeNull();
		releaseStartLock(fd as number);
	});

	it("reclaims a stale lock left by a crashed launcher", () => {
		mkdirSync(REMOTE_DIR, { recursive: true });
		// Simulate an abandoned lock: create it, then backdate its mtime past the
		// staleness window so the next launch reclaims it instead of giving up.
		writeFileSync(REMOTE_START_LOCK_FILE, "");
		const past = new Date(Date.now() - 60_000);
		utimesSync(REMOTE_START_LOCK_FILE, past, past);
		const fd = acquireStartLock();
		expect(typeof fd).toBe("number");
		releaseStartLock(fd as number);
	});
});

describe("handoff records", () => {
	// A dead pid that is not going to be recycled inside a test run. `fromPid` MUST
	// look dead for a handoff to be ours to take, and `tunnel.pid` MUST look alive
	// for the inherited process to be worth adopting — so these tests use
	// process.pid for "alive" and this for "dead".
	const DEAD_PID = 2_000_000_000;

	it("discards a handoff whose writer is still running — it is not ours to take", () => {
		writeRemoteState(sampleState({
			handoff: { port: 41234, fromPid: process.pid, tunnel: null },
		}));
		expect(readRemoteState()?.handoff).toBeUndefined();
	});

	it("drops a DEAD tunnel but keeps the port — adopting it would publish an NXDOMAIN link", () => {
		writeRemoteState(sampleState({
			handoff: { port: 41234, fromPid: DEAD_PID, tunnel: { pid: DEAD_PID, url: "https://x.trycloudflare.com", metricsReadyUrl: null } },
		}));
		const handoff = readRemoteState()?.handoff;
		expect(handoff?.port).toBe(41234);
		expect(handoff?.tunnel).toBeNull();
	});
});

// The failure that matters most — an update that applies and then does not boot —
// destroys the process holding the in-memory attempt counter. The supervisor runs
// in a DIFFERENT process, so the count only survives if it is on disk.
describe("recordUpdateFailure", () => {
	it("counts up per version and resets for a NEW version", () => {
		writeRemoteState(sampleState());
		recordUpdateFailure("1.46.0", "did not boot", 1000);
		recordUpdateFailure("1.46.0", "did not boot again", 2000);

		expect(readRemoteState()?.updateAttempts).toEqual({
			version: "1.46.0",
			failures: 2,
			lastFailureMs: 2000,
			lastError: "did not boot again",
		});
		writeRemoteState(sampleState());
		recordUpdateFailure("1.46.0", "boom", 1000);
		recordUpdateFailure("1.47.0", "boom", 2000);

		expect(readRemoteState()?.updateAttempts?.failures).toBe(1);
		expect(readRemoteState()?.updateAttempts?.version).toBe("1.47.0");
	});
});

