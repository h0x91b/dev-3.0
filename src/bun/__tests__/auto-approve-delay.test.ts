import { describe, it, expect } from "vitest";
import { AGENT_LAUNCH_AUTO_APPROVE_MAX_MS, AGENT_LAUNCH_AUTO_APPROVE_MIN_MS, DEFAULT_AGENT_LAUNCH_AUTO_APPROVE_MINUTES, agentLaunchAutoApproveMs } from "../../shared/types";

describe("auto-approve delay — zero, missing and nonsense", () => {
	it("honours a configured delay, keeps 0 as the stored 'never', and waits a minute when nothing is stored", () => {
		expect(agentLaunchAutoApproveMs({ agentLaunchAutoApproveMinutes: 30 })).toBe(30 * 60_000);
		expect(agentLaunchAutoApproveMs({ agentLaunchAutoApproveMinutes: 0 }), "0 is never, not missing").toBe(0);
		// The delay only covers an absent user — the countdown stops the moment
		// anyone touches the dialog, so a longer unattended wait buys nothing.
		expect(agentLaunchAutoApproveMs({})).toBe(DEFAULT_AGENT_LAUNCH_AUTO_APPROVE_MINUTES * 60_000);
		expect(agentLaunchAutoApproveMs({})).toBe(60_000);
	});

	it("reads nonsense as off and clamps a hand-edited value into the accepted range", () => {
		for (const value of [-5, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(agentLaunchAutoApproveMs({ agentLaunchAutoApproveMinutes: value }), String(value)).toBe(0);
		}
		// A week would park a requesting agent for a week; a millisecond would fire
		// before the dialog could paint.
		expect(agentLaunchAutoApproveMs({ agentLaunchAutoApproveMinutes: 7 * 24 * 60 })).toBe(AGENT_LAUNCH_AUTO_APPROVE_MAX_MS);
		expect(agentLaunchAutoApproveMs({ agentLaunchAutoApproveMinutes: 0.001 })).toBe(AGENT_LAUNCH_AUTO_APPROVE_MIN_MS);
	});
});
