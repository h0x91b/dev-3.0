import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { SharedArtifact } from "../../shared/types";
import { MAX_SHARED_ARTIFACT_MEDIA_BYTES } from "../../shared/types";
import { TINY_MP4, TINY_WEBM } from "./fixtures/tiny-clips";
import { TINY_MP3, TINY_WAV } from "./fixtures/tiny-audio";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/shared-artifacts`);

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
	OPS_DIR: `${TEST_HOME}/ops`,
}));

const linkState = vi.hoisted(() => ({ error: null as NodeJS.ErrnoException | null }));
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	const linkSync: typeof fs.linkSync = (existing, target) => {
		if (linkState.error) throw linkState.error;
		return fs.linkSync(existing, target);
	};
	return { ...fs, default: { ...fs, linkSync }, linkSync };
});

const SRC_DIR = mkdtempSync(join(tmpdir(), "dev3-artifact-src-"));

import {
	SharedArtifactError,
	injectArtifactThemeContract,
	loadSharedArtifactContent,
	loadSharedArtifactDownload,
	saveSharedArtifact,
	sharedArtifactDownloadKind,
	sharedArtifactHtmlPath,
	sharedArtifactLinkScope,
} from "../shared-artifacts";
import { mintFileLink, resolveFileLinkPath } from "../file-links";

afterAll(() => {
	rmSync(TEST_HOME, { recursive: true, force: true });
	rmSync(SRC_DIR, { recursive: true, force: true });
});

function artifact(id: string): SharedArtifact {
	return {
		id,
		kind: "html",
		title: id,
		name: `${id}.html`,
		storedPath: `${TEST_HOME}/${id}/${id}.html`,
		originalPath: `/src/${id}.html`,
		bytes: 1,
		createdAt: 1,
		assets: [],
	};
}

describe("injectArtifactThemeContract", () => {
	// The contract lands after the page's own <style>, so only zero specificity lets
	// a free-form page's html/body rules win over the dev3 fallback.
	it("keeps every injected selector at zero specificity", () => {
		const injected = injectArtifactThemeContract("<html><head><style>html{background:#fdf6e3}</style></head><body></body></html>");
		const css = injected.slice(injected.indexOf("<style data-dev3-artifact-shell>"), injected.indexOf("</style>", injected.indexOf("data-dev3-artifact-shell")));
		const selectors = css.replace(/^<style[^>]*>/, "").replace(/@media\([^)]*\)\{/g, "").split("}").map((rule) => rule.split("{")[0].trim()).filter(Boolean);
		expect(selectors.length).toBeGreaterThan(5);
		for (const selector of selectors) expect(selector).toMatch(/^:where\(.*\)$/);
	});

	it("injects the stable dark/light token contract exactly once", () => {
		const source = "<!doctype html><html><head><title>X</title></head><body><main>Hi</main></body></html>";
		const once = injectArtifactThemeContract(source);
		const twice = injectArtifactThemeContract(once);
		expect(once).toContain("data-dev3-artifact-shell");
		expect(once).toContain("--dev3-surface-base");
		expect(once).toContain("prefers-color-scheme:dark");
		expect(twice).toBe(once);
	});

	it("treats only a real shell tag as already themed, not a mention of it in the text", () => {
		const mention = "<html><head></head><body><pre>&lt;style data-dev3-artifact-shell&gt;</pre></body></html>";
		expect(injectArtifactThemeContract(mention)).toContain("--dev3-surface-base");
		const template = '<html><head><link rel="stylesheet" href="app.css" data-dev3-artifact-shell></head><body></body></html>';
		expect(injectArtifactThemeContract(template)).toBe(template);
	});
});

describe("saveSharedArtifact", () => {
	beforeEach(() => rmSync(TEST_HOME, { recursive: true, force: true }));

	it("stamps the grouping key from the resolved title, the slug, or --new", () => {
		const html = join(SRC_DIR, "keyed.html");
		writeFileSync(html, "<!doctype html><h1>Keyed</h1>");

		expect(saveSharedArtifact({ path: "/my/project" }, html, [], "  Weekly   Report ").groupKey).toBe("title:weekly report");
		// No --title: the key falls back to the HTML basename, exactly like the title.
		expect(saveSharedArtifact({ path: "/my/project" }, html, []).groupKey).toBe("title:keyed");
		expect(saveSharedArtifact({ path: "/my/project" }, html, [], "Anything", { artifactId: "Weekly" }).groupKey).toBe("id:weekly");
		const forced = saveSharedArtifact({ path: "/my/project" }, html, [], "Weekly Report", { forceNew: true });
		expect(forced.groupKey).toBe(`new:${forced.id}`);
		expect(forced.version).toBe(1);
	});

	it("keeps one directory per publish, so versioning never reshapes storage", () => {
		const html = join(SRC_DIR, "twice.html");
		writeFileSync(html, "<!doctype html><h1>Twice</h1>");
		const first = saveSharedArtifact({ path: "/my/project" }, html, [], "Same title");
		const second = saveSharedArtifact({ path: "/my/project" }, html, [], "Same title");
		expect(first.groupKey).toBe(second.groupKey);
		expect(dirname(first.storedPath)).not.toBe(dirname(second.storedPath));
		expect(existsSync(first.storedPath)).toBe(true);
		expect(existsSync(second.storedPath)).toBe(true);
	});

	it("copies HTML and local assets into one portable bundle", () => {
		const html = join(SRC_DIR, "report.html");
		const image = join(SRC_DIR, "chart.png");
		const css = join(SRC_DIR, "app.css");
		const script = join(SRC_DIR, "app.js");
		writeFileSync(html, '<!doctype html><link rel="stylesheet" href="app.css"><img src="chart.png"><script src="app.js"></script>');
		writeFileSync(image, "PNGDATA");
		writeFileSync(css, "body { color: red; }");
		writeFileSync(script, "document.body.dataset.ready = 'true';");

		const saved = saveSharedArtifact({ path: "/my/project" }, html, [css, script, image], "Quarterly report");

		expect(saved.title).toBe("Quarterly report");
		expect(saved.isUnread).toBe(true);
		expect(saved.name).toBe("report.html");
		expect(saved.assets.map((item) => [item.name, item.mime])).toEqual([
			["app.css", "text/css"],
			["app.js", "text/javascript"],
			["chart.png", "image/png"],
		]);
		expect(dirname(saved.assets[0].storedPath)).toBe(dirname(saved.storedPath));
		expect(readFileSync(saved.storedPath, "utf8")).toContain("data-dev3-artifact-shell");
		expect(readFileSync(saved.assets[0].storedPath, "utf8")).toBe("body { color: red; }");
		expect(readFileSync(saved.assets[1].storedPath, "utf8")).toContain("dataset.ready");
		expect(readFileSync(saved.assets[2].storedPath, "utf8")).toBe("PNGDATA");
		// The download ZIP is built on demand, never stored next to the assets it would repeat.
		expect(saved.bundlePath).toBeUndefined();
		expect(readdirSync(dirname(saved.storedPath)).some((name) => name.endsWith(".zip"))).toBe(false);
	});

	it("keeps a no-image artifact as directly downloadable HTML", () => {
		const html = join(SRC_DIR, "standalone.html");
		writeFileSync(html, "<!doctype html><p>Standalone</p>");
		const saved = saveSharedArtifact({ path: "/my/project" }, html, []);
		expect(saved.assets).toEqual([]);
		expect(saved.bundlePath).toBeUndefined();
		expect(existsSync(saved.storedPath)).toBe(true);
		const content = loadSharedArtifactContent(saved);
		expect(content.html).toContain("Standalone");
		expect(content.assets).toEqual([]);
		const download = loadSharedArtifactDownload(saved);
		expect(download.fileName).toBe("standalone.html");
		expect(download.mime).toBe("text/html");
	});

	it("names the download from the title, sanitizing separators and illegal characters", () => {
		const html = join(SRC_DIR, "index.html");
		const image = join(SRC_DIR, "pic.png");
		writeFileSync(html, '<!doctype html><img src="pic.png">');
		writeFileSync(image, "PNGDATA");
		const saved = saveSharedArtifact({ path: "/my/project" }, html, [image], 'Q4 Revenue / "Draft"');
		expect(loadSharedArtifactDownload(saved).fileName).toBe("Q4 Revenue Draft.html");
	});

	it("falls back to the HTML basename when the title yields no usable stem", () => {
		const html = join(SRC_DIR, "index.html");
		writeFileSync(html, "<!doctype html><p>Hi</p>");
		const saved = { ...saveSharedArtifact({ path: "/my/project" }, html, []), title: "///" };
		expect(loadSharedArtifactDownload(saved).fileName).toBe("index.html");
	});

	it("loads copied images as data URLs and downloads the page as one HTML", () => {
		const html = join(SRC_DIR, "bundle.html");
		const image = join(SRC_DIR, "bundle.png");
		writeFileSync(html, '<!doctype html><img src="bundle.png">');
		writeFileSync(image, "PNGDATA");
		const saved = saveSharedArtifact({ path: "/my/project" }, html, [image]);
		const content = loadSharedArtifactContent(saved);
		expect(content.assets).toEqual([
			expect.objectContaining({ name: "bundle.png", dataUrl: expect.stringMatching(/^data:image\/png;base64,/) }),
		]);
		const download = loadSharedArtifactDownload(saved);
		expect(download.fileName).toBe("bundle.html");
		expect(download.mime).toBe("text/html");
		expect(Buffer.from(download.base64, "base64").toString("utf8")).toContain(`src="data:image/png;base64,${Buffer.from("PNGDATA").toString("base64")}"`);
	});

	it("labels text asset data URLs as UTF-8", () => {
		const html = join(SRC_DIR, "localized.html");
		const css = join(SRC_DIR, "localized.css");
		const script = join(SRC_DIR, "localized.js");
		writeFileSync(html, '<!doctype html><link rel="stylesheet" href="localized.css"><script src="localized.js"></script>');
		writeFileSync(css, '.label::before { content: "Hello ✓ 🌍"; }');
		writeFileSync(script, 'document.body.textContent = "Hello ✓ 🌍";');

		const payload = loadSharedArtifactContent(saveSharedArtifact({ path: "/my/project" }, html, [css, script]));
		const stylesheet = payload.assets.find((asset) => asset.name === "localized.css");
		const javascript = payload.assets.find((asset) => asset.name === "localized.js");

		expect(stylesheet?.dataUrl).toMatch(/^data:text\/css;charset=utf-8;base64,/);
		expect(javascript?.dataUrl).toMatch(/^data:text\/javascript;charset=utf-8;base64,/);
		expect(Buffer.from(stylesheet?.dataUrl.split(",", 2)[1] ?? "", "base64").toString("utf8")).toContain("Hello ✓ 🌍");
		expect(Buffer.from(javascript?.dataUrl.split(",", 2)[1] ?? "", "base64").toString("utf8")).toContain("Hello ✓ 🌍");
	});

	it("preserves nested paths so extracted ZIP references remain portable", () => {
		const html = join(SRC_DIR, "dupes.html");
		const aDir = join(SRC_DIR, "a");
		const bDir = join(SRC_DIR, "b");
		mkdirSync(aDir, { recursive: true });
		mkdirSync(bDir, { recursive: true });
		writeFileSync(html, "<!doctype html>");
		writeFileSync(join(aDir, "same.png"), "A");
		writeFileSync(join(bDir, "same.png"), "B");
		const saved = saveSharedArtifact({ path: "/my/project" }, html, [join(aDir, "same.png"), join(bDir, "same.png")]);
		expect(saved.assets.map((asset) => asset.name)).toEqual(["a/same.png", "b/same.png"]);
		expect(saved.assets.every((asset) => existsSync(asset.storedPath))).toBe(true);
		expect(sharedArtifactDownloadKind(saved)).toBe("zip");
		const zip = Buffer.from(loadSharedArtifactDownload(saved).base64, "base64");
		expect(zip.includes(Buffer.from("a/same.png"))).toBe(true);
		expect(zip.includes(Buffer.from("b/same.png"))).toBe(true);
	});

	it("rewrites local URLs inside copied stylesheets for sandbox rendering", () => {
		const root = join(SRC_DIR, "css-assets");
		const styles = join(root, "styles");
		const images = join(root, "images");
		mkdirSync(styles, { recursive: true });
		mkdirSync(images, { recursive: true });
		const html = join(root, "index.html");
		const css = join(styles, "app.css");
		const image = join(images, "background.png");
		writeFileSync(html, '<!doctype html><link rel="stylesheet" href="styles/app.css">');
		writeFileSync(css, '.hero { background-image: url("../images/background.png"); }');
		writeFileSync(image, "PNGDATA");

		const saved = saveSharedArtifact({ path: "/my/project" }, html, [css, image]);
		const payload = loadSharedArtifactContent(saved);
		const stylesheet = payload.assets.find((asset) => asset.name === "styles/app.css");
		const encoded = stylesheet?.dataUrl.split(",", 2)[1] ?? "";
		const renderedCss = Buffer.from(encoded, "base64").toString("utf8");

		expect(renderedCss).toContain("data:image/png;base64,");
		expect(renderedCss).not.toContain("../images/background.png");
	});

	it("rewrites nested CSS imports and their local URLs for sandbox rendering", () => {
		const root = join(SRC_DIR, "css-imports");
		const styles = join(root, "styles");
		const images = join(root, "images");
		mkdirSync(styles, { recursive: true });
		mkdirSync(images, { recursive: true });
		const html = join(root, "index.html");
		const appCss = join(styles, "app.css");
		const themeCss = join(styles, "theme.css");
		const image = join(images, "texture.png");
		writeFileSync(html, '<!doctype html><link rel="stylesheet" href="styles/app.css">');
		writeFileSync(appCss, '@import "./theme.css" screen;');
		writeFileSync(themeCss, '.card { background: url("../images/texture.png"); }');
		writeFileSync(image, "PNGDATA");

		const saved = saveSharedArtifact({ path: "/my/project" }, html, [appCss, themeCss, image]);
		const payload = loadSharedArtifactContent(saved);
		const stylesheet = payload.assets.find((asset) => asset.name === "styles/app.css");
		const renderedCss = Buffer.from(stylesheet?.dataUrl.split(",", 2)[1] ?? "", "base64").toString("utf8");
		const importedDataUrl = renderedCss.match(/@import "(data:text\/css;charset=utf-8;base64,[^"]+)"/)?.[1];
		const importedCss = Buffer.from(importedDataUrl?.split(",", 2)[1] ?? "", "base64").toString("utf8");

		expect(renderedCss).not.toContain("./theme.css");
		expect(importedCss).toContain("data:image/png;base64,");
		expect(importedCss).not.toContain("../images/texture.png");
	});

	it("renders Markdown into a stored HTML page where raw HTML and unsafe links stay inert", () => {
		const md = join(SRC_DIR, "daily.md");
		writeFileSync(md, [
			"# Daily <report>",
			"",
			"<script>window.ran = true</script>",
			"",
			"| Task | State |",
			"|---|---|",
			"| 1991 | done |",
			"",
			"[docs](https://dev3.h0x91b.com) [bad](javascript:alert(1)) ![shot](shots/a.png)",
		].join("\n"));

		const saved = saveSharedArtifact({ path: "/my/project" }, md, []);
		const stored = readFileSync(saved.storedPath, "utf8");

		expect(saved).toMatchObject({ kind: "html", name: "daily.html", title: "daily", originalPath: md, isUnread: true, assets: [] });
		expect(saved.bundlePath).toBeUndefined();
		expect(basename(saved.storedPath)).toBe("daily.html");
		expect(stored).toContain("data-dev3-artifact-shell");
		expect(stored).toContain('<h1 id="daily-report">Daily &lt;report&gt;</h1>');
		expect(stored).toContain("<td>1991</td>");
		expect(stored).toContain('<a href="https://dev3.h0x91b.com" target="_blank" rel="noopener">docs</a>');
		expect(stored).toContain("&lt;script&gt;window.ran = true&lt;/script&gt;");
		expect(stored).not.toContain("<script>window.ran");
		expect(stored).not.toContain("javascript:");
		expect(stored).not.toContain("shots/a.png");
		expect(loadSharedArtifactContent(saved).html).toBe(stored);
	});

	it("lays Markdown tables and code out as keyboard-scrollable wide blocks, keeping column alignment", () => {
		const md = join(SRC_DIR, "layout.md");
		writeFileSync(md, [
			"Mentions `data-dev3-artifact-shell` in prose.",
			"",
			"| Metric | Value |",
			"|---|--:|",
			"| cost | $1 |",
			"",
			"```ts",
			"const a = 1 < 2;",
			"```",
		].join("\n"));

		const stored = readFileSync(saveSharedArtifact({ path: "/my/project" }, md, []).storedPath, "utf8");

		expect(stored).toContain("<style data-dev3-artifact-shell>");
		expect(stored).toContain("<style data-dev3-text-artifact>");
		expect(stored).toMatch(/<div class="dev3-wide dev3-table" role="region" aria-label="Table" tabindex="0"><table>[\s\S]*<\/table>\n<\/div>/);
		expect(stored).toContain('<td align="right">$1</td>');
		expect(stored).toContain('<pre class="dev3-wide" tabindex="0"><code class="language-ts"><span class="dev3-line">const a = 1 &lt; 2;\n</span></code></pre>');
	});

	it("gives headings GitHub-style ids so in-page links land on them", () => {
		const md = join(SRC_DIR, "anchors.md");
		writeFileSync(md, ["[Jump](#plan--risks)", "", "## Plan & **risks**", "", "## Plan & risks", "", "## Шаг 1: план"].join("\n"));

		const stored = readFileSync(saveSharedArtifact({ path: "/my/project" }, md, []).storedPath, "utf8");

		expect(stored).toContain('<a href="#plan--risks">Jump</a>');
		expect(stored).toContain('<h2 id="plan--risks">Plan &amp; <strong>risks</strong></h2>');
		expect(stored).toContain('<h2 id="plan--risks-1">Plan &amp; risks</h2>');
		expect(stored).toContain('<h2 id="шаг-1-план">Шаг 1: план</h2>');
	});

	it("keeps a plain-text file verbatim and escaped, titled by --title", () => {
		const txt = join(SRC_DIR, "notes.txt");
		writeFileSync(txt, "Line 1\n  indented <b>not bold</b> & more\n");
		const saved = saveSharedArtifact({ path: "/my/project" }, txt, [], "Night notes");
		const stored = readFileSync(saved.storedPath, "utf8");
		expect(saved.title).toBe("Night notes");
		expect(saved.name).toBe("notes.html");
		expect(stored).toContain("<title>Night notes</title>");
		expect(stored).toContain('<pre class="dev3-plain">Line 1\n  indented &lt;b&gt;not bold&lt;/b&gt; &amp; more\n</pre>');
	});

	it("refuses assets beside a text artifact and any other source type", () => {
		const md = join(SRC_DIR, "with-assets.md");
		const image = join(SRC_DIR, "with-assets.png");
		const pdf = join(SRC_DIR, "report.pdf");
		writeFileSync(md, "# Hi");
		writeFileSync(image, "PNGDATA");
		writeFileSync(pdf, "%PDF");
		expect(() => saveSharedArtifact({ path: "/my/project" }, md, [image])).toThrow(/takes no --assets/);
		expect(() => saveSharedArtifact({ path: "/my/project" }, pdf, [])).toThrow(/\.html, \.md or \.txt/);
	});

	it("rejects assets outside the HTML directory instead of creating a broken bundle", () => {
		const htmlDir = join(SRC_DIR, "contained");
		mkdirSync(htmlDir, { recursive: true });
		const html = join(htmlDir, "report.html");
		const image = join(SRC_DIR, "outside.png");
		writeFileSync(html, '<!doctype html><img src="../outside.png">');
		writeFileSync(image, "PNGDATA");
		expect(() => saveSharedArtifact({ path: "/my/project" }, html, [image])).toThrow(/inside the HTML directory/);
	});
});

