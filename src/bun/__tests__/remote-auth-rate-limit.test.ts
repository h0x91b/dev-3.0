/**
 * Unit tests for the /auth/exchange failure throttle. Time is injected, so no
 * test sleeps and the window boundary is exercised exactly.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { AUTH_FAILURE_LIMIT, AUTH_FAILURE_WINDOW_MS, authAttemptRetryAfterS, recordAuthFailure, _resetAuthRateLimitForTests } from "../remote-auth-rate-limit";

const T0 = 1_000_000;

beforeEach(() => {
	_resetAuthRateLimitForTests();
});

describe("auth exchange throttle", () => {
	it("allows attempts up to the limit, then blocks", () => {
		for (let i = 0; i < AUTH_FAILURE_LIMIT; i++) {
			expect(authAttemptRetryAfterS("1.2.3.4", T0)).toBeNull();
			recordAuthFailure("1.2.3.4", T0);
		}
		expect(authAttemptRetryAfterS("1.2.3.4", T0)).not.toBeNull();
	});

	it("frees the key once the window has passed (a block is never permanent)", () => {
		for (let i = 0; i < AUTH_FAILURE_LIMIT; i++) recordAuthFailure("1.2.3.4", T0);
		expect(authAttemptRetryAfterS("1.2.3.4", T0)).not.toBeNull();
		expect(authAttemptRetryAfterS("1.2.3.4", T0 + AUTH_FAILURE_WINDOW_MS + 1)).toBeNull();
	});
});
