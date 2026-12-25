import { describe, it, expect } from "vitest";
import { createBreadcrumbTrail } from "../terminal-breadcrumbs";

/** A trail on a clock the test owns, so the relative times in the output are exact. */
function makeTrail(limit?: number) {
	let clock = 10_000;
	const trail = createBreadcrumbTrail({ now: () => clock, limit });
	return { trail, advance: (ms: number) => void (clock += ms) };
}

describe("createBreadcrumbTrail", () => {
	it("collapses a repeated event into a count, so a storm cannot flush the ring", () => {
		const { trail, advance } = makeTrail();
		for (let i = 0; i < 40; i++) {
			trail.note("resize", "158x82");
			advance(100);
		}

		expect(trail.entries()).toBe(1);
		expect(trail.format()).toBe("-4.0s→-0.1s resize 158x82 x40");
	});

	it("drops the oldest event once the ring is full", () => {
		const { trail } = makeTrail(3);
		trail.note("a");
		trail.note("b");
		trail.note("c");
		trail.note("d");

		expect(trail.entries()).toBe(3);
		expect(trail.format()).toBe("-0.0s b | -0.0s c | -0.0s d");
	});
});
