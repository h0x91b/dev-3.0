import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const templateDir = resolve(import.meta.dirname, "../../../assets/artifact-template");
const browser = [
	process.env.CHROME_BIN,
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
].find((candidate): candidate is string => Boolean(candidate && existsSync(candidate)));
const tempDir = mkdtempSync(join(tmpdir(), "dev3-artifact-file-protocol-"));

afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

/**
 * The browser needs the user's real HOME, and that is the whole reason this test
 * used to be flaky. test-setup redirects HOME into a per-run sandbox to isolate
 * worktrees, which leaves the browser with no profile — and a cold profile was
 * measured never finishing (>50s, with or without keychain and first-run flags)
 * where the warm one returns in 0.6s. Measured side by side in one test process:
 * sandbox HOME timed out at 20s, real HOME answered in 616ms.
 *
 * `userInfo().homedir` reads the passwd entry rather than $HOME, so it survives
 * the sandboxing. Only this spawn sees it; the test's own writes stay in tmpdir.
 *
 * `killSignal: "SIGKILL"` is load-bearing too: under the default SIGTERM the
 * browser's process tree holds the stdout pipe open while it shuts down, and
 * `execFileSync` was measured overshooting a 300ms budget by 1.7s — an overshoot
 * that scales with load and would turn the retry below into a hang.
 */
const BROWSER_TIMEOUTS_MS = [20_000, 40_000];

function dumpDom(url: string): string {
	let lastError: unknown;
	for (const timeout of BROWSER_TIMEOUTS_MS) {
		try {
			return execFileSync(
				browser!,
				[
					"--headless",
					"--disable-gpu",
					"--disable-background-networking",
					"--force-prefers-reduced-motion=reduce",
					"--no-first-run",
					"--no-sandbox",
					"--host-resolver-rules=MAP cdnjs.cloudflare.com ~NOTFOUND",
					"--virtual-time-budget=1000",
					"--dump-dom",
					url,
				],
				{
					encoding: "utf8",
					timeout,
					killSignal: "SIGKILL",
					stdio: ["ignore", "pipe", "ignore"],
					env: { ...process.env, HOME: userInfo().homedir },
				},
			);
		} catch (err) {
			lastError = err;
		}
	}
	throw lastError;
}

