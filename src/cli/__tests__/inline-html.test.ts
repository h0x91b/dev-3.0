import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_EXIT_CODE_ARTIFACT_ASSET_MISSING, CLI_EXIT_CODE_ARTIFACT_SECRET_FOUND } from "../../shared/cli-exit-codes";
import { handleInlineHtml, inlineHtml, scanForSecrets } from "../commands/inline-html";

const ROOT = mkdtempSync(join(tmpdir(), "dev3-inline-html-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** A tiny 1x1 PNG — real bytes, so base64 encoding is exercised for real. */
const PNG_BYTES = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
	"base64",
);

function artifact(name: string, files: Record<string, string | Buffer>): string {
	const dir = join(ROOT, name);
	rmSync(dir, { recursive: true, force: true });
	for (const [rel, content] of Object.entries(files)) {
		const target = join(dir, rel);
		mkdirSync(join(target, ".."), { recursive: true });
		writeFileSync(target, content);
	}
	return dir;
}

describe("inlineHtml", () => {
	it("embeds local stylesheet, script and image, and leaves CDN references alone", () => {
		const dir = artifact("full", {
			"index.html": `<!doctype html>
<link rel="stylesheet" href="app.css">
<link rel="stylesheet" href="https://cdn.example.com/x.css">
<script src="report.js"></script>
<script src="https://cdn.example.com/chart.js"></script>
<img src="chart.png">`,
			"app.css": "body { color: red; }",
			"report.js": "document.body.dataset.ready = 'true';",
			"chart.png": PNG_BYTES,
		});

		const { html, state } = inlineHtml(join(dir, "index.html"));

		expect(html).toContain("<style>\nbody { color: red; }\n</style>");
		expect(html).toContain("document.body.dataset.ready = 'true';");
		expect(html).not.toMatch(/src=["']report\.js["']/);
		expect(html).toContain("src=\"data:image/png;base64,");
		// Remote refs must survive untouched — inlining them would only bloat the file.
		expect(html).toContain('href="https://cdn.example.com/x.css"');
		expect(html).toContain('src="https://cdn.example.com/chart.js"');
		expect(state.inlined.map((ref) => ref.kind).sort()).toEqual(["media", "script", "stylesheet"]);
		expect(state.external.map((ref) => ref.ref).sort()).toEqual([
			"https://cdn.example.com/chart.js",
			"https://cdn.example.com/x.css",
		]);
		expect(state.missing).toEqual([]);
	});
});

describe("scanForSecrets", () => {
	it("flags credential-shaped strings", () => {
		const { secrets } = scanForSecrets(`token: ghp_${"a".repeat(30)} and key sk-${"b".repeat(30)}`);

		expect(secrets.map((hit) => hit.kind)).toEqual(["github token", "openai/anthropic key"]);
		// Samples are truncated so the report itself never carries a usable secret.
		expect(secrets[0].sample.length).toBeLessThanOrEqual(13);
	});
});

describe("handleInlineHtml", () => {
	let exitCode: number | undefined;
	let stdout = "";

	beforeEach(() => {
		exitCode = undefined;
		stdout = "";
		vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
			exitCode = code;
			throw new Error("EXIT");
		}) as never);
		vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
			stdout += String(chunk);
			return true;
		});
	});

	afterEach(() => vi.restoreAllMocks());

	async function run(argv: string[]): Promise<void> {
		await handleInlineHtml(argv).catch((err: Error) => {
			if (err.message !== "EXIT") throw err;
		});
	}

	it("refuses on a missing asset and writes nothing", async () => {
		const dir = artifact("handler-missing", {
			"index.html": '<link rel="stylesheet" href="gone.css">',
		});
		const out = join(ROOT, "handler-missing.html");

		await run([join(dir, "index.html"), "-o", out]);

		expect(exitCode).toBe(CLI_EXIT_CODE_ARTIFACT_ASSET_MISSING);
		expect(existsSync(out)).toBe(false);
		expect(JSON.parse(stdout).missing[0].ref).toBe("gone.css");
	});

	it("refuses on an embedded credential and writes nothing", async () => {
		const dir = artifact("handler-secret", {
			"index.html": `<p>token ghp_${"c".repeat(30)}</p>`,
		});
		const out = join(ROOT, "handler-secret.html");

		await run([join(dir, "index.html"), "-o", out]);

		expect(exitCode).toBe(CLI_EXIT_CODE_ARTIFACT_SECRET_FOUND);
		expect(existsSync(out)).toBe(false);
		expect(JSON.parse(stdout).error).toContain("do not publish");
	});
});
