import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { SharedArtifact } from "../../shared/types";
import { TINY_MP4, TINY_WEBM } from "./fixtures/tiny-clips";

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

import { SharedArtifactError, loadSharedArtifactContent, loadSharedArtifactDownload, saveSharedArtifact, sharedArtifactDownloadKind, sharedArtifactHtmlPath, sharedArtifactLinkScope } from "../shared-artifacts";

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

describe("saveSharedArtifact", () => {
	beforeEach(() => rmSync(TEST_HOME, { recursive: true, force: true }));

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
});

describe("sharedArtifactLinkScope", () => {
	function savedReport() {
		const dir = join(SRC_DIR, "linked");
		mkdirSync(join(dir, "img"), { recursive: true });
		writeFileSync(join(dir, "index.html"), '<!doctype html><img src="img/chart.png">');
		writeFileSync(join(dir, "img", "chart.png"), "PNGDATA");
		return saveSharedArtifact({ path: "/tmp/proj" }, join(dir, "index.html"), [join(dir, "img", "chart.png")]);
	}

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

	it("refuses a report whose player points at a track that was not bundled, and stores nothing", () => {
		const { html } = audioDir("audio-missing", PLAYER);
		expect(() => saveSharedArtifact({ path: "/my/project" }, html, [])).toThrow(/audio\/A\.mp3: not bundled — .*publish the directory, or pass it after --assets/);
		expect(existsSync(`${TEST_HOME}/worktrees`)).toBe(false);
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
