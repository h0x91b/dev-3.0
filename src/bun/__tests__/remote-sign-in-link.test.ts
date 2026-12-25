/**
 * The bookmarkable sign-in link. The single reason the code rides the FRAGMENT
 * and not the query is that a fragment is never put on the wire — so the tests
 * that matter here are the ones pinning that the code never lands in the part of
 * the URL a server, a tunnel or a proxy gets to see.
 */
import { describe, it, expect } from "vitest";
import { buildSignInLink, stripCodeFromFragment } from "../../shared/remote-sign-in-link";

describe("buildSignInLink", () => {
	it("puts the code in the fragment, never in the query", () => {
		const link = buildSignInLink("https://x.trycloudflare.com/?token=one-time", "sesame-open-up");
		const url = new URL(link);
		expect(url.hash).toBe("#code=sesame-open-up");
		// Everything before the "#" is what actually travels to the server.
		expect(link.split("#")[0]).not.toContain("sesame-open-up");
		expect(url.search).toBe("?token=one-time");
	});
});

describe("stripCodeFromFragment", () => {
	it("removes only the code and keeps the rest of the fragment", () => {
		expect(stripCodeFromFragment("#view=board&code=sesame")).toBe("view=board");
	});
});
