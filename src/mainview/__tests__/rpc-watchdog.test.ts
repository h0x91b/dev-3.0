import { describe, it, expect } from "vitest";
import { createWatchdogState, decidePingOutcome, shouldAllowReload, type WatchdogConfig } from "../rpc-watchdog";

const cfg: WatchdogConfig = { failureThreshold: 2, maxReinit: 1, recoveryCooldownMs: 15_000 };

describe("decidePingOutcome", () => {
	it("never recovers a bridge that was never alive", () => {
		const s = createWatchdogState();
		expect(decidePingOutcome(s, false, 0, cfg)).toBe("none");
		expect(decidePingOutcome(s, false, 1000, cfg)).toBe("none");
		expect(decidePingOutcome(s, false, 2000, cfg)).toBe("none");
		expect(s.everAlive).toBe(false);
	});

	it("escalates from reinit to reload after maxReinit, respecting cooldown", () => {
		const s = createWatchdogState();
		decidePingOutcome(s, true, 0, cfg); // alive
		decidePingOutcome(s, false, 100, cfg); // failure 1
		expect(decidePingOutcome(s, false, 200, cfg)).toBe("reinit"); // recovery #1
		// Within cooldown: no further action even though still failing.
		expect(decidePingOutcome(s, false, 5_000, cfg)).toBe("none");
		// After cooldown elapses, reinit budget exhausted → reload.
		expect(decidePingOutcome(s, false, 20_000, cfg)).toBe("reload");
	});
});

describe("shouldAllowReload", () => {
	it("denies a reload within the minimum gap", () => {
		expect(shouldAllowReload(10_000, 0, 30_000)).toBe(false);
		expect(shouldAllowReload(29_999, 0, 30_000)).toBe(false);
	});
});
