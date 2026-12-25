import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleShowImage, handleShowMedia } from "../commands/show-image";
import type { CliContext } from "../context";
import type { CliResponse } from "../../shared/types";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

import { sendRequest } from "../socket-client";
const mockSend = vi.mocked(sendRequest);

const SOCKET = "/tmp/test.sock";
const CTX: CliContext = {
	projectId: "proj-001",
	taskId: "aaaaaaaa-1111-2222-3333-444444444444",
	socketPath: SOCKET,
};

const DIR = mkdtempSync(join(tmpdir(), "dev3-showimage-cli-"));
const PNG = join(DIR, "shot.png");
writeFileSync(PNG, "PNGDATA");
const PNG2 = join(DIR, "shot2.png");
writeFileSync(PNG2, "PNGDATA2");
const MP4 = join(DIR, "demo.mp4");
writeFileSync(MP4, "MP4DATA");
const WEBM = join(DIR, "qa.webm");
writeFileSync(WEBM, "WEBMDATA");
const MP3 = join(DIR, "voice.mp3");
writeFileSync(MP3, "ID3DATA");
const TXT = join(DIR, "notes.txt");
writeFileSync(TXT, "hi");

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

let stdoutOutput: string;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

function okResp(data: unknown): CliResponse {
	return { id: "t", ok: true, data };
}

beforeEach(() => {
	stdoutOutput = "";
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation((c: string | Uint8Array) => {
		stdoutOutput += String(c);
		return true;
	});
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

describe("show-image", () => {
	it("sends resolved absolute paths for the in-context task", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 1, taskId: CTX.taskId }));

		await handleShowImage([PNG], SOCKET, CTX);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "ui.show-image", {
			taskId: CTX.taskId,
			images: [{ path: PNG }],
			projectId: CTX.projectId,
		});
		expect(stdoutOutput).toContain("Shared 1 image");
	});

	it("binds each --caption / -c to the image path it follows, leaving the rest uncaptioned", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 2, taskId: CTX.taskId }));
		await handleShowImage([PNG, "--caption", "before", PNG2, "-c", "after"], SOCKET, CTX);
		expect(mockSend.mock.calls[0][2]).toMatchObject({ images: [{ path: PNG, caption: "before" }, { path: PNG2, caption: "after" }] });
		await handleShowImage([PNG, PNG2, "--caption", "only the second"], SOCKET, CTX);
		expect(mockSend.mock.calls[1][2]).toMatchObject({ images: [{ path: PNG }, { path: PNG2, caption: "only the second" }] });
	});
});

describe("show-media", () => {
	function stderrText(): string {
		return stderrSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("");
	}

	it("sends video clips with their captions to ui.show-media", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 2, taskId: CTX.taskId }));
		await handleShowMedia([MP4, "--caption", "the bug", WEBM], SOCKET, CTX);
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "ui.show-media", {
			taskId: CTX.taskId,
			images: [{ path: MP4, caption: "the bug" }, { path: WEBM }],
			projectId: CTX.projectId,
		}, { timeoutMs: 300_000 });
		expect(stdoutOutput).toContain("Shared 2 media files");
	});

	it("rejects a clip one byte over the 300 MB cap before contacting the app, with exact sizes", async () => {
		const big = join(DIR, "big.mp4");
		writeFileSync(big, "");
		truncateSync(big, 300 * 1024 * 1024 + 1);
		await expect(handleShowMedia([big], SOCKET, CTX)).rejects.toThrow("EXIT_3");
		expect(stderrText()).toContain("Media file too large");
		expect(stderrText()).toContain("314,572,801 bytes; max 300 MB = 314,572,800 bytes");
		expect(mockSend).not.toHaveBeenCalled();
	});
});

describe("--vs compare pairs", () => {

	it("sends the B version under its A, each with its own caption", async () => {
		mockSend.mockResolvedValue(okResp({ delivered: true, stored: 3, taskId: CTX.taskId }));
		await handleShowMedia([MP4, "-c", "v1", "--vs", WEBM, "--caption", "v2", MP3], SOCKET, CTX);
		expect(mockSend.mock.calls[0][2]).toMatchObject({
			images: [{ path: MP4, caption: "v1", vs: { path: WEBM, caption: "v2" } }, { path: MP3 }],
		});
	});
});
