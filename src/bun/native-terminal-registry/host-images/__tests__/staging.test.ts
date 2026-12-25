import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostImageAlreadyStagedError, stageHostImage } from "../staging";

const STAGED_AT = "2026-07-23T00:00:00.000Z";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-host-images-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("immutable staging", () => {
	it("refuses to overwrite an already-staged image (no in-place executable replacement)", () => {
		stageHostImage(root, { tag: "host-v1", protocolVersion: 1, stagedAt: STAGED_AT });
		expect(() => stageHostImage(root, { tag: "host-v1", protocolVersion: 9, stagedAt: STAGED_AT })).toThrow(HostImageAlreadyStagedError);
	});
});