describe("stored artifact read boundary", () => {
	it("rejects traversal-shaped records supplied by the renderer", () => {
		const forged = {
			...artifact("forged"),
			storedPath: `${TEST_HOME}/worktrees/x/shared-artifacts/id/../../../../secret.txt`,
		};
		expect(() => loadSharedArtifactContent(forged)).toThrow(SharedArtifactError);
		expect(() => loadSharedArtifactDownload(forged)).toThrow(SharedArtifactError);
		expect(() => sharedArtifactHtmlPath(forged)).toThrow(SharedArtifactError);
	});

	it("returns the stored HTML path for the OS browser, and refuses a vanished file", () => {
		const html = join(SRC_DIR, "browser.html");
		writeFileSync(html, "<!doctype html><html><body>Hi</body></html>", "utf8");
		const saved = saveSharedArtifact({ path: "/tmp/proj" }, html, []);
		expect(sharedArtifactHtmlPath(saved)).toBe(saved.storedPath);
		rmSync(saved.storedPath, { force: true });
		expect(() => sharedArtifactHtmlPath(saved)).toThrow(SharedArtifactError);
	});
});

describe("in-project artifact root", () => {
	it("stores under <project>/.dev3/worktrees/shared-artifacts and its validators accept both roots", () => {
		const projectDir = join(SRC_DIR, "inproj");
		mkdirSync(projectDir, { recursive: true });
		const html = join(projectDir, "r.html");
		writeFileSync(html, "<!doctype html><p>hi</p>");
		const saved = saveSharedArtifact({ path: projectDir, storageRoot: "project" }, html, []);
		expect(saved.storedPath.startsWith(`${projectDir}/.dev3/worktrees/shared-artifacts/`)).toBe(true);
		expect(sharedArtifactHtmlPath(saved)).toBe(saved.storedPath);
		expect(loadSharedArtifactContent(saved).html).toContain("hi");
		expect(sharedArtifactLinkScope(saved).kind).toBe("dir");
		const home = saveSharedArtifact({ path: projectDir }, html, []);
		expect(home.storedPath.startsWith(`${TEST_HOME}/worktrees/`)).toBe(true);
		expect(sharedArtifactHtmlPath(home)).toBe(home.storedPath);
	});

	it("still rejects a stored path outside both roots", () => {
		const saved = saveSharedArtifact({ path: "/tmp/proj" }, (() => { const p = join(SRC_DIR, "x.html"); writeFileSync(p, "<p>x</p>"); return p; })(), []);
		expect(() => sharedArtifactHtmlPath({ ...saved, storedPath: join(SRC_DIR, "worktrees", "shared-artifacts", "x.html") })).toThrow(SharedArtifactError);
	});
});

