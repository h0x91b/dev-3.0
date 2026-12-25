import { beforeEach, describe, expect, it } from "vitest";
import { __resetDiagnosticsForTests, getDiagnostics, recordError, recordRejection } from "../diagnostics";

beforeEach(() => {
	__resetDiagnosticsForTests();
});

describe("diagnostics store", () => {
	it("dedupes consecutive identical entries by incrementing count", () => {
		recordRejection("same", undefined, "src");
		recordRejection("same", undefined, "src");
		recordRejection("same", undefined, "src");
		const entries = getDiagnostics();
		expect(entries).toHaveLength(1);
		expect(entries[0].count).toBe(3);
	});

	it("caps the buffer at 50 entries (oldest dropped)", () => {
		for (let i = 0; i < 60; i++) recordError(`err-${i}`);
		const entries = getDiagnostics();
		expect(entries).toHaveLength(50);
		// Oldest (err-0..err-9) dropped; newest kept.
		expect(entries[0].message).toBe("err-10");
		expect(entries[entries.length - 1].message).toBe("err-59");
	});
});
