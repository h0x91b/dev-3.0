import { describe, expect, it, vi } from "vitest";
import { composeArtifactDocument } from "../artifactDocument";

describe("composeArtifactDocument", () => {
	it("injects the network-open CSP and rewrites copied relative image references", () => {
		const html = '<!doctype html><html><head></head><body><img src="chart.png"><div style="background:url(\'./diagram.webp\')"></div></body></html>';
		const output = composeArtifactDocument(html, [
			{ name: "chart.png", mime: "image/png", dataUrl: "data:image/png;base64,AAA" },
			{ name: "diagram.webp", mime: "image/webp", dataUrl: "data:image/webp;base64,BBB" },
		]);
		expect(output).toContain("Content-Security-Policy");
		// The iframe sandbox, not CSP, is the artifact security boundary.
		expect(output).toContain("default-src * data: blob: file: views: 'unsafe-inline' 'unsafe-eval'");
		expect(output).toContain("connect-src * data: blob: file: views: ws: wss:");
		expect(output).toContain('src="data:image/png;base64,AAA"');
		expect(output).toContain("url('data:image/webp;base64,BBB')");
	});

	it("keeps the sandbox CSP permissive for desktop schemes and artifact runtimes", () => {
		const output = composeArtifactDocument("<!doctype html><p>Artifact</p>", []);

		expect(output).toContain("default-src * data: blob: file: views: 'unsafe-inline' 'unsafe-eval'");
		expect(output).toContain("connect-src * data: blob: file: views: ws: wss:");
		expect(output).not.toContain("object-src 'none'");
		expect(output).not.toContain("base-uri 'none'");
	});

	it("leaves JavaScript identifiers ending in URL( alone and keeps unresolved url() text byte-exact", () => {
		const html = "<script>const u = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));</script><style>.a{background:URL( 'hero.png' )}.b{background:url(  \"https://cdn.example/x.png\"  )}</style>";
		const output = composeArtifactDocument(html, [
			{ name: "hero.png", mime: "image/png", dataUrl: "data:image/png;base64,HERO" },
		]);
		expect(output).toContain("URL.createObjectURL(new Blob([js], { type: 'text/javascript' }))");
		expect(output).not.toContain("createObjecturl");
		expect(output).toContain("URL('data:image/png;base64,HERO')");
		expect(output).toContain("url(  \"https://cdn.example/x.png\"  )");
	});

	it("rewrites nested relative image paths without flattening them", () => {
		const output = composeArtifactDocument('<img src="assets/charts/q1.png">', [
			{ name: "assets/charts/q1.png", mime: "image/png", dataUrl: "data:image/png;base64,NESTED" },
		]);
		expect(output).toContain('src="data:image/png;base64,NESTED"');
	});

	it("rewrites local stylesheets and classic scripts for the srcdoc sandbox", () => {
		const output = composeArtifactDocument(
			'<html><head><link rel="stylesheet" href="./app.css"></head><body><a href="app.css">Source</a><script defer src="app.js"></script></body></html>',
			[
				{ name: "app.css", mime: "text/css", dataUrl: "data:text/css;base64,Q1NT" },
				{ name: "app.js", mime: "text/javascript", dataUrl: "data:text/javascript;base64,SlM=" },
			],
		);

		expect(output).toContain('rel="stylesheet" href="data:text/css;base64,Q1NT"');
		expect(output).toContain('defer src="data:text/javascript;base64,SlM="');
		expect(output).toContain('<a href="app.css">Source</a>');
	});

	it("canonicalizes dot segments in quoted local asset paths", () => {
		const output = composeArtifactDocument(
			'<html><head><link rel="stylesheet" href="./nested/../app.css"></head><body><script src="./nested/../app.js"></script></body></html>',
			[
				{ name: "app.css", mime: "text/css", dataUrl: "data:text/css;charset=utf-8;base64,Q1NT" },
				{ name: "app.js", mime: "text/javascript", dataUrl: "data:text/javascript;charset=utf-8;base64,SlM=" },
			],
		);

		expect(output).toContain('href="data:text/css;charset=utf-8;base64,Q1NT"');
		expect(output).toContain('src="data:text/javascript;charset=utf-8;base64,SlM="');
		expect(output).not.toContain("./nested/../");
	});

	it("rewrites unquoted local asset attributes and quotes the resulting data URLs", () => {
		const output = composeArtifactDocument(
			'<html><head><link rel=stylesheet href=app.css></head><body><script src=app.js></script><img src=chart.png></body></html>',
			[
				{ name: "app.css", mime: "text/css", dataUrl: "data:text/css;charset=utf-8;base64,Q1NT" },
				{ name: "app.js", mime: "text/javascript", dataUrl: "data:text/javascript;charset=utf-8;base64,SlM=" },
				{ name: "chart.png", mime: "image/png", dataUrl: "data:image/png;base64,UE5H" },
			],
		);

		expect(output).toContain('href="data:text/css;charset=utf-8;base64,Q1NT"');
		expect(output).toContain('src="data:text/javascript;charset=utf-8;base64,SlM="');
		expect(output).toContain('src="data:image/png;base64,UE5H"');
	});

	it("leaves external URLs untouched — only copied relative assets are rewritten", () => {
		const output = composeArtifactDocument('<html><head></head><body><img src="https://example.com/x.png"></body></html>', []);
		expect(output).toContain('src="https://example.com/x.png"');
	});

	it("injects the save-image context menu with the localized label when provided", () => {
		const output = composeArtifactDocument('<html><head></head><body><img src="chart.png"></body></html>', [], "Save image");
		expect(output).toContain("data-dev3-artifact-menu");
		expect(output).toContain("dev3-artifact-save-image");
		expect(output).toContain('"Save image"');
	});

	it("omits the save-image menu when no label is provided", () => {
		const output = composeArtifactDocument('<html><head></head><body><img src="chart.png"></body></html>', []);
		// The find script references the menu's marker (to skip its text), so assert
		// on the menu script tag itself rather than the bare attribute name.
		expect(output).not.toContain("<script data-dev3-artifact-menu>");
		expect(output).not.toContain("dev3-artifact-save-image");
	});

	it("always injects the find bridge, including its in-iframe ⌘F relay", () => {
		const output = composeArtifactDocument('<html><head></head><body><p>hello</p></body></html>', []);
		expect(output).toContain("data-dev3-artifact-find");
		// The parent drives the search; the iframe owns highlight + scroll.
		expect(output).toContain("dev3-artifact-find-result");
		expect(output).toContain("dev3-artifact-find-step");
		expect(output).toContain("dev3-artifact-find-clear");
		// Keydown never leaves the iframe, so ⌘F inside the artifact must be relayed.
		expect(output).toContain("dev3-artifact-find-open");
		expect(output).toContain("CSS.highlights");
	});

	it("publishes the resolved asset map so report code can build a src at runtime", () => {
		const output = composeArtifactDocument('<html><head></head><body></body></html>', [
			{ name: "shots/run.png", mime: "image/png", dataUrl: "data:image/png;base64,UlVO" },
		]);

		expect(output).toContain("window.__dev3ArtifactAssets=");
		expect(output).toContain('"shots/run.png":"data:image/png;base64,UlVO"');
		// A src the HTML scan never sees still resolves, so reports published before
		// dev3Artifact.asset() existed keep rendering.
		expect(output).toContain("MutationObserver");
		expect(output).toContain("img,source,video,audio");
	});


	it("rewrites a bundled clip's video src, its source alternatives and its poster", () => {
		const html = [
			"<!doctype html><html><head></head><body>",
			'<video controls playsinline preload="metadata" poster="clips and posters/tour.png">',
			'<source src="clips and posters/tour.webm" type="video/webm">',
			'<source src="clips and posters/tour.mp4" type="video/mp4">',
			"</video>",
			'<video src="./clips%20and%20posters/tour.mp4"></video>',
			"</body></html>",
		].join("");
		const output = composeArtifactDocument(html, [
			{ name: "clips and posters/tour.mp4", mime: "video/mp4", dataUrl: "data:video/mp4;base64,TVA0" },
			{ name: "clips and posters/tour.webm", mime: "video/webm", dataUrl: "data:video/webm;base64,V0VC" },
			{ name: "clips and posters/tour.png", mime: "image/png", dataUrl: "data:image/png;base64,UE5H" },
		]);

		expect(output).toContain('poster="data:image/png;base64,UE5H"');
		expect(output).toContain('src="data:video/webm;base64,V0VC" type="video/webm"');
		expect(output).toContain('src="data:video/mp4;base64,TVA0" type="video/mp4"');
		// A percent-encoded relative path with spaces resolves to the same clip.
		expect(output).toContain('<video src="data:video/mp4;base64,TVA0">');
		// Nothing relative is left in the markup — the raw names survive only as keys
		// of the runtime map, which is what `dev3Artifact.asset()` reads.
		expect(output.slice(output.indexOf("<body"))).not.toContain("clips and posters/tour");
		expect(output).toContain('"clips and posters/tour.mp4":"data:video/mp4;base64,TVA0"');
		// Controls, playsinline and preload are the report's markup and must survive untouched.
		expect(output).toContain('controls playsinline preload="metadata"');
	});

	it("rewrites a bundled track's audio src and source alternatives, leaving links for the viewer", () => {
		const html = [
			'<audio controls preload="metadata"><source src="audio/A.mp3" type="audio/mpeg"></audio>',
			'<audio controls src="./audio/tone.wav"></audio>',
			'<a href="audio/A.mp3" download>Download A</a>',
		].join("");
		const output = composeArtifactDocument(html, [
			{ name: "audio/A.mp3", mime: "audio/mpeg", dataUrl: "data:audio/mpeg;base64,SUQz" },
			{ name: "audio/tone.wav", mime: "audio/wav", dataUrl: "data:audio/wav;base64,UklG" },
		]);

		expect(output).toContain('<source src="data:audio/mpeg;base64,SUQz" type="audio/mpeg">');
		expect(output).toContain('<audio controls src="data:audio/wav;base64,UklG">');
		// The href stays a relative path: the click is routed to the viewer, which saves the asset.
		expect(output).toContain('<a href="audio/A.mp3" download>');
		expect(output).toContain("dev3-artifact-save-asset");
	});

	it("reports trusted input inside the frame to the viewer, at most once a second", () => {
		const output = composeArtifactDocument("<p></p>", []);
		const script = /<script data-dev3-artifact-input>([\s\S]*?)<\/script>/.exec(output)![1];
		const send = vi.fn();
		(window as unknown as { __dev3ArtifactChannel: unknown }).__dev3ArtifactChannel = { send };
		const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
		const listeners: Array<[string, EventListener]> = [];
		const add = vi.spyOn(window, "addEventListener").mockImplementation((type: string, fn: EventListenerOrEventListenerObject) => {
			listeners.push([type, fn as EventListener]);
		});
		try {
			new Function(script)();
			const fire = (type: string, isTrusted = true) => {
				for (const [t, fn] of listeners) if (t === type) fn({ type, isTrusted, screenX: 1, screenY: 1 } as unknown as Event);
			};
			fire("wheel", false); // a script's synthetic event is not the user
			expect(send).not.toHaveBeenCalled();
			fire("wheel");
			fire("keydown"); // same second: throttled
			now.mockReturnValue(11_000);
			fire("pointermove");
			now.mockReturnValue(12_000);
			fire("pointermove"); // cursor did not move: content scrolled under it
			expect(send.mock.calls).toEqual([[{ type: "dev3-artifact-input" }], [{ type: "dev3-artifact-input" }]]);
		} finally {
			add.mockRestore();
			now.mockRestore();
		}
	});

	it("hands the viewer an Escape pressed inside the frame, unless the report used it", async () => {
		const script = /<script data-dev3-artifact-escape>([\s\S]*?)<\/script>/.exec(composeArtifactDocument("<p></p>", []))![1];
		const send = vi.fn();
		(window as unknown as { __dev3ArtifactChannel: unknown }).__dev3ArtifactChannel = { send };
		let listener: (event: unknown) => void = () => {};
		const add = vi.spyOn(window, "addEventListener").mockImplementation((_type: string, fn: EventListenerOrEventListenerObject) => {
			listener = fn as never;
		});
		new Function(script)();
		add.mockRestore();
		const press = async (event: Record<string, unknown>) => {
			const pressed = { key: "Escape", isTrusted: true, defaultPrevented: false, ...event };
			listener(pressed);
			if (event.usedLater) pressed.defaultPrevented = true; // a report's own listener, registered after ours
			await new Promise((resolve) => setTimeout(resolve, 0));
		};

		await press({ key: "a" });
		await press({ isTrusted: false });
		await press({ defaultPrevented: true });
		await press({ usedLater: true });
		document.body.innerHTML = "<dialog open></dialog>";
		await press({});
		document.body.innerHTML = "";
		expect(send).not.toHaveBeenCalled();
		await press({});
		expect(send.mock.calls).toEqual([[{ type: "dev3-artifact-escape" }]]);
	});

	it("routes a click on a link to a bundled file to the viewer and heals audio built at runtime", async () => {
		const output = composeArtifactDocument("<p></p>", [
			{ name: "audio/A.mp3", mime: "audio/mpeg", dataUrl: "data:audio/mpeg;base64,SUQz" },
		]);
		const script = /<script data-dev3-artifact-assets>([\s\S]*?)<\/script>/.exec(output)![1];
		const send = vi.fn();
		(window as unknown as { __dev3ArtifactChannel: unknown }).__dev3ArtifactChannel = { send };
		new Function(script)();

		document.body.innerHTML = '<a id="named" href="./audio/A.mp3" download="Take A.mp3">A</a><a id="plain" href="audio/A.mp3">A</a><a id="other" href="https://example.com/x.mp3">x</a>';
		document.getElementById("named")!.click();
		document.getElementById("plain")!.click();
		const external = new MouseEvent("click", { bubbles: true, cancelable: true });
		document.getElementById("other")!.dispatchEvent(external);
		expect(send.mock.calls.map((call) => call[0])).toEqual([
			{ type: "dev3-artifact-save-asset", name: "audio/A.mp3", fileName: "Take A.mp3" },
			{ type: "dev3-artifact-save-asset", name: "audio/A.mp3", fileName: "A.mp3" },
		]);
		expect(external.defaultPrevented).toBe(false);

		const audio = document.createElement("audio");
		audio.setAttribute("src", "audio/A.mp3");
		document.body.appendChild(audio);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(audio.getAttribute("src")).toBe("data:audio/mpeg;base64,SUQz");
	});

	it("carries the blob retry for an engine that refuses a data: URL clip", () => {
		const output = composeArtifactDocument('<video src="clip.mp4"></video>', [
			{ name: "clip.mp4", mime: "video/mp4", dataUrl: "data:video/mp4;base64,TVA0" },
		]);

		expect(output).toContain("dev3MediaBlob");
		expect(output).toContain("data:(?:video|audio)");
		expect(output).toContain("tagName==='AUDIO'");
		expect(output).toContain("URL.createObjectURL");
		// The retry is driven by the element's own error event, so a working engine never runs it.
		expect(output).toContain("document.addEventListener('error'");
	});

	it("escapes a closing script tag smuggled through an asset name", () => {
		const output = composeArtifactDocument("<html><head></head><body></body></html>", [
			{ name: "</script><script>alert(1)</script>.png", mime: "image/png", dataUrl: "data:image/png;base64,QQ==" },
		]);

		expect(output).not.toContain("</script><script>alert(1)");
		expect(output).toContain("\\u003c/script>");
	});

	it("injects the find bridge into bare-fragment artifacts too", () => {
		const output = composeArtifactDocument("<p>no html wrapper</p>", []);
		expect(output).toContain("data-dev3-artifact-find");
		expect(output).toContain("no html wrapper");
	});

	// The bridge's own behaviour is covered in artifactBridge.test.ts — here we only
	// assert it reaches the document with the capability the viewer asked for.
	it("injects the agent bridge carrying the requested capability flag", () => {
		const enabled = composeArtifactDocument("<p>report</p>", [], undefined, true);
		expect(enabled).toContain("data-dev3-artifact-bridge");
		expect(enabled).toContain('"canSend":true');

		expect(composeArtifactDocument("<p>report</p>", [], undefined, false)).toContain('"canSend":false');
		// Callers that pass no flag get the inert bridge, never a live one.
		expect(composeArtifactDocument("<p>report</p>", [])).toContain('"canSend":false');
	});

	it("stamps light on <html> so saved dark-default reports paint light before onLoad", () => {
		const wrapped = composeArtifactDocument("<html><head></head><body></body></html>", []);
		expect(wrapped).toMatch(/<html[^>]*data-theme="light"/);
		const fragment = composeArtifactDocument("<p>report</p>", []);
		expect(fragment).toMatch(/<html[^>]*data-theme="light"/);
		const existing = composeArtifactDocument('<html data-theme="dark"><head></head><body></body></html>', []);
		expect(existing).toMatch(/<html[^>]*data-theme="light"/);
		expect(existing).not.toMatch(/data-theme="dark"/);
		expect(composeArtifactDocument("<p>report</p>", [], undefined, false, "dark")).toMatch(/<html[^>]*data-theme="dark"/);
	});
});