describe.skipIf(!browser)("artifact starter through file://", () => {
	it("loads sibling CSS and classic scripts in a real browser", () => {
		for (const name of ["app.css", "app.js", "report.js", "dev3-icon.png"]) {
			copyFileSync(join(templateDir, name), join(tempDir, name));
		}
		const html = readFileSync(join(templateDir, "index.html"), "utf8")
			.replace(/\s*<link data-dev3-vendor=[^>]*>/g, "")
			.replace(/\s*<script data-dev3-vendor=[^>]*><\/script>/g, "")
			.replace(
				'<link rel="stylesheet" href="app.css" data-dev3-artifact-shell>',
				'<style>.choices__item--choice.is-selected { background-color: #f2f2f2; }</style><link rel="stylesheet" href="app.css" data-dev3-artifact-shell>',
			)
			.replace(
				"</body>",
				`<div id="choice-state-fixture" class="choices__list--dropdown" style="position:absolute;left:-9999px">
					<div id="choice-selected" class="choices__item choices__item--choice is-selected" aria-selected="false">Experiment</div>
					<div id="choice-highlighted" class="choices__item choices__item--choice is-highlighted" aria-selected="true">Decision</div>
				</div><script>
					document.documentElement.dataset.theme = "dark";
					document.body.dataset.fileProtocol = location.protocol;
					document.body.dataset.cssLoaded = Boolean(getComputedStyle(document.documentElement).getPropertyValue("--dev3-accent").trim());
					document.documentElement.style.scrollBehavior = "auto";
					function parseColor(value) {
						const channels = value.match(/[\\d.]+/g).map(Number);
						return { r: channels[0], g: channels[1], b: channels[2], a: channels[3] == null ? 1 : channels[3] };
					}
					function composite(front, back) {
						return {
							r: front.r * front.a + back.r * (1 - front.a),
							g: front.g * front.a + back.g * (1 - front.a),
							b: front.b * front.a + back.b * (1 - front.a),
							a: 1,
						};
					}
					function effectiveBackground(element) {
						const layers = [];
						for (let node = element; node instanceof Element; node = node.parentElement) {
							const color = parseColor(getComputedStyle(node).backgroundColor);
							if (color.a > 0) layers.push(color);
							if (color.a >= .999) break;
						}
						let result = { r: 255, g: 255, b: 255, a: 1 };
						for (let index = layers.length - 1; index >= 0; index -= 1) result = composite(layers[index], result);
						return result;
					}
					function luminance(color) {
						const channels = [color.r, color.g, color.b].map((value) => {
							const channel = value / 255;
							return channel <= .04045 ? channel / 12.92 : Math.pow((channel + .055) / 1.055, 2.4);
						});
						return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
					}
					function contrast(element) {
						const text = luminance(parseColor(getComputedStyle(element).color));
						const background = luminance(effectiveBackground(element));
						return (Math.max(text, background) + .05) / (Math.min(text, background) + .05);
					}
					document.body.dataset.choiceSelectedSafe = contrast(document.getElementById("choice-selected")) >= 4.5;
					document.body.dataset.choiceHighlightedSafe = contrast(document.getElementById("choice-highlighted")) >= 4.5;
					document.documentElement.dataset.theme = "light";
					document.body.dataset.choiceSelectedLightSafe = contrast(document.getElementById("choice-selected")) >= 4.5;
					document.body.dataset.choiceHighlightedLightSafe = contrast(document.getElementById("choice-highlighted")) >= 4.5;
					document.documentElement.dataset.theme = "dark";
					Element.prototype.scrollIntoView = () => {};
					const chartsLink = document.querySelector('.section-nav a[href="#charts"]');
					chartsLink.click();
					document.body.dataset.navCurrent = chartsLink.getAttribute("aria-current") || "";
					document.body.dataset.navFocus = document.activeElement.textContent.trim();
					document.body.dataset.navHash = location.hash;
				</script></body>`,
			);
		const htmlPath = join(tempDir, "index.html");
		writeFileSync(htmlPath, html);

		const output = dumpDom(pathToFileURL(htmlPath).href);

		expect(output).toContain('data-file-protocol="file:"');
		expect(output).toContain('data-css-loaded="true"');
		expect(output).toContain('data-nav-current="location"');
		expect(output).toContain('data-nav-focus="Delivery velocity"');
		expect(output).toContain('data-nav-hash="#charts"');
		expect(output).toContain('data-choice-selected-safe="true"');
		expect(output).toContain('data-choice-highlighted-safe="true"');
		expect(output).toContain('data-choice-selected-light-safe="true"');
		expect(output).toContain('data-choice-highlighted-light-safe="true"');
		expect(output).toContain("Artifact workspace");
		// Must outlast every browser attempt above, or vitest kills the retry.
	}, BROWSER_TIMEOUTS_MS.reduce((sum, ms) => sum + ms, 10_000));

	it("keeps hidden table parts hidden in the stacked layout, across resizes and toggles", () => {
		copyFileSync(join(templateDir, "app.css"), join(tempDir, "app.css"));
		const table = `<table><thead><tr><th>Name</th><th>Value</th></tr></thead>
			<tbody><tr><td>A</td><td>1</td></tr><tr id="row" hidden><td>B</td><td>2</td></tr>
			<tr><td>C</td><td id="cell" hidden>3</td></tr></tbody>
			<tbody id="group" hidden><tr><td>D</td><td>4</td></tr></tbody></table>`;
		// The frame is the viewport, so resizing it re-runs the real container query.
		// `narrow` keeps the frame wide and shrinks only the panel around the table.
		const page = `<!doctype html><link rel="stylesheet" href="app.css"><main class="app"><section class="card table-card">${table}</section></main>`;
		const pagePath = join(tempDir, "hidden-rows.html");
		writeFileSync(
			pagePath,
			`<!doctype html><iframe id="frame" style="border:0;height:820px"></iframe><pre id="result"></pre>
			<script>
				const frame = document.getElementById("frame");
				frame.onload = () => {
					const doc = frame.contentDocument;
					const part = (id) => {
						const element = doc.getElementById(id);
						return frame.contentWindow.getComputedStyle(element).display + ":" + (element.offsetHeight > 0);
					};
					const measure = (width, panel, hidden) => {
						frame.style.width = width + "px";
						doc.querySelector(".table-card").style.width = panel;
						for (const id of ["row", "cell", "group"]) doc.getElementById(id).hidden = hidden;
						const rows = [...doc.querySelectorAll("tbody tr")].filter((row) => row.offsetHeight > 0).length;
						return [part("row"), part("cell"), part("group"), rows].join(" ");
					};
					document.getElementById("result").textContent = JSON.stringify({
						wide: measure(1280, "", true),
						stacked: measure(375, "", true),
						stackedShown: measure(375, "", false),
						stackedHiddenAgain: measure(375, "", true),
						wideAgain: measure(1280, "", true),
						wideShown: measure(1280, "", false),
						narrow: measure(1280, "360px", true),
						narrowShown: measure(1280, "360px", false),
					});
				};
				frame.srcdoc = ${JSON.stringify(page).replace(/</g, "\\u003c")};
			</script>`,
		);

		const result = JSON.parse(dumpDom(pathToFileURL(pagePath).href).match(/<pre id="result">(.*?)<\/pre>/)![1]);

		const hidden = "none:false none:false none:false 2";
		const stackedShown = "grid:true block:true block:true 4";
		expect(result).toEqual({
			wide: hidden,
			stacked: hidden,
			stackedShown,
			stackedHiddenAgain: hidden,
			wideAgain: hidden,
			wideShown: "table-row:true table-cell:true table-row-group:true 4",
			narrow: hidden,
			narrowShown: stackedShown,
		});
	}, 65_000);
});
