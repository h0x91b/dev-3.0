/**
 * Merged packaged-host-image manifest: byte-stable serialization, strict parsing,
 * and every typed rejection the file table alone cannot express.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManifestError } from "../artifact-manifest";
import { buildPackagedHostImageManifest, serializePackagedHostImageManifest, validatePackagedHostImageManifest, type BuildPackagedHostImageManifestInput } from "../packaged-image-manifest";

let imageRoot: string;

const CARRIER = "dev3-terminal-host.exe";
const ENTRYPOINT = "dev3-terminal-host.js";

beforeEach(() => {
	imageRoot = mkdtempSync(join(tmpdir(), "dev3-merged-manifest-"));
	writeFileSync(join(imageRoot, CARRIER), "bun-windows-runtime-x64");
	writeFileSync(join(imageRoot, ENTRYPOINT), "console.log('host');\n");
});

afterEach(() => {
	rmSync(imageRoot, { recursive: true, force: true });
});

function input(overrides: Partial<BuildPackagedHostImageManifestInput> = {}): BuildPackagedHostImageManifestInput {
	return {
		imageRoot,
		entrypoint: ENTRYPOINT,
		runtimeCarrier: CARRIER,
		files: [CARRIER, ENTRYPOINT],
		metadata: { hostVersion: "1.40.0", protocolVersion: 1, bunVersion: "1.3.14", os: "win32", arch: "x64" },
		runtimeFloor: "1.3.14",
		archiveParent: "native-host-image",
		...overrides,
	};
}

function expectCode(run: () => unknown, code: string): void {
	try {
		run();
	} catch (err) {
		expect(err).toBeInstanceOf(ManifestError);
		expect((err as ManifestError).code).toBe(code);
		return;
	}
	throw new Error(`expected a ${code} rejection`);
}

describe("validatePackagedHostImageManifest", () => {
	function serialized(overrides: (raw: Record<string, unknown>) => void = () => {}): string {
		const raw = JSON.parse(serializePackagedHostImageManifest(buildPackagedHostImageManifest(input())));
		overrides(raw);
		return JSON.stringify(raw);
	}

	test("rejects an image whose files moved out of the root", () => {
		const raw = serialized();
		const emptyRoot = mkdtempSync(join(tmpdir(), "dev3-merged-empty-"));
		mkdirSync(emptyRoot, { recursive: true });
		try {
			expectCode(() => validatePackagedHostImageManifest(raw, emptyRoot), "partial");
		} finally {
			rmSync(emptyRoot, { recursive: true, force: true });
		}
	});
});