describe("sharedArtifactLinkScope", () => {
	function savedReport() {
		const dir = join(SRC_DIR, "linked");
		mkdirSync(join(dir, "img"), { recursive: true });
		writeFileSync(join(dir, "index.html"), '<!doctype html><img src="img/chart.png">');
		writeFileSync(join(dir, "img", "chart.png"), "PNGDATA");
		return saveSharedArtifact({ path: "/tmp/proj" }, join(dir, "index.html"), [join(dir, "img", "chart.png")]);
	}

	it("covers the stored folder, so the page's relative asset references resolve", () => {
		const saved = savedReport();
		const link = mintFileLink(sharedArtifactLinkScope(saved));
		const asset = resolveFileLinkPath(link.replace(/[^/]+$/, "img/chart.png"));
		expect(asset).not.toBeNull();
		expect(readFileSync(asset!, "utf8")).toBe("PNGDATA");
	});

	it("resolves a stored path spelled with .. segments, or every asset would 404", () => {
		const saved = savedReport();
		const dir = dirname(saved.storedPath);
		mkdirSync(join(dir, "x"), { recursive: true });
		const scope = sharedArtifactLinkScope({ ...saved, storedPath: `${dir}/x/../${basename(saved.storedPath)}` });
		expect(scope).toEqual({ kind: "dir", root: realpathSync(dir), entry: basename(saved.storedPath) });
	});

	it("refuses any folder that is not an artifact's own <slug>/shared-artifacts/<uuid>/ dir", () => {
		const saved = savedReport();
		const store = dirname(dirname(saved.storedPath));
		writeFileSync(join(dirname(saved.storedPath), "master.key"), "SECRET");
		expect(() => sharedArtifactLinkScope({ ...saved, storedPath: join(dirname(saved.storedPath), "master.key") })).toThrow(SharedArtifactError);
		const decoys = [join(store, "not-a-uuid"), join(dirname(saved.storedPath), "nested"), join(dirname(store), "task", "worktree", "shared-artifacts", "keys")];
		for (const dir of decoys) {
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "master.key"), "SECRET");
			expect(() => sharedArtifactLinkScope({ ...saved, storedPath: join(dir, "master.key") })).toThrow(SharedArtifactError);
		}
	});

	it("refuses a record whose stored path escapes the artifact store", () => {
		const forged = { ...artifact("forged"), storedPath: `${TEST_HOME}/worktrees/x/shared-artifacts/id/../../../../secret.txt` };
		expect(() => sharedArtifactLinkScope(forged)).toThrow(SharedArtifactError);
	});
});

