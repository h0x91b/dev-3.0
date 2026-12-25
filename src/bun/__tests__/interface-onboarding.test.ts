import { describe, expect, it } from "vitest";
import { advanceInterfaceOnboarding, initialInterfaceOnboarding, ONBOARDING_ACTIVE_THRESHOLD_MS, type InterfaceOnboardingRequest, type InterfaceOnboardingState } from "../../shared/interface-onboarding";

const DAY = 86_400_000;
const poll = (clientId = "desktop", active = true, calm = true): InterfaceOnboardingRequest => ({ action: "poll", clientId, active, calm });
function run(state: InterfaceOnboardingState, request: InterfaceOnboardingRequest, now: number, runtime = "host") {
	return advanceInterfaceOnboarding(state, request, now, runtime);
}

describe("interface onboarding", () => {
	it("requires three hours of active use, independent of installation wall time", () => {
		let { state, response } = run(initialInterfaceOnboarding(true, true, 0), poll(), 20 * DAY);
		expect(response.prompt).toBeNull();
		for (let elapsed = 15_000; elapsed < ONBOARDING_ACTIVE_THRESHOLD_MS; elapsed += 15_000) {
			({ state, response } = run(state, poll(), 20 * DAY + elapsed));
			expect(response.prompt).toBeNull();
		}
		({ response } = run(state, poll(), 20 * DAY + ONBOARDING_ACTIVE_THRESHOLD_MS));
		expect(response.activeMs).toBe(ONBOARDING_ACTIVE_THRESHOLD_MS);
		expect(response.prompt).toBe("invite");
	});

	it("preserves existing full interface and existing simplified choice", () => {
		expect(run(initialInterfaceOnboarding(false, false, 0), poll(), 100 * DAY).response)
			.toMatchObject({ enabled: false, prompt: null, dueAt: null, lessonPending: false });
		expect(initialInterfaceOnboarding(true, false, 500)).toMatchObject({ enabled: true, source: "existing", dueAt: 14 * DAY + 500 });
	});
});
