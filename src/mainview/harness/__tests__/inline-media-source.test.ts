import { describe, expect, it } from "vitest";
import { mediaFrameDocument, mediaFramePolicy } from "../inline-blocks/media-frame";
import { guessMediaKind, mediaSource } from "../inline-blocks/media-source";

describe("mediaSource", () => {
	it("takes an https host name, signed query and all, without a user name in it", () => {
		expect(mediaSource("https://user:pw@cdn.example.com:8443/a%20b?X-Sig=1&t=2")).toEqual({
			at: "web",
			url: "https://cdn.example.com:8443/a%20b?X-Sig=1&t=2",
			origin: "https://cdn.example.com:8443",
			host: "cdn.example.com:8443",
		});
	});

	it("reads a path as a file in the worktree", () => {
		expect(mediaSource("shots/a.png")).toEqual({ at: "worktree", path: "shots/a.png" });
		expect(mediaSource("/shots/a.png")).toEqual({ at: "worktree", path: "/shots/a.png" });
	});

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

	it("never offers to open an address that is not a web page's", () => {
		for (const src of ["data:text/html,x", "javascript:alert(1)", "file:///etc/passwd"]) expect(mediaSource(src)).not.toHaveProperty("href");
	});

	it("refuses dev3's own address in a browser, where the request would carry the session", () => {
		expect(mediaSource("https://dev3.example.com/api/x.png", "dev3.example.com")).toEqual({ at: "refused", reason: "dev3" });
		expect(mediaSource("https://dev3.example.com/x.png", "other.example.com")).toMatchObject({ at: "web" });
	});

	it.each(["https://*.example.com/x", "https://a;img-src.example.com/x", "https://a'b.example.com/x"])("lets no host write the frame's policy: %s", (src) => {
		expect(mediaSource(src).at).toBe("refused");
	});
});

describe("guessMediaKind", () => {
	it("believes the hint, then the extension before the query, then nothing", () => {
		expect(guessMediaKind("https://x.example/a.mp4?sig=.png")).toBe("video");
		expect(guessMediaKind("https://x.example/a.mp4", "image")).toBe("image");
		expect(guessMediaKind("https://x.example/a.mp3")).toBe("audio");
		expect(guessMediaKind("https://x.example/9f8a7c?name=a.png")).toBeUndefined();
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