/** Read the ZIP back with an independent inflater, so "it is in the bundle" means the bytes are. */
function unzipEntries(zip: Buffer): Map<string, Buffer> {
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	const entries = new Map<string, Buffer>();
	let offset = 0;
	while (offset + 30 <= zip.byteLength && view.getUint32(offset, true) === 0x04034b50) {
		const method = view.getUint16(offset + 8, true);
		const compressedSize = view.getUint32(offset + 18, true);
		const nameLength = view.getUint16(offset + 26, true);
		const extraLength = view.getUint16(offset + 28, true);
		const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
		const dataOffset = offset + 30 + nameLength + extraLength;
		const data = zip.subarray(dataOffset, dataOffset + compressedSize);
		entries.set(name, method === 8 ? Buffer.from(inflateRawSync(data)) : Buffer.from(data));
		offset = dataOffset + compressedSize;
	}
	return entries;
}

describe("bundled video assets", () => {
	beforeEach(() => rmSync(TEST_HOME, { recursive: true, force: true }));

	function clipDir(name: string): { html: string; mp4: string; webm: string; poster: string } {
		const root = join(SRC_DIR, name);
		const nested = join(root, "clips and posters");
		mkdirSync(nested, { recursive: true });
		const html = join(root, "index.html");
		const mp4 = join(nested, "tour take 1.mp4");
		const webm = join(nested, "tour take 1.webm");
		const poster = join(nested, "tour.png");
		writeFileSync(html, [
			"<!doctype html><html><head></head><body>",
			'<video controls playsinline preload="metadata" poster="clips and posters/tour.png">',
			'<source src="clips and posters/tour take 1.webm" type="video/webm">',
			'<source src="clips and posters/tour take 1.mp4" type="video/mp4">',
			"</video></body></html>",
		].join(""));
		writeFileSync(mp4, TINY_MP4);
		writeFileSync(webm, TINY_WEBM);
		writeFileSync(poster, "PNGDATA");
		return { html, mp4, webm, poster };
	}

	it("stores real MP4/WebM clips byte-exact, with their own MIME types and a nested name", () => {
		const { html, mp4, webm, poster } = clipDir("video-store");
		const saved = saveSharedArtifact({ path: "/my/project" }, html, [mp4, webm, poster], "Video report");

		expect(saved.assets.map((asset) => [asset.name, asset.mime])).toEqual([
			["clips and posters/tour take 1.mp4", "video/mp4"],
			["clips and posters/tour take 1.webm", "video/webm"],
			["clips and posters/tour.png", "image/png"],
		]);
		expect(readFileSync(saved.assets[0].storedPath).equals(TINY_MP4)).toBe(true);
		expect(readFileSync(saved.assets[1].storedPath).equals(TINY_WEBM)).toBe(true);
		expect(saved.assets[0].bytes).toBe(TINY_MP4.byteLength);
	});

	it("hands clips to the viewer as playable data URLs and keeps them in the ZIP", () => {
		const { html, mp4, webm, poster } = clipDir("video-load");
		const saved = saveSharedArtifact({ path: "/my/project" }, html, [mp4, webm, poster], "Video report");
		const content = loadSharedArtifactContent(saved);

		const clip = content.assets.find((asset) => asset.name.endsWith(".mp4"))!;
		expect(clip.mime).toBe("video/mp4");
		expect(clip.dataUrl.startsWith("data:video/mp4;base64,")).toBe(true);
		// The payload is the file itself, so what the media element decodes is what ffmpeg wrote.
		expect(Buffer.from(clip.dataUrl.split(",")[1], "base64").equals(TINY_MP4)).toBe(true);
		expect(content.assets.find((asset) => asset.name.endsWith(".webm"))!.mime).toBe("video/webm");

		const entries = unzipEntries(Buffer.from(loadSharedArtifactDownload(saved).base64, "base64"));
		expect(entries.get("clips and posters/tour take 1.mp4")!.equals(TINY_MP4)).toBe(true);
		expect(entries.get("clips and posters/tour take 1.webm")!.equals(TINY_WEBM)).toBe(true);
		expect(loadSharedArtifactDownload(saved).fileName).toBe("Video report.zip");
	});

	it("still opens and downloads an artifact after the media cleanup took one of its clips", () => {
		const { html, mp4, webm, poster } = clipDir("video-pruned");
		const saved = saveSharedArtifact({ path: "/my/project" }, html, [mp4, webm, poster], "Pruned report");
		rmSync(saved.assets[0].storedPath);

		const content = loadSharedArtifactContent(saved);
		expect(content.assets.map((asset) => asset.name)).toEqual(["clips and posters/tour take 1.webm", "clips and posters/tour.png"]);

		const entries = unzipEntries(Buffer.from(loadSharedArtifactDownload(saved).base64, "base64"));
		expect(entries.has("clips and posters/tour take 1.mp4")).toBe(false);
		expect(entries.get("clips and posters/tour take 1.webm")!.equals(TINY_WEBM)).toBe(true);
	});

	it("downloads one HTML once every clip is gone, and ignores a ZIP an older version stored", () => {
		const { html, mp4, webm, poster } = clipDir("video-legacy");
		const saved = saveSharedArtifact({ path: "/my/project" }, html, [mp4, webm], "Legacy report");
		rmSync(saved.assets[0].storedPath);
		rmSync(saved.assets[1].storedPath);
		const legacy = { ...saved, bundlePath: `${dirname(saved.storedPath)}/gone.zip`, bundleBytes: 10 };
		expect(sharedArtifactDownloadKind(legacy)).toBe("html");
		expect(loadSharedArtifactDownload(legacy).mime).toBe("text/html");
		void poster;
	});

	it("names the file and the fix when a clip or the whole set is too big", () => {
		const root = join(SRC_DIR, "video-limits");
		mkdirSync(root, { recursive: true });
		const html = join(root, "index.html");
		writeFileSync(html, "<!doctype html>");

		const huge = join(root, "huge.mp4");
		writeFileSync(huge, Buffer.alloc(MAX_SHARED_ARTIFACT_MEDIA_BYTES + 1));
		expect(() => saveSharedArtifact({ path: "/my/project" }, html, [huge])).toThrow(/huge\.mp4 is 16,777,217 bytes \(max 16 MB per clip\)/);
		expect(() => saveSharedArtifact({ path: "/my/project" }, html, [huge])).toThrow(/re-encode it at a lower bitrate/);

		// A clip stays under the per-file cap while the set blows the combined one.
		const each = Buffer.alloc(MAX_SHARED_ARTIFACT_MEDIA_BYTES - 1);
		const paths = ["a", "b", "c", "d"].map((name) => {
			const path = join(root, `${name}.webm`);
			writeFileSync(path, each);
			return path;
		});
		expect(() => saveSharedArtifact({ path: "/my/project" }, html, paths)).toThrow(/max 48 MB combined/);
	});

	it("rejects a container the viewer cannot play instead of storing it", () => {
		const root = join(SRC_DIR, "video-reject");
		mkdirSync(root, { recursive: true });
		const html = join(root, "index.html");
		const mov = join(root, "clip.mov");
		writeFileSync(html, "<!doctype html>");
		writeFileSync(mov, TINY_MP4);
		expect(() => saveSharedArtifact({ path: "/my/project" }, html, [mov])).toThrow(/Unsupported artifact asset type "mov"/);
	});
});

