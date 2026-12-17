import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliResponse } from "../../shared/types";
import { MAX_SHARED_ARTIFACT_ASSET_BYTES, MAX_SHARED_ARTIFACT_MEDIA_BYTES } from "../../shared/types";
import { ARTIFACT_TOO_LARGE_PREFIX } from "../../shared/artifact-size-limits";
import type { CliContext } from "../context";
import { artifactReuseLine, handleShowArtifact } from "../commands/show-artifact";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
import { sendRequest } from "../socket-client";

const mockSend = vi.mocked(sendRequest);
const SOCKET = "/tmp/test.sock";
const CTX: CliContext = {
	projectId: "proj-001",
	taskId: "aaaaaaaa-1111-2222-3333-444444444444",
	socketPath: SOCKET,
};
const DIR = mkdtempSync(join(tmpdir(), "dev3-showartifact-cli-"));
const HTML = join(DIR, "report.html");
const CSS = join(DIR, "app.css");
const JS = join(DIR, "app.js");
const PNG = join(DIR, "chart.png");
writeFileSync(HTML, "<!doctype html><h1>Report</h1>");
writeFileSync(CSS, "body { color: red; }");
writeFileSync(JS, "document.body.dataset.ready = 'true';");
writeFileSync(PNG, "PNG");

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

function okResp(data: unknown): CliResponse { return { id: "t", ok: true, data }; }

let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
		throw new Error(`EXIT_${code ?? 0}`);
	}) as ReturnType<typeof vi.spyOn>;
	mockSend.mockReset();
});

afterEach(() => {
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	exitSpy.mockRestore();
});

