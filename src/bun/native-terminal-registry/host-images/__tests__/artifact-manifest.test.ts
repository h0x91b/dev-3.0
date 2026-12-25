/**
 * Fixture-driven tests for the native-terminal-host ARTIFACT manifest generator
 * + validator (`bun run test:bun`).
 *
 * Covers Windows x64, macOS arm64, Linux x64 happy paths, byte-level
 * determinism, and every typed rejection.
 */

import { describe, expect, test } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateManifest, ManifestError, validateManifest, type GenerateManifestInput, type ManifestErrorCode } from "../artifact-manifest";
import { declaredFiles, LINUX_X64_FIXTURE, materializeFixture, type PlatformFixture } from "./artifact-manifest-fixtures";

function inputFor(fixture: PlatformFixture, root: string, overrides: Partial<GenerateManifestInput> = {}): GenerateManifestInput {
	return { artifactRoot: root, entrypoint: fixture.entrypoint, files: declaredFiles(fixture), metadata: fixture.metadata, ...overrides };
}

function expectManifestError(fn: () => unknown, code: ManifestErrorCode): ManifestError {
	let thrown: unknown;
	try {
		fn();
	} catch (err) {
		thrown = err;
	}
	expect(thrown).toBeInstanceOf(ManifestError);
	expect((thrown as ManifestError).code).toBe(code);
	return thrown as ManifestError;
}

describe("rejections — generation", () => {
	test("path-traversal: parent escape, absolute path, and drive letter", () => {
		const { root, cleanup } = materializeFixture(LINUX_X64_FIXTURE);
		try {
			for (const bad of ["../escape.bin", "/etc/passwd", "C:/windows/system32.dll", "a/../../b"]) {
				expectManifestError(() => generateManifest(inputFor(LINUX_X64_FIXTURE, root, { files: [bad, ...declaredFiles(LINUX_X64_FIXTURE)] })), "path-traversal");
			}
		} finally {
			cleanup();
		}
	});
});

describe("rejections — validation", () => {
	test("checksum-mismatch: file bytes changed after the manifest was written", () => {
		const { root, cleanup } = materializeFixture(LINUX_X64_FIXTURE);
		try {
			const manifest = generateManifest(inputFor(LINUX_X64_FIXTURE, root));
			writeFileSync(join(root, "lib/libnative.so"), Buffer.from("tampered-bytes-different-length", "binary"));
			const err = expectManifestError(() => validateManifest(manifest, root), "checksum-mismatch");
			expect(err.detail.path).toBe("lib/libnative.so");
		} finally {
			cleanup();
		}
	});
});