describe("bundled audio assets", () => {
	beforeEach(() => rmSync(TEST_HOME, { recursive: true, force: true }));

	function audioDir(name: string, body: string): { root: string; html: string } {
		const root = join(SRC_DIR, name);
		mkdirSync(join(root, "audio"), { recursive: true });
		const html = join(root, "index.html");
		writeFileSync(html, `<!doctype html><html><head></head><body>${body}</body></html>`);
		return { root, html };
	}

	const PLAYER = [
		'<audio controls preload="metadata"><source src="audio/A.mp3" type="audio/mpeg"></audio>',
		'<a href="audio/A.mp3" download>Download A</a>',
		'<audio controls src="audio/tone.wav"></audio>',
	].join("");

	it("stores MP3/M4A/WAV/OGG byte-exact with their MIME types, as data URLs and inside the ZIP", () => {
		const { root, html } = audioDir("audio-store", PLAYER);
		const mp3 = join(root, "audio", "A.mp3");
		const wav = join(root, "audio", "tone.wav");
		const m4a = join(root, "audio", "tone.m4a");
		const ogg = join(root, "audio", "tone.ogg");
		writeFileSync(mp3, TINY_MP3);
		writeFileSync(wav, TINY_WAV);
		writeFileSync(m4a, "M4A");
		writeFileSync(ogg, "OGG");
		const saved = saveSharedArtifact({ path: "/my/project" }, html, [mp3, wav, m4a, ogg], "Audio report");

		expect(saved.assets.map((asset) => [asset.name, asset.mime])).toEqual([
			["audio/A.mp3", "audio/mpeg"],
			["audio/tone.wav", "audio/wav"],
			["audio/tone.m4a", "audio/mp4"],
			["audio/tone.ogg", "audio/ogg"],
		]);
		const content = loadSharedArtifactContent(saved);
		const track = content.assets.find((asset) => asset.name === "audio/A.mp3")!;
		expect(track.dataUrl.startsWith("data:audio/mpeg;base64,")).toBe(true);
		expect(Buffer.from(track.dataUrl.split(",")[1], "base64").equals(TINY_MP3)).toBe(true);
		const entries = unzipEntries(Buffer.from(loadSharedArtifactDownload(saved).base64, "base64"));
		expect(entries.get("audio/A.mp3")!.equals(TINY_MP3)).toBe(true);
		expect(entries.get("audio/tone.wav")!.equals(TINY_WAV)).toBe(true);
	});

	it("puts audio under the media caps, not the generic asset cap", () => {
		const { root, html } = audioDir("audio-limits", "");
		const huge = join(root, "audio", "long.wav");
		writeFileSync(huge, Buffer.alloc(MAX_SHARED_ARTIFACT_MEDIA_BYTES + 1));
		expect(() => saveSharedArtifact({ path: "/my/project" }, html, [huge])).toThrow(/long\.wav is 16,777,217 bytes \(max 16 MB per clip\)/);

		const each = Buffer.alloc(MAX_SHARED_ARTIFACT_MEDIA_BYTES - 1);
		const paths = ["a.mp3", "b.mp3", "c.wav", "d.webm"].map((name) => {
			const path = join(root, "audio", name);
			writeFileSync(path, each);
			return path;
		});
		expect(() => saveSharedArtifact({ path: "/my/project" }, html, paths)).toThrow(/video and audio total .* \(max 48 MB combined\)/);
	});

	it("refuses a report whose player points at a track that was not bundled, and stores nothing", () => {
		const { html } = audioDir("audio-missing", PLAYER);
		expect(() => saveSharedArtifact({ path: "/my/project" }, html, [])).toThrow(/audio\/A\.mp3: not bundled — .*publish the directory, or pass it after --assets/);
		expect(existsSync(`${TEST_HOME}/worktrees`)).toBe(false);
	});

	it("names the conversion for an unsupported format instead of publishing a dead player", () => {
		const { root, html } = audioDir("audio-flac", '<audio controls src="audio/take.flac"></audio>');
		writeFileSync(join(root, "audio", "take.flac"), "FLAC");
		expect(() => saveSharedArtifact({ path: "/my/project" }, html, [])).toThrow(/\.flac is not a supported artifact media type .* ffmpeg -i "audio\/take\.flac" "audio\/take\.mp3"/);
	});

	it("leaves data:, http(s) and blob media alone and does not check Markdown", () => {
		const { html } = audioDir("audio-remote", [
			'<audio controls src="data:audio/mpeg;base64,AAAA"></audio>',
			'<audio controls src="https://example.com/a.mp3"></audio>',
			'<a href="//cdn.example.com/b.wav" download>b</a>',
			"<script>const a = '<audio src=\"audio/built-at-runtime.mp3\">';</script>",
			'<!-- <audio src="audio/commented.mp3"> -->',
		].join(""));
		expect(() => saveSharedArtifact({ path: "/my/project" }, html, [])).not.toThrow();

		const md = join(SRC_DIR, "audio-remote", "notes.md");
		writeFileSync(md, '<audio src="audio/A.mp3"></audio>');
		expect(() => saveSharedArtifact({ path: "/my/project" }, md, [])).not.toThrow();
	});
});

