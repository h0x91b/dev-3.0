import { describe, expect, it } from "vitest";
import { safeLinkHref, unprotect } from "../markdown-urls";

const SMUGGLED = [
	"data:text/html,<script>alert(1)</script>",
	"vbscript:msgbox(1)",
	"file:///etc/passwd",
	"views://mainview/index.html",
	"javascript:alert(1)",
];

describe("unprotect", () => {
	it("refuses a token an author wrote by hand", () => {
		// The real prefix carries a per-session nonce, so any guessed one stays a
		// plain URL and never gives up the payload wrapped inside it.
		for (const guess of ["https://dev3.invalid/0/", "https://dev3.invalid/__markdown_link__/"]) {
			for (const url of SMUGGLED) {
				const forged = `${guess}${encodeURIComponent(url)}`;
				expect(unprotect(forged)).toBe(forged);
			}
		}
	});
});

describe("safeLinkHref", () => {
	it.each(SMUGGLED)("drops %s", (href) => {
		expect(safeLinkHref(href)).toBeUndefined();
	});
});
