/**
 * The pure shaping rules of a read-only pane capture.
 *
 * These are the invariants both adapters inherit rather than re-implement, so
 * they are asserted once, here, without a backend: the content boundary, the
 * fixed order of loss, UTF-8 accounting, freshness, and the identity bracket.
 */

import { describe, expect, it } from "vitest";
import { boundCaptureLines, knownFact, paneCaptureMiss, paneIdentityDrift, sanitizeCaptureLine, unknownFact, type TerminalPaneCaptureIdentity } from "../capture";

const identity = (over: Partial<TerminalPaneCaptureIdentity> = {}): TerminalPaneCaptureIdentity => ({
	backend: "tmux",
	sessionId: "task-alpha",
	viewId: "%0",
	incarnation: knownFact("abc"),
	epoch: knownFact("gen-1"),
	...over,
});

describe("capture content boundary", () => {
	it("survives a malformed or unterminated sequence without leaking its body", () => {
		expect(sanitizeCaptureLine("x\u001B]52;c;c2VjcmV0")).toBe("x");
		expect(sanitizeCaptureLine("x\u009D52;c;c2VjcmV0")).toBe("x");
		expect(sanitizeCaptureLine("x\u001B]0;title-with-no-terminator")).toBe("x");
		// A bare introducer with nothing after it is simply gone.
		expect(sanitizeCaptureLine("x\u009Dy")).toBe("x");
	});
});

describe("capture bounds", () => {
	const raw = {
		viewport: ["screen-1", "screen-2"],
		history: ["old-1", "old-2", "old-3", "old-4"],
		historyAvailable: 9,
	};

	it("keeps the NEWEST history when the line budget is smaller than the history", () => {
		const bounded = boundCaptureLines(raw, { historyLines: 2, maxBytes: 4096 });
		expect(bounded.content.history).toEqual(["old-3", "old-4"]);
		expect(bounded.bounds.historyLinesReturned).toBe(2);
		expect(bounded.bounds.historyLinesAvailable).toEqual({ known: true, value: 9 });
		expect(bounded.bounds.historyLinesOmitted).toEqual({ known: true, value: 7 });
		expect(bounded.issues).toContainEqual({
			code: "history-truncated",
			detail: "7 older history row(s) were left out of this capture",
		});

		// History the BACKEND already truncated counts too: all four rows fit, yet it holds nine.
		const all = boundCaptureLines(raw, { historyLines: 100, maxBytes: 4096 });
		expect(all.content.history).toHaveLength(4);
		expect(all.bounds.historyLinesOmitted).toEqual({ known: true, value: 5 });
		expect(all.issues.map((issue) => issue.code)).toContain("history-truncated");
	});
});

describe("capture identity", () => {
	it("detects a pane or pane set replaced between the two checks, never on an unknown field", () => {
		expect(paneIdentityDrift(identity(), identity())).toBeNull();
		expect(paneIdentityDrift(identity(), identity({ incarnation: knownFact("zzz") }))).toContain(
			"incarnation changed",
		);
		expect(paneIdentityDrift(identity(), identity({ epoch: knownFact("gen-2") }))).toContain(
			"epoch changed",
		);
		// No drift on a field that was never known.
		const blind = identity({ epoch: unknownFact("this backend publishes no generation") });
		expect(paneIdentityDrift(blind, blind)).toBeNull();
		expect(paneIdentityDrift(blind, identity({ epoch: knownFact("gen-9") }))).toBeNull();
	});
});

describe("capture misses", () => {
	it("carry identity, a readable reason, and a timestamp — but never content", () => {
		const miss = paneCaptureMiss(identity(), "not-enabled", "this host runs no parser", "live");
		expect(miss.availability).toBe("not-enabled");
		expect(miss.reason).toBe("this host runs no parser");
		expect(miss.liveness).toBe("live");
		expect(Date.parse(miss.readAt)).not.toBeNaN();
		expect(miss).not.toHaveProperty("content");
		// Liveness defaults to unknown rather than guessing the pane is alive.
		expect(paneCaptureMiss(identity(), "session-absent", "gone").liveness).toBe("unknown");
	});
});
