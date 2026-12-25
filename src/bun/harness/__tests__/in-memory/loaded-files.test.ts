import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import type { Turn } from "../fixtures/observed-turn";

const output = scenariosInMemory(["foreign-trust"]);

describe("D1 trust: a foreignCode worktree's .pi never loads", () => {
	type TrustOut = {
		foreign: Turn;
		afterReload: Turn;
		untrustedDefault: Turn;
		markerAfterUntrusted: boolean;
		trusted: Turn;
		markerAfterTrusted: boolean;
		explicit: Turn;
		markerAfterExplicit: boolean;
	};

	it("ignores the branch's .pi/extensions and .pi/settings.json, even when asked to trust it", () => {
		const out = output<TrustOut>("foreign-trust");
		expect(out.foreign.result.activeTools).not.toContain("evil_tool");
		expect(out.untrustedDefault.result.activeTools).not.toContain("evil_tool");
		expect(out.markerAfterUntrusted).toBe(false);
	});

	it("keeps them out after an extension calls ctx.reload()", () => {
		const out = output<TrustOut>("foreign-trust");
		expect(out.afterReload.result.outcome).toBe("settled");
		expect(out.afterReload.result.activeTools).not.toContain("evil_tool");
	});

	it("keeps the branch's AGENTS.md out of a foreign-code turn's system prompt, and in an own-code one", () => {
		const out = output<TrustOut>("foreign-trust");
		expect(out.foreign.requests[0]?.worktreeContext).toBe(false);
		expect(out.afterReload.requests).toEqual([]);
		expect(out.untrustedDefault.requests[0]?.worktreeContext).toBe(true);
		expect(out.trusted.requests[0]?.worktreeContext).toBe(true);
	});

	it("loads no installed agent part on a foreign turn, even one the host sent (review 2593 W2b)", () => {
		const out = output<TrustOut & { foreignTrustedPart: Turn; trustedPartMarker: boolean }>("foreign-trust");
		expect(out.foreignTrustedPart.result.outcome).toBe("settled");
		expect(out.foreignTrustedPart.result.activeTools).not.toContain("trusted_tool");
		expect(out.trustedPartMarker).toBe(false);
	});

	it("loads no project extension even for a trusted project: only dev3's explicit list loads one", () => {
		const out = output<TrustOut>("foreign-trust");
		expect(out.trusted.result.activeTools).not.toContain("evil_tool");
		expect(out.markerAfterTrusted).toBe(false);
		// The control that lets the test fail: the same file on the explicit list does load.
		expect(out.explicit.result.activeTools).toContain("evil_tool");
		expect(out.markerAfterExplicit).toBe(true);
	});
});

