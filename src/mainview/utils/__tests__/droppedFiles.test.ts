import { afterEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => ({ resolveDroppedFilePath: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request } }));

import { oversizedDropPath, quotePosix } from "../droppedFiles";
import { MAX_UPLOAD_BYTES } from "../../../shared/uploads";

type WithWebview = { __electrobunWebviewId?: number };

function sizedFile(name: string, size: number): File {
	const f = new File(["x"], name, { lastModified: 1_700_000_000_000 });
	Object.defineProperty(f, "size", { value: size });
	return f;
}

describe("quotePosix", () => {
	it("keeps spaces, unicode, $, backticks and ! literal, and spells ' as '\\''", () => {
		expect(quotePosix(`/a/My Drive/Видео $HOME \`id\` Wow!v2 it's.mp4`)).toBe(`'/a/My Drive/Видео $HOME \`id\` Wow!v2 it'\\''s.mp4'`);
	});
});

describe("oversizedDropPath", () => {
	afterEach(() => {
		request.resolveDroppedFilePath.mockReset();
		delete (window as unknown as WithWebview).__electrobunWebviewId;
	});

	it("asks the desktop host only past the limit and returns the path quoted", async () => {
		(window as unknown as WithWebview).__electrobunWebviewId = 1;
		request.resolveDroppedFilePath.mockResolvedValue("/Users/me/big one.mov");
		expect(await oversizedDropPath(sizedFile("edge.bin", MAX_UPLOAD_BYTES))).toBeNull();
		expect(request.resolveDroppedFilePath).not.toHaveBeenCalled();
		expect(await oversizedDropPath(sizedFile("big one.mov", MAX_UPLOAD_BYTES + 1))).toBe("'/Users/me/big one.mov'");
		expect(request.resolveDroppedFilePath).toHaveBeenCalledWith({ name: "big one.mov", size: MAX_UPLOAD_BYTES + 1, lastModified: 1_700_000_000_000 });
	});

	it("never asks the host in remote mode: the file is on the viewer's device", async () => {
		expect(await oversizedDropPath(sizedFile("big.mov", MAX_UPLOAD_BYTES + 1))).toBeNull();
		expect(request.resolveDroppedFilePath).not.toHaveBeenCalled();
	});
});
