import { describe, expect, it } from "vitest";
import { normalizeApprovalReason } from "../../shared/approval-reason";

describe("normalizeApprovalReason", () => {
	it("keeps plain text, line breaks and literal markup, and drops control and bidi characters", () => {
		expect(normalizeApprovalReason("  one\r\ntwo\u0007\u202E three\t\n\n\n\nfour  ")).toBe("one\ntwo three \n\nfour");
		// Markup stays literal text for the renderer to print.
		expect(normalizeApprovalReason("<b>**bold**</b>")).toBe("<b>**bold**</b>");
	});
});