describe("artifact download format", () => {
	beforeEach(() => rmSync(TEST_HOME, { recursive: true, force: true }));

	const TEMPLATE_DIR = join(__dirname, "../../assets/artifact-template");
	const TEMPLATE_FILES = ["index.html", "app.css", "app.js", "report.js", "dev3-icon.png"];

	function reportDir(name: string, files: Record<string, string | Buffer>): { html: string; assets: string[] } {
		const root = join(SRC_DIR, name);
		rmSync(root, { recursive: true, force: true });
		for (const [rel, content] of Object.entries(files)) {
			mkdirSync(dirname(join(root, rel)), { recursive: true });
			writeFileSync(join(root, rel), content);
		}
		const assets = Object.keys(files).filter((rel) => rel !== "index.html").sort().map((rel) => join(root, rel));
		return { html: join(root, "index.html"), assets };
	}

	function download(saved: SharedArtifact): { mime: string; fileName: string; text: string } {
		const payload = loadSharedArtifactDownload(saved);
		return { mime: payload.mime, fileName: payload.fileName, text: Buffer.from(payload.base64, "base64").toString("utf8") };
	}

	it("downloads an unmodified template report as one HTML with its shell folded in", () => {
		const files = Object.fromEntries(TEMPLATE_FILES.map((name) => [name, readFileSync(join(TEMPLATE_DIR, name))]));
		const { html, assets } = reportDir("template", files);
		const saved = saveSharedArtifact({ path: "/my/project" }, html, assets, "Weekly report");

		const { mime, fileName, text } = download(saved);
		// The template's own files are assets, but the download is the standalone page.
		expect(mime).toBe("text/html");
		expect(fileName).toBe("Weekly report.html");
		expect(sharedArtifactDownloadKind(saved)).toBe("html");
		expect(text).toContain("<style data-dev3-artifact-shell>");
		expect(text).toContain(readFileSync(join(TEMPLATE_DIR, "report.js"), "utf8").slice(0, 200));
		expect(text).toContain(`src="data:image/png;base64,${readFileSync(join(TEMPLATE_DIR, "dev3-icon.png")).toString("base64")}"`);
		for (const name of ["app.css", "app.js", "report.js", "dev3-icon.png"]) {
			expect(text).not.toMatch(new RegExp(`(?:src|href)="${name.replace(".", "\\.")}"`));
		}
		// Pinned CDN libraries stay links; a browser fetches them like any page.
		expect(text).toContain('src="https://cdnjs.cloudflare.com/ajax/libs/echarts/6.1.0/echarts.min.js"');
	});

	it("folds nested stylesheets, CSS urls, scripts and images into the standalone page", () => {
		const { html, assets } = reportDir("inlineable", {
			"index.html": '<!doctype html><html><head><link rel="stylesheet" href="css/app.css"></head><body><img src="img/a%20b.png"><script src="js/run.js"></script></body></html>',
			"css/app.css": '@import "theme.css"; .hero { background: url("../img/bg.png"); }',
			"css/theme.css": ":root { --accent: blue; }",
			"img/bg.png": "BG",
			"img/a b.png": "AB",
			"js/run.js": "window.ran = true;",
		});
		const { mime, text } = download(saveSharedArtifact({ path: "/my/project" }, html, assets, "Inlined"));
		expect(mime).toBe("text/html");
		expect(text).toContain(`@import "data:text/css;charset=utf-8;base64,${Buffer.from(":root { --accent: blue; }").toString("base64")}"`);
		expect(text).toContain(`url("data:image/png;base64,${Buffer.from("BG").toString("base64")}")`);
		expect(text).toContain(`src="data:image/png;base64,${Buffer.from("AB").toString("base64")}"`);
		expect(text).toContain("window.ran = true;");
	});

	it("keeps the ZIP for a file the page links to as a download", () => {
		const { html, assets } = reportDir("attachment-link", {
			"index.html": '<!doctype html><img src="chart.png"><a href="chart.png" download>Get the chart</a>',
			"chart.png": "PNG",
		});
		const saved = saveSharedArtifact({ path: "/my/project" }, html, assets, "Linked");
		expect(download(saved).mime).toBe("application/zip");
		expect(download(saved).fileName).toBe("Linked.zip");
	});

	it("keeps the ZIP for a file the page never references statically", () => {
		const { html, assets } = reportDir("runtime-path", {
			"index.html": '<!doctype html><div id="g"></div><script src="report.js"></script>',
			"report.js": 'document.getElementById("g").innerHTML = "<img src=shots/" + 1 + ".png>";',
			"shots/1.png": "PNG",
		});
		const saved = saveSharedArtifact({ path: "/my/project" }, html, assets, "Runtime");
		expect(sharedArtifactDownloadKind(saved)).toBe("zip");
		expect(download(saved).mime).toBe("application/zip");
	});

	it("keeps the ZIP for video and audio, even when every reference is static", () => {
		const { html, assets } = reportDir("media", {
			"index.html": '<!doctype html><video src="clip.mp4" controls></video>',
			"clip.mp4": TINY_MP4,
		});
		const saved = saveSharedArtifact({ path: "/my/project" }, html, assets, "Clip");
		expect(sharedArtifactDownloadKind(saved)).toBe("zip");
		const entries = unzipEntries(Buffer.from(loadSharedArtifactDownload(saved).base64, "base64"));
		expect(entries.get("clip.mp4")!.equals(TINY_MP4)).toBe(true);
	});

	it("never folds a file from outside the artifact's own copies", () => {
		const outside = join(SRC_DIR, "outside-secret.png");
		writeFileSync(outside, "SECRET");
		const { html, assets } = reportDir("escape", {
			"index.html": '<!doctype html><img src="pic.png"><img src="../../../../outside-secret.png">',
			"pic.png": "PNG",
		});
		const { mime, text } = download(saveSharedArtifact({ path: "/my/project" }, html, assets, "Escape"));
		expect(mime).toBe("text/html");
		expect(text).not.toContain(Buffer.from("SECRET").toString("base64"));
	});
});