describe("show-artifact", () => {
	it("sends one HTML file plus every path following --assets, or none without --assets", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 1, taskId: CTX.taskId }));
		await handleShowArtifact([HTML, "--assets", CSS, JS, PNG, "--title", "Metrics"], SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "ui.show-artifact", {
			taskId: CTX.taskId,
			projectId: CTX.projectId,
			htmlPath: HTML,
			assetPaths: [CSS, JS, PNG],
			title: "Metrics",
		});
		await handleShowArtifact([HTML], SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "ui.show-artifact", expect.objectContaining({ assetPaths: [] }));
	});

	it("publishes a report directory as index.html plus every asset under it", async () => {
		const report = join(DIR, "report-dir");
		mkdirSync(join(report, "shots"), { recursive: true });
		mkdirSync(join(report, "node_modules"), { recursive: true });
		writeFileSync(join(report, "index.html"), "<!doctype html><h1>Report</h1>");
		writeFileSync(join(report, "app.css"), "body{}");
		writeFileSync(join(report, "report.js"), "1");
		writeFileSync(join(report, "shots", "after.png"), "PNG");
		writeFileSync(join(report, "index.zip"), "not an asset");
		writeFileSync(join(report, "notes.md"), "not an asset");
		writeFileSync(join(report, "node_modules", "x.js"), "never");
		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 1, taskId: CTX.taskId }));
		await handleShowArtifact([report, "--title", "Dir"], SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "ui.show-artifact", expect.objectContaining({
			htmlPath: join(report, "index.html"),
			assetPaths: [join(report, "app.css"), join(report, "report.js"), join(report, "shots", "after.png")],
			title: "Dir",
		}));
	});

	it("lets an explicit --assets list override the directory walk, and refuses a directory without index.html", async () => {
		const report = join(DIR, "report-dir-2");
		mkdirSync(report, { recursive: true });
		writeFileSync(join(report, "index.html"), "<!doctype html>");
		writeFileSync(join(report, "app.css"), "body{}");
		writeFileSync(join(report, "unused.js"), "1");
		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 1, taskId: CTX.taskId }));
		await handleShowArtifact([report, "--assets", join(report, "app.css")], SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "ui.show-artifact", expect.objectContaining({ assetPaths: [join(report, "app.css")] }));
		const empty = join(DIR, "empty-dir");
		mkdirSync(empty, { recursive: true });
		await expect(handleShowArtifact([empty], SOCKET, CTX)).rejects.toThrow("EXIT_3");
	});

	it("passes --artifact-id/--new through, names a later version, stays quiet on a first, and reports a Focus Mode queue", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 1, taskId: CTX.taskId, version: 3 }));
		await handleShowArtifact([HTML, "--title", "Metrics", "--artifact-id", "weekly", "--new"], SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "ui.show-artifact", expect.objectContaining({
			title: "Metrics",
			artifactId: "weekly",
			forceNew: true,
		}));
		expect(stdoutSpy).toHaveBeenCalledWith(`Shared artifact (version 3) to task ${CTX.taskId.slice(0, 8)}.\n`);

		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 1, taskId: CTX.taskId, version: 1 }));
		await handleShowArtifact([HTML], SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "ui.show-artifact", expect.not.objectContaining({ forceNew: true }));
		expect(stdoutSpy).toHaveBeenCalledWith(`Shared artifact to task ${CTX.taskId.slice(0, 8)}.\n`);

		mockSend.mockResolvedValue(okResp({ delivered: true, queued: true, stored: 1, taskId: CTX.taskId }));
		await handleShowArtifact([HTML], SOCKET, CTX);
		expect(stdoutSpy).toHaveBeenCalledWith("Stored artifact — viewer queued until Focus Mode ends.\n");
	});


	it("collects nested MP4/WebM clips and posters from a report directory", async () => {
		const report = join(DIR, "video-dir");
		mkdirSync(join(report, "clips and posters"), { recursive: true });
		writeFileSync(join(report, "index.html"), "<!doctype html>");
		writeFileSync(join(report, "clips and posters", "tour.mp4"), "MP4");
		writeFileSync(join(report, "clips and posters", "tour.webm"), "WEBM");
		writeFileSync(join(report, "clips and posters", "tour.png"), "PNG");
		writeFileSync(join(report, "clips and posters", "tour.mov"), "not an asset");
		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 1, taskId: CTX.taskId }));
		await handleShowArtifact([report], SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "ui.show-artifact", expect.objectContaining({
			assetPaths: [
				join(report, "clips and posters", "tour.mp4"),
				join(report, "clips and posters", "tour.png"),
				join(report, "clips and posters", "tour.webm"),
			],
		}));
	});

	it("collects MP3/M4A/WAV/OGG tracks from a report directory and accepts them after --assets", async () => {
		const report = join(DIR, "audio-dir");
		mkdirSync(join(report, "audio"), { recursive: true });
		writeFileSync(join(report, "index.html"), "<!doctype html>");
		for (const name of ["A.mp3", "B.m4a", "C.wav", "D.ogg"]) writeFileSync(join(report, "audio", name), "AUDIO");
		writeFileSync(join(report, "audio", "E.flac"), "not an asset");
		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 1, taskId: CTX.taskId }));
		await handleShowArtifact([report], SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "ui.show-artifact", expect.objectContaining({
			assetPaths: ["A.mp3", "B.m4a", "C.wav", "D.ogg"].map((name) => join(report, "audio", name)),
		}));

		await handleShowArtifact([join(report, "index.html"), "--assets", join(report, "audio", "A.mp3")], SOCKET, CTX);
		expect(mockSend).toHaveBeenLastCalledWith(SOCKET, "ui.show-artifact", expect.objectContaining({
			assetPaths: [join(report, "audio", "A.mp3")],
		}));

		const long = join(report, "audio", "long.wav");
		writeFileSync(long, Buffer.alloc(MAX_SHARED_ARTIFACT_MEDIA_BYTES + 1));
		await expect(handleShowArtifact([join(report, "index.html"), "--assets", long], SOCKET, CTX)).rejects.toThrow("EXIT_55");
		expect(stderrSpy.mock.calls.join("")).toMatch(/long\.wav is 16,777,217 bytes \(max 16 MB per clip\)/);
	});

	it("refuses an oversize clip, an oversize set and an unplayable container before sending anything", async () => {
		const over = join(DIR, "over.mp4");
		writeFileSync(over, Buffer.alloc(MAX_SHARED_ARTIFACT_MEDIA_BYTES + 1));
		await expect(handleShowArtifact([HTML, "--assets", over], SOCKET, CTX)).rejects.toThrow("EXIT_55");
		expect(stderrSpy.mock.calls.join("")).toMatch(/over\.mp4 is 16,777,217 bytes \(max 16 MB per clip\)/);

		const clips = ["v1", "v2", "v3", "v4"].map((name) => {
			const path = join(DIR, `${name}.webm`);
			writeFileSync(path, Buffer.alloc(MAX_SHARED_ARTIFACT_MEDIA_BYTES - 1));
			return path;
		});
		await expect(handleShowArtifact([HTML, "--assets", ...clips], SOCKET, CTX)).rejects.toThrow("EXIT_55");
		expect(stderrSpy.mock.calls.join("")).toMatch(/max 48 MB combined/);

		const mov = join(DIR, "clip.mov");
		writeFileSync(mov, "MOV");
		await expect(handleShowArtifact([HTML, "--assets", mov], SOCKET, CTX)).rejects.toThrow("EXIT_3");
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("sends a Markdown or plain-text file as the artifact, and refuses assets beside it", async () => {
		const md = join(DIR, "daily.md");
		const txt = join(DIR, "daily.txt");
		writeFileSync(md, "# Daily");
		writeFileSync(txt, "Daily");
		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 1, taskId: CTX.taskId }));
		await handleShowArtifact([md, "--title", "Daily"], SOCKET, CTX);
		await handleShowArtifact([txt], SOCKET, CTX);
		expect(mockSend.mock.calls.map((call) => (call[2] as { htmlPath: string }).htmlPath)).toEqual([md, txt]);
		mockSend.mockReset();
		await expect(handleShowArtifact([md, "--assets", PNG], SOCKET, CTX)).rejects.toThrow("EXIT_3");
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("rejects non-HTML input and unsupported assets", async () => {
		await expect(handleShowArtifact([PNG], SOCKET, CTX)).rejects.toThrow("EXIT_3");
		await expect(handleShowArtifact([HTML, "--images", PNG], SOCKET, CTX)).rejects.toThrow("EXIT_3");
		const txt = join(DIR, "bad.txt");
		writeFileSync(txt, "x");
		await expect(handleShowArtifact([HTML, "--assets", txt], SOCKET, CTX)).rejects.toThrow("EXIT_3");
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("checks every file before sending and names each oversized one with its size and cap (exit 55)", async () => {
		const report = join(DIR, "too-big-dir");
		mkdirSync(join(report, "raw"), { recursive: true });
		writeFileSync(join(report, "index.html"), "<!doctype html>");
		writeFileSync(join(report, "hero.png"), Buffer.alloc(30 * 1024 * 1024));
		writeFileSync(join(report, "raw", "render.mp4"), Buffer.alloc(20 * 1024 * 1024));
		writeFileSync(join(report, "ok.css"), "body{}");
		await expect(handleShowArtifact([report], SOCKET, CTX)).rejects.toThrow("EXIT_55");
		const err = stderrSpy.mock.calls.join("");
		expect(err).toContain("Artifact is over the size limit, so nothing was published:");
		expect(err).toMatch(/hero\.png is 30 MB \(max 25 MB per file\)/);
		expect(err).toMatch(/render\.mp4 is 20 MB \(max 16 MB per clip\)/);
		expect(err).not.toContain("ok.css");
		// A directory walk bundled the raw render: the fix names the walk.
		expect(err).toContain("move unused sources out of it, or name the files with --assets");
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("names a directory's index.html, not the directory, when the page itself is too large", async () => {
		const report = join(DIR, "big-page-dir");
		mkdirSync(report, { recursive: true });
		writeFileSync(join(report, "index.html"), Buffer.alloc(51 * 1024 * 1024));
		await expect(handleShowArtifact([report], SOCKET, CTX)).rejects.toThrow("EXIT_55");
		expect(stderrSpy.mock.calls.join("")).toMatch(/big-page-dir\/index\.html is 51 MB \(max 50 MB for the page itself\)/);
		expect(stderrSpy.mock.calls.join("")).not.toContain("move unused sources");
	});

	it("refuses assets that each fit but together pass the 100 MB cap", async () => {
		const images = ["a", "b", "c", "d", "e"].map((name) => {
			const path = join(DIR, `big-${name}.png`);
			writeFileSync(path, Buffer.alloc(MAX_SHARED_ARTIFACT_ASSET_BYTES - 1));
			return path;
		});
		await expect(handleShowArtifact([HTML, "--assets", ...images], SOCKET, CTX)).rejects.toThrow("EXIT_55");
		expect(stderrSpy.mock.calls.join("")).toMatch(/all bundled files total 125 MB \(max 100 MB combined\)/);
		expect(stderrSpy.mock.calls.join("")).not.toContain("--assets\n");
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("keeps exit 55 when the app itself refuses the size, and reports reused files after a publish", async () => {
		mockSend.mockResolvedValue({ id: "t", ok: false, error: `${ARTIFACT_TOO_LARGE_PREFIX}Artifact is over the size limit, so nothing was published:` });
		await expect(handleShowArtifact([HTML], SOCKET, CTX)).rejects.toThrow("EXIT_55");
		expect(stderrSpy.mock.calls.join("")).not.toContain(ARTIFACT_TOO_LARGE_PREFIX);

		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 1, taskId: CTX.taskId, version: 2, reusedAssets: 2, reusedBytes: 34 * 1024 * 1024 }));
		await handleShowArtifact([HTML], SOCKET, CTX);
		expect(stdoutSpy).toHaveBeenCalledWith("Reused 2 unchanged files (34 MB) from an earlier version instead of storing a new copy.\n");
		expect(artifactReuseLine({ reusedAssets: 0, reusedBytes: 0 })).toBe("");
		expect(artifactReuseLine({ reusedAssets: 1, reusedBytes: 1.5 * 1024 * 1024 })).toBe("Reused 1 unchanged file (1.5 MB) from an earlier version instead of storing a new copy.\n");
	});
});
