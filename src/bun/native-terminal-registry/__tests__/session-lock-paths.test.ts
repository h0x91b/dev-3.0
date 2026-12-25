/**
 * Where session-lock state lives, and what must never see it. Lock artifacts in
 * the sessions root would be read as sessions; inside a session directory they
 * would keep it alive through teardown.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NATIVE_SESSIONS_DIR_ENV, NATIVE_SESSION_LOCKS_DIR_ENV, sessionLockFile, sessionLocksRootDir } from "../paths";

"a".repeat(64);

describe("session lock root resolution", () => {
	const saved = { ...process.env };

	afterEach(() => {
		process.env = { ...saved };
	});

	it("derives beside a sessions override, so an isolated run cannot reach the real home", () => {
		delete process.env[NATIVE_SESSION_LOCKS_DIR_ENV];
		process.env.DEV3_HOME = "/home/example/.dev3.0";
		process.env[NATIVE_SESSIONS_DIR_ENV] = "/tmp/run-42/sessions";
		expect(sessionLocksRootDir()).toBe("/tmp/run-42/sessions-locks");
		// A trailing separator must not produce a doubled one.
		process.env[NATIVE_SESSIONS_DIR_ENV] = "/tmp/run-42/sessions/";
		expect(sessionLocksRootDir()).toBe("/tmp/run-42/sessions-locks");
		expect(sessionLocksRootDir()).not.toContain("/home/example");
	});
});

describe("session lock family paths", () => {
	const saved = { ...process.env };

	beforeEach(() => {
		process.env[NATIVE_SESSION_LOCKS_DIR_ENV] = "/tmp/locks-root";
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	it("rejects a session id that could escape the locks root", () => {
		for (const bad of ["../../escape", "a/b", "", ".", "with space", "x".repeat(65)]) {
			expect(() => sessionLockFile(bad, "canonical")).toThrow();
		}
	});
});