describe("large assets shared across versions", () => {
	beforeEach(() => rmSync(TEST_HOME, { recursive: true, force: true }));
	const MB = 1024 * 1024;

	function publishPair(name: string, bytes: Buffer) {
		const dir = join(SRC_DIR, `reuse-${name}`);
		mkdirSync(dir, { recursive: true });
		const html = join(dir, "index.html");
		const clip = join(dir, "hero.png");
		writeFileSync(html, '<!doctype html><img src="hero.png">');
		writeFileSync(clip, bytes);
		return { html, clip };
	}

	it("hard-links an unchanged large asset to the earlier version instead of copying it again", () => {
		const { html, clip } = publishPair("same", Buffer.alloc(2 * MB, 7));
		const first = saveSharedArtifact({ path: "/my/project" }, html, [clip], "Deck");
		const reused: Array<{ name: string; bytes: number }> = [];
		const second = saveSharedArtifact({ path: "/my/project" }, html, [clip], "Deck", {
			reuseFrom: (groupKey) => (groupKey === first.groupKey ? first.assets : []),
			onReuse: (asset) => reused.push(asset),
		});

		expect(reused).toEqual([{ name: "hero.png", bytes: 2 * MB }]);
		const [a, b] = [statSync(first.assets[0].storedPath), statSync(second.assets[0].storedPath)];
		expect(b.ino).toBe(a.ino);
		expect(b.nlink).toBe(2);
		// Still an ordinary file at its own path inside the new version's dir.
		expect(dirname(second.assets[0].storedPath)).toBe(dirname(second.storedPath));
		// Dropping the earlier version's dir leaves the new one whole.
		rmSync(dirname(first.storedPath), { recursive: true, force: true });
		expect(readFileSync(second.assets[0].storedPath).equals(Buffer.alloc(2 * MB, 7))).toBe(true);
		expect(loadSharedArtifactContent(second).assets).toHaveLength(1);
	});

	it("copies a changed asset of the same size, a small asset, and anything outside the artifact store", () => {
		const { html, clip } = publishPair("changed", Buffer.alloc(2 * MB, 1));
		const first = saveSharedArtifact({ path: "/my/project" }, html, [clip], "Deck");
		writeFileSync(clip, Buffer.alloc(2 * MB, 2));
		const reused: string[] = [];
		const second = saveSharedArtifact({ path: "/my/project" }, html, [clip], "Deck", {
			reuseFrom: () => first.assets,
			onReuse: (asset) => reused.push(asset.name),
		});
		expect(reused).toEqual([]);
		expect(statSync(second.assets[0].storedPath).ino).not.toBe(statSync(first.assets[0].storedPath).ino);
		expect(readFileSync(second.assets[0].storedPath)[0]).toBe(2);

		const small = publishPair("small", Buffer.alloc(1024, 3));
		const smallFirst = saveSharedArtifact({ path: "/my/project" }, small.html, [small.clip], "Small");
		const smallSecond = saveSharedArtifact({ path: "/my/project" }, small.html, [small.clip], "Small", { reuseFrom: () => smallFirst.assets });
		expect(statSync(smallSecond.assets[0].storedPath).nlink).toBe(1);

		// A record pointing at the author's own file is never linked to: only dev3's store qualifies.
		const outside = publishPair("outside", Buffer.alloc(2 * MB, 4));
		const fake = [{ name: "hero.png", storedPath: outside.clip, originalPath: outside.clip, mime: "image/png", bytes: 2 * MB }];
		const linked = saveSharedArtifact({ path: "/my/project" }, outside.html, [outside.clip], "Outside", { reuseFrom: () => fake });
		expect(statSync(linked.assets[0].storedPath).ino).not.toBe(statSync(outside.clip).ino);
	});

	it("dates the shared file to the newest publish, so a cleanup by age never takes it early", () => {
		const { html, clip } = publishPair("age", Buffer.alloc(2 * MB, 6));
		const first = saveSharedArtifact({ path: "/my/project" }, html, [clip], "Deck");
		const old = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
		utimesSync(first.assets[0].storedPath, old, old);
		const second = saveSharedArtifact({ path: "/my/project" }, html, [clip], "Deck", { reuseFrom: () => first.assets });
		expect(statSync(second.assets[0].storedPath).nlink).toBe(2);
		expect(Date.now() - statSync(second.assets[0].storedPath).mtimeMs).toBeLessThan(60_000);
	});

	it("copies when the filesystem refuses the hard link (another volume, FAT, a share)", () => {
		const { html, clip } = publishPair("exdev", Buffer.alloc(2 * MB, 8));
		const first = saveSharedArtifact({ path: "/my/project" }, html, [clip], "Deck");
		const reused: string[] = [];
		linkState.error = Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
		try {
			const second = saveSharedArtifact({ path: "/my/project" }, html, [clip], "Deck", { reuseFrom: () => first.assets, onReuse: (asset) => reused.push(asset.name) });
			expect(reused).toEqual([]);
			expect(statSync(second.assets[0].storedPath).nlink).toBe(1);
			expect(readFileSync(second.assets[0].storedPath).equals(Buffer.alloc(2 * MB, 8))).toBe(true);
		} finally {
			linkState.error = null;
		}
	});

	it.each([
		["another project's task worktree", "some-slug"],
		["a task worktree of this same project", "my-project"],
	])("never links to a folder that is merely named shared-artifacts, in %s", (_label, slug) => {
		const { html, clip } = publishPair(`lookalike-${slug}`, Buffer.alloc(2 * MB, 9));
		const lookalike = join(TEST_HOME, "worktrees", slug, "abcd1234", "worktree", "shared-artifacts", "00000000-0000-4000-8000-000000000000", "hero.png");
		mkdirSync(dirname(lookalike), { recursive: true });
		writeFileSync(lookalike, Buffer.alloc(2 * MB, 9));
		const fake = [{ name: "hero.png", storedPath: lookalike, originalPath: clip, mime: "image/png", bytes: 2 * MB }];
		const saved = saveSharedArtifact({ path: "/my/project" }, html, [clip], "Deck", { reuseFrom: () => fake });
		expect(statSync(saved.assets[0].storedPath).ino).not.toBe(statSync(lookalike).ino);
		expect(statSync(lookalike).nlink).toBe(1);
	});

	it("falls back to a copy when the earlier version's file has gone", () => {
		const { html, clip } = publishPair("gone", Buffer.alloc(2 * MB, 5));
		const first = saveSharedArtifact({ path: "/my/project" }, html, [clip], "Deck");
		rmSync(first.assets[0].storedPath);
		const second = saveSharedArtifact({ path: "/my/project" }, html, [clip], "Deck", { reuseFrom: () => first.assets });
		expect(readFileSync(second.assets[0].storedPath).equals(Buffer.alloc(2 * MB, 5))).toBe(true);
		expect(statSync(second.assets[0].storedPath).nlink).toBe(1);
	});

	it("lists every oversized file in one refusal and stores nothing", () => {
		const dir = join(SRC_DIR, "all-at-once");
		mkdirSync(dir, { recursive: true });
		const html = join(dir, "index.html");
		writeFileSync(html, "<!doctype html>");
		const png = join(dir, "big.png");
		const mp4 = join(dir, "big.mp4");
		writeFileSync(png, Buffer.alloc(26 * MB));
		writeFileSync(mp4, Buffer.alloc(17 * MB));
		let message = "";
		try {
			saveSharedArtifact({ path: "/my/project" }, html, [png, mp4], "Big");
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message.startsWith("artifact-too-large: ")).toBe(true);
		expect(message).toMatch(/big\.png is 26 MB \(max 25 MB per file\)/);
		expect(message).toMatch(/big\.mp4 is 17 MB \(max 16 MB per clip\)/);
		expect(existsSync(`${TEST_HOME}/worktrees`)).toBe(false);
	});
});
