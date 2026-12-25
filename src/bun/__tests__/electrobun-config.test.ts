import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import config, { MAC_USAGE_DESCRIPTIONS, publicAssetCopyEntries } from "../../../electrobun.config";
import { assertPackagedConptyRuntime } from "../../shared/native-terminal-runtime";

describe("electrobun macOS entitlements", () => {
	// Electrobun copies a string value verbatim into the signed entitlements, where the
	// hardened runtime reads it as "not granted": the mic was dead in every pane (#2495).
	it("grants microphone access as a real boolean, with the prompt text kept in Info.plist", () => {
		const entitlements = config.build.mac.entitlements;

		expect(entitlements["com.apple.security.device.audio-input"]).toBe(true);
		expect(MAC_USAGE_DESCRIPTIONS.NSMicrophoneUsageDescription).toBe(
			"Required for voice dictation in AI coding assistants",
		);
	});

	it("never declares a hardened-runtime gate with a non-boolean value", () => {
		const gates = Object.entries(config.build.mac.entitlements).filter(
			([key]) => key.startsWith("com.apple.security.device.") || key.startsWith("com.apple.security.cs."),
		);

		expect(gates.length).toBeGreaterThan(0);
		for (const [key, value] of gates) expect(typeof value, key).toBe("boolean");
	});

	it("writes the usage text in postBuild on macOS, before Electrobun signs the bundle", () => {
		const hook = readFileSync(fileURLToPath(new URL("../../../scripts/package-native-host.ts", import.meta.url)), "utf8");

		expect(config.scripts.postBuild).toBe("./scripts/package-native-host.ts");
		expect(hook).toContain('process.env.ELECTROBUN_OS === "macos") await import("./apply-mac-usage-descriptions")');
	});
});

describe("electrobun bundled resources", () => {
	it("ships the artifact starter and the freeze observer without a repository checkout", () => {
		expect(config.build.copy["src/assets/artifact-template"]).toBe("artifact-template");
		expect(config.build.copy["src/bun/freeze-diagnostics"]).toBe("freeze-diagnostics");
		for (const name of ["worker.ts", "protocol.ts", "monitor.ts", "capture.ts"]) {
			expect(readdirSync(fileURLToPath(new URL("../freeze-diagnostics", import.meta.url)))).toContain(name);
		}
	});

	it("ships each worker as the bundle build-cli writes, at the path its host entries load", () => {
		expect(config.build.copy["dist/workers"]).toBe("workers");
		const buildCli = readFileSync(fileURLToPath(new URL("../../../scripts/build-cli.ts", import.meta.url)), "utf-8");
		const read = (entry: string) => readFileSync(fileURLToPath(new URL(entry, import.meta.url)), "utf-8");
		const workerSources = readdirSync(fileURLToPath(new URL("../workers", import.meta.url)));
		expect(buildCli).toContain('"--outdir", "dist/workers"');
		const workers: Array<[string, string[], string?]> = [
			["conversation-handoff-worker", ["../index.ts"]],
			["clonefile-worker", ["../index.ts"]],
			["clipboard-image-worker", ["../index.ts"], "cause: Linux clipboard reads fell back to the host thread in packaged builds. fix: configureClipboardImageWorker with the workers/ path"],
			["background-commands-worker", ["../index.ts"], "cause: a background command's output is read on the host thread in packaged builds. fix: configureCommandThread with the workers/ path"],
			["agent-usage-worker", ["../index.ts"], "cause: usage scans run on the host thread in packaged builds. fix: configureAgentUsageWorker with the workers/ path"],
			["stall-watch-worker", ["../index.ts"], "cause: stalls are logged without a stack in packaged builds. fix: startStallWatch with the workers/ path"],
		];
		for (const [worker, entries, hint] of workers) {
			expect(workerSources).toContain(`${worker}.ts`);
			if (worker !== "conversation-handoff-worker") expect(buildCli).toContain(`"src/bun/workers/${worker}.ts"`);
			for (const entry of entries) expect(read(entry), hint ?? `${worker} in ${entry}`).toContain(`"workers", "${worker}.js"`);
		}
		// Headless takes the workers/ folder from headless-views.ts, which knows both layouts.
		for (const worker of ["conversation-handoff-worker", "clonefile-worker", "worktree-cleanup-worker", "agent-usage-worker", "background-commands-worker"]) {
			expect(read("../headless-entry.ts"), `${worker} in headless-entry.ts`).toContain(`resolve(workersDir, "${worker}.js")`);
		}
		expect(read("../headless-views.ts")).toContain('workersDir: join(dir, "workers")');
		expect(read("../headless-views.ts")).toContain('workersDir: resolve(dir, "..", "workers")');
	});

	// The copy map is an allow-list, so a public asset absent from it is served as
	// the SPA index.html instead of itself. That shipped twice: the favicons, then
	// sw.js + manifest.webmanifest, which silently killed Web Push in every
	// packaged build. This fails on the next asset dropped into public/.
	it("copies every src/mainview/public asset into the packaged views root", () => {
		const publicDir = fileURLToPath(new URL("../../mainview/public/", import.meta.url));
		const assets = readdirSync(publicDir).filter((name) => !name.startsWith("."));

		expect(assets).toContain("sw.js");
		expect(assets).toContain("manifest.webmanifest");
		const copy = config.build.copy as Record<string, string>;
		for (const name of assets) {
			expect(copy[`dist/${name}`]).toBe(`views/mainview/${name}`);
		}
	});

	// This module is bundled INTO the app (src/bun/index.ts imports it for the
	// version and the CLI binary name), so it is evaluated again at app boot,
	// where there is no src/. An unguarded scan threw ENOENT and killed the boot.
	it("returns an empty map instead of throwing where src/ does not exist", () => {
		expect(publicAssetCopyEntries("/dev3-no-such-public-dir")).toEqual({});
	});
});

