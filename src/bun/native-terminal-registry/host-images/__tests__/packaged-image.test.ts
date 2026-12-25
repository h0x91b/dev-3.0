/**
 * Packaged host image lifecycle: deterministic assembly, merged-manifest
 * validation, additive staging outside the install root, coexistence of an old
 * and a new image, and read-only rollback selection.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assemblePackagedImage, discoverPackagedImage, fingerprintPackagedImage, listPackagedImages, PACKAGED_HOST_ENTRYPOINT, PACKAGED_HOST_IMAGE_PARENT, readPackagedImage, selectPackagedImage, stagePackagedImage, type AssemblePackagedImageInput } from "../packaged-image";

let workspace: string;

beforeEach(() => {
	workspace = mkdtempSync(join(tmpdir(), "dev3-packaged-image-"));
});

afterEach(() => {
	rmSync(workspace, { recursive: true, force: true });
});

interface SourceFiles {
	runtimeSourcePath: string;
	entrypointSourcePath: string;
}

function writeSources(name: string, runtimeBytes = "bun-windows-runtime-x64", entrypointBytes = "console.log('host');\n"): SourceFiles {
	const dir = join(workspace, "sources", name);
	mkdirSync(dir, { recursive: true });
	const runtimeSourcePath = join(dir, "bun.exe");
	const entrypointSourcePath = join(dir, PACKAGED_HOST_ENTRYPOINT);
	writeFileSync(runtimeSourcePath, runtimeBytes);
	writeFileSync(entrypointSourcePath, entrypointBytes);
	return { runtimeSourcePath, entrypointSourcePath };
}

function assembleInput(packageRoot: string, sources: SourceFiles, overrides: Partial<AssemblePackagedImageInput> = {}): AssemblePackagedImageInput {
	return {
		packageRoot,
		runtimeSourcePath: sources.runtimeSourcePath,
		entrypointSourcePath: sources.entrypointSourcePath,
		hostVersion: "1.40.0",
		protocolVersion: 1,
		bunVersion: "1.3.14",
		runtimeFloor: "1.3.14",
		os: "win32",
		arch: "x64",
		...overrides,
	};
}

function newPackageRoot(name: string): string {
	const root = join(workspace, "packages", name);
	mkdirSync(root, { recursive: true });
	return root;
}

describe("assemblePackagedImage", () => {
	test("assembles a self-describing image and records its archive path", () => {
		const packageRoot = newPackageRoot("app");
		const image = assemblePackagedImage(assembleInput(packageRoot, writeSources("a")));

		expect(image.reused).toBe(false);
		expect(image.tag.startsWith("1.3.14-p1-")).toBe(true);
		expect(image.manifest.archiveRoot).toBe(`${PACKAGED_HOST_IMAGE_PARENT}/${image.tag}`);
		expect(image.manifest.runtimeCarrier).toBe("dev3-terminal-host.exe");
		expect(image.manifest.artifact.entrypoint).toBe(PACKAGED_HOST_ENTRYPOINT);
		expect(existsSync(image.entrypointPath)).toBe(true);
		expect(existsSync(image.runtimeCarrierPath)).toBe(true);
		expect(image.manifest.artifact.files.map((entry) => entry.path).sort()).toEqual(
			[PACKAGED_HOST_ENTRYPOINT, "dev3-terminal-host.exe"].sort(),
		);
	});
});

describe("readPackagedImage", () => {
	test("detects a tampered file as a checksum mismatch", () => {
		const image = assemblePackagedImage(assembleInput(newPackageRoot("tamper"), writeSources("tamper")));
		writeFileSync(image.entrypointPath, "console.log('tampered');\n");

		const read = readPackagedImage(image.imageDir);
		expect(read.status).toBe("partial");
		if (read.status === "partial") expect(read.code).toBe("checksum-mismatch");
	});
});

describe("discoverPackagedImage", () => {
	test("refuses to guess between two images in one package", () => {
		const packageRoot = newPackageRoot("two-images");
		assemblePackagedImage(assembleInput(packageRoot, writeSources("i1", "runtime", "// one\n")));
		assemblePackagedImage(assembleInput(packageRoot, writeSources("i2", "runtime", "// two\n")));

		const found = discoverPackagedImage(packageRoot);
		expect(found.status).toBe("ambiguous");
		if (found.status === "ambiguous") expect(found.tags).toHaveLength(2);
	});
});

describe("stagePackagedImage", () => {
	function stagingRoot(): string {
		return join(workspace, "staged");
	}

	test("never overwrites an already-staged image", () => {
		const image = assemblePackagedImage(assembleInput(newPackageRoot("again"), writeSources("again")));
		const first = stagePackagedImage({ sourceImageDir: image.imageDir, stagingRoot: stagingRoot() });
		expect(first.status).toBe("staged");
		if (first.status !== "staged") return;
		const fingerprint = fingerprintPackagedImage(first.imageDir);

		const second = stagePackagedImage({ sourceImageDir: image.imageDir, stagingRoot: stagingRoot() });
		expect(second.status).toBe("already-staged");
		expect(fingerprintPackagedImage(first.imageDir)).toBe(fingerprint);
	});

	test("an old image stays byte-identical and selectable while a new one is staged beside it", () => {
		const old = assemblePackagedImage(assembleInput(newPackageRoot("old"), writeSources("old", "runtime-old", "// old host\n")));
		const stagedOld = stagePackagedImage({ sourceImageDir: old.imageDir, stagingRoot: stagingRoot() });
		expect(stagedOld.status).toBe("staged");
		if (stagedOld.status !== "staged") return;
		const oldFingerprint = fingerprintPackagedImage(stagedOld.imageDir);

		const next = assemblePackagedImage(assembleInput(newPackageRoot("new"), writeSources("new", "runtime-new", "// new host\n")));
		const stagedNew = stagePackagedImage({ sourceImageDir: next.imageDir, stagingRoot: stagingRoot() });
		expect(stagedNew.status).toBe("staged");
		if (stagedNew.status !== "staged") return;

		expect(stagedNew.tag).not.toBe(stagedOld.tag);
		expect(fingerprintPackagedImage(stagedOld.imageDir)).toBe(oldFingerprint);
		expect(listPackagedImages(stagingRoot()).ok.map((entry) => entry.tag).sort()).toEqual([stagedOld.tag, stagedNew.tag].sort());

		const rolledBack = selectPackagedImage(stagingRoot(), { tag: stagedOld.tag });
		expect(rolledBack.status).toBe("selected");
		if (rolledBack.status === "selected") {
			expect(rolledBack.entrypointPath).toBe(stagedOld.entrypointPath);
			expect(fingerprintPackagedImage(rolledBack.imageDir)).toBe(oldFingerprint);
		}
	});

	test("refuses to stage a corrupt source and leaves nothing visible", () => {
		const image = assemblePackagedImage(assembleInput(newPackageRoot("badsource"), writeSources("badsource")));
		writeFileSync(image.entrypointPath, "console.log('tampered');\n");

		const result = stagePackagedImage({ sourceImageDir: image.imageDir, stagingRoot: stagingRoot() });
		expect(result.status).toBe("failed");
		expect(listPackagedImages(stagingRoot()).ok).toHaveLength(0);
	});
});

describe("cross-platform images", () => {
	test("an image built for another OS is rejected rather than adapted", () => {
		const packageRoot = newPackageRoot("wrong-os");
		assemblePackagedImage(assembleInput(packageRoot, writeSources("wrong-os"), { os: "darwin", arch: "arm64" }));

		const discovered = discoverPackagedImage(packageRoot, { os: "linux", arch: "arm64" });
		expect(discovered.status).toBe("partial");
		if (discovered.status === "partial") expect(discovered.reason).toMatch(/os is darwin, expected linux/);
	});
});
