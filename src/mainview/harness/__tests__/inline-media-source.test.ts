import { describe, expect, it } from "vitest";
import { mediaFrameDocument, mediaFramePolicy } from "../inline-blocks/media-frame";
import { mediaSource } from "../../../shared/inline-media-source";

describe("mediaSource", () => {
	it.each([
		"https://192.168.1.1/cam.jpg",
		"https://127.0.0.1/x",
		"https://0x7f.1/x",
		"https://2130706433/x",
		"https://[::1]/x",
		"https://[::ffff:10.0.0.1]/x",
		"https://8.8.8.8/x",
		"https://localhost/x",
		"https://localhost./x",
		"https://router/x",
		"https://nas.local/x",
		"https://db.internal/x",
		"https://printer.home.arpa/x",
		"http://192.168.1.1/x",
	])("refuses a bare IP or a private name: %s", (src) => {
		expect(mediaSource(src)).toMatchObject({ at: "refused", reason: "local" });
	});

	it.each([
		["http://example.com/a.png", "insecure"],
		["data:image/png;base64,AAAA", "address"],
		["blob:https://example.com/1", "address"],
		["file:///etc/passwd", "address"],
		["javascript:alert(1)", "address"],
		["C:\\Users\\a.png", "address"],
		["https://", "address"],
	])("refuses %s as %s", (src, reason) => {
		expect(mediaSource(src)).toMatchObject({ at: "refused", reason });
	});

	it("refuses dev3's own address in a browser, where the request would carry the session", () => {
		expect(mediaSource("https://dev3.example.com/api/x.png", "dev3.example.com")).toEqual({ at: "refused", reason: "dev3" });
		expect(mediaSource("https://dev3.example.com/x.png", "other.example.com")).toMatchObject({ at: "web" });
	});
});

describe("the frame that loads a remote file", () => {
	it("allows one host for pictures and players, and nothing else", () => {
		const policy = mediaFramePolicy("https://cdn.example.com", "n0nce");
		expect(policy.split("; ")).toEqual([
			"default-src 'none'",
			"img-src https://cdn.example.com",
			"media-src https://cdn.example.com",
			"script-src 'nonce-n0nce'",
			"style-src 'nonce-n0nce'",
			"base-uri 'none'",
			"form-action 'none'",
		]);
	});

	it("puts the policy before any script and asks for no referrer", () => {
		const html = mediaFrameDocument("https://cdn.example.com", "n0nce", "dark");
		expect(html.indexOf("Content-Security-Policy")).toBeLessThan(html.indexOf("<script"));
		expect(html).toContain('<meta name="referrer" content="no-referrer">');
	});
});