describe("electrobun packaged Bun runtime", () => {
	it("pins the global app runtime at or above the ConPTY floor and packages a native host on every platform", () => {
		expect(config.build).toHaveProperty("bunVersion");
		expect(assertPackagedConptyRuntime(config.build.bunVersion)).toBe(config.build.bunVersion);
		// This used to assert preBuild was ABSENT. The invariant it protected is that
		// host packaging and its proof stay in postBuild/postPackage — so preBuild is
		// pinned to the one thing it may do: clearing the build folder before
		// electrobun's own un-retried wipe of it (Windows EBUSY, decision
		// 217-windows-build-folder-freed-before-electrobun-wipes-it).
		expect(config.scripts.preBuild).toBe("./scripts/free-build-folder.ts");
		expect(config.scripts.postBuild).toBe("./scripts/package-native-host.ts");
		expect(config.build.copy["dist/native"]).toBe("native");
		// The production build must not depend on the removable detached-PTY prototype.
		const source = readFileSync(fileURLToPath(new URL("../../../electrobun.config.ts", import.meta.url)), "utf8");
		expect(source).not.toContain("prototypes/detached-pty");
	});
});

describe("electrobun FFI callbacks accept Bun 1.4 cstring arguments", () => {
	// Bun 1.4 hands `FFIType.cstring` callback arguments over as JS strings, and
	// `new CString(string)` throws "ptr must be a number" — every renderer→bun RPC
	// would die. Our patch routes them through ffiCStringToString.
	// See decisions/2026/12/21/package-bun-1-4-5.md.
	it("the installed native bindings never wrap a callback argument in new CString", () => {
		const source = readFileSync(
			fileURLToPath(new URL("../../../node_modules/electrobun/dist/api/bun/proc/native.ts", import.meta.url)),
			"utf8",
		);
		const code = source.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
		expect(code).toContain("export function ffiCStringToString(value: unknown): string {");
		expect(code.match(/new CString\(/g)).toEqual(["new CString("]);
		expect(code).toContain("const rawMessage = ffiCStringToString(msg).trim();");
	});
});

describe("electrobun 3D engines stay out of the bundles", () => {
	// electrobun/bun re-exports three and @babylonjs/core as namespaces, which no
	// bundler can tree-shake: 11 MB in the main bundle and the CLI each. Our patch
	// drops them; an electrobun bump that loses the patch must fail here, not ship.
	// See decisions/2026/10/22/strip-electrobun-3d-engines.md.
	const electrobunApi = () =>
		readFileSync(fileURLToPath(new URL("../../../node_modules/electrobun/dist/api/bun/index.ts", import.meta.url)), "utf8");

	it("neither the installed electrobun/bun entry nor dev3 code reaches three or @babylonjs/core", () => {
		const source = electrobunApi();
		expect(source).toContain("export {");
		expect(source).not.toMatch(/from\s+["']three["']/);
		expect(source).not.toMatch(/from\s+["']@babylonjs\/core["']/);
		// dev3 code never reaches for the stripped namespaces.
		for (const entry of ["../index.ts", "../window-manager.ts"]) {
			const own = readFileSync(fileURLToPath(new URL(entry, import.meta.url)), "utf8");
			expect(own).not.toMatch(/Electrobun\.(three|babylon)\b/);
		}
	});
});
