import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliResponse } from "../../shared/types";
import { MAX_SHARED_ARTIFACT_MEDIA_BYTES } from "../../shared/types";
import type { CliContext } from "../context";
import { handleShowArtifact } from "../commands/show-artifact";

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
});
