import { existsSync, readdirSync } from "node:fs";
import type { ElectrobunConfig } from "electrobun";
import { PACKAGED_BUN_VERSION } from "./src/shared/native-terminal-runtime";
import { RELEASE_BASE_URL } from "./src/shared/release-feed";

/**
 * Info.plist privacy-prompt text that cannot ride on its entitlement: Electrobun
 * copies a string entitlement value verbatim into the signed entitlements, so the
 * entitlement is `true` and this text is written by scripts/apply-mac-usage-descriptions.ts.
 */
export const MAC_USAGE_DESCRIPTIONS: Record<string, string> = {
	NSMicrophoneUsageDescription: "Required for voice dictation in AI coding assistants",
};

/**
 * Vite copies `src/mainview/public/*` to the dist root, but `copy` below is an
 * allow-list, so anything missing from it never reaches the bundle and the
 * remote server answers the SPA index.html instead — a service worker served as
 * text/html cannot register, which killed Web Push in every packaged build. The
 * list is read off disk so a new public asset can never be forgotten again.
 *
 * This module is also bundled INTO the app (src/bun/index.ts imports it), where
 * `src/` does not exist and the map is never consumed — hence the existsSync
 * guard rather than a throw. The build-time contents are asserted in
 * src/bun/__tests__/electrobun-config.test.ts.
 */
export function publicAssetCopyEntries(
	dir: URL | string = new URL("src/mainview/public/", import.meta.url),
): Record<string, string> {
	if (!existsSync(dir)) return {};
	return Object.fromEntries(
		readdirSync(dir)
			.filter((name) => !name.startsWith("."))
			.sort()
			.map((name) => [`dist/${name}`, `views/mainview/${name}`]),
	);
}

/** Windows refuses to execute an extensionless binary, so the packaged CLI keeps `.exe`. */
export function cliBinaryName(platform: NodeJS.Platform = process.platform): string {
	return platform === "win32" ? "dev3.exe" : "dev3";
}

/** `copy` is a flat map with no per-platform section, so the entry is picked here. */
export function cliCopyEntry(platform: NodeJS.Platform = process.platform): [string, string] {
	const name = cliBinaryName(platform);
	return [`dist/${name}`, `cli/${name}`];
}

const [cliCopySource, cliCopyDestination] = cliCopyEntry();

export default {
	app: {
		name: "dev-3.0",
		identifier: "dev3.electrobun.dev",
		version: "1.70.0",
		// Inbound deep links: `dev3://task/<id>`, `dev3://project/<id>`,
		// `dev3://new-task?project=<id>&text=<…>`. Electrobun writes CFBundleURLTypes
		// into Info.plist; macOS only registers it when the app lives in
		// /Applications. Handled in src/bun/index.ts (open-url). See decisions/2026/08/04/dev3-url-scheme-deep-links.md.
		urlSchemes: ["dev3"],
	},
	runtime: {
		// Standard macOS behavior: closing the last window does NOT quit the app —
		// it stays alive in the dock and is reopened via the `reopen` event.
		// Quitting goes through the `before-quit` gate (Cmd+Q / menu / dock Quit);
		// if no window is open at that point we reopen one to host the React quit
		// confirmation dialog.
		exitOnLastWindowClosed: false,
	},
	release: {
		baseUrl: RELEASE_BASE_URL,
	},
	build: {
		// Global across Electrobun platforms: decisions/2026/07/22/package-conpty-capable-bun.md,
		// and why 1.4.5: decisions/2026/12/21/package-bun-1-4-5.md.
		bunVersion: PACKAGED_BUN_VERSION,
		mac: {
			bundleCEF: false,
			icons: "icon.iconset",
			codesign: false,
			notarize: false,
			entitlements: {
				// A boolean gate: a string value reads as "not granted" under the hardened
				// runtime. The prompt text is MAC_USAGE_DESCRIPTIONS, applied in postBuild.
				"com.apple.security.device.audio-input": true,
				"com.apple.security.files.desktop.read-write":
					"dev-3.0 manages git worktrees and terminals for projects on your Desktop.",
				"com.apple.security.files.downloads.read-write":
					"dev-3.0 resolves file paths when you drag and drop files into the app.",
				"com.apple.security.files.user-selected.read-write":
					"dev-3.0 accesses project folders you choose to manage tasks and worktrees.",
			},
		},
		// Vite builds to dist/, we copy from there
		copy: {
			"dist/index.html": "views/mainview/index.html",
			"dist/assets": "views/mainview/assets",
			...publicAssetCopyEntries(),
			"changelog.json": "changelog.json",
			[cliCopySource]: cliCopyDestination,
			"src/assets/sounds": "sounds",
			"src/bun/freeze-diagnostics": "freeze-diagnostics",
			// Handoff transcript parser, bundled by scripts/build-cli.ts — see
			// decisions/2026/09/25/parse-handoff-transcripts-off-the-host-thread.md.
			"dist/workers": "workers",
			"src/assets/artifact-template": "artifact-template",
			// macOS notification-click shim (empty dir on Linux) — see decisions/2026/07/05/native-notification-click-shim.md.
			"dist/native": "native",
			// Bundled self-contained tmux + license notices (empty dir on Linux and
			// on dev machines without a local tmux build) — see decisions/2026/07/16/bundle-tmux-macos.md.
			"dist/tmux": "tmux",
			// Pinned proxy sidecar for the model catalog + its licence notices (empty
			// dir when scripts/fetch-bifrost.ts never ran — the app then says the
			// catalog is unavailable instead of crashing).
			"dist/bifrost": "bifrost",
			// The P2P mesh sidecar; an empty dir in stable builds while the mesh is a closed beta — see scripts/build-mesh-sidecar.ts.
			"dist/mesh": "mesh",
			// The pi SDK chunk for the own harness, imported only by workers/harness-worker.js
			// (empty dir when pi is not installed) — see scripts/build-harness-chunk.ts.
			"dist/harness": "harness",
		},
		linux: {
			bundleCEF: false,
			icon: "icon.iconset/icon_256x256.png",
		},
		win: {
			bundleCEF: false,
			icon: "icon.iconset/icon_256x256.png",
		},
	},
	scripts: {
		// preBuild clears the build folder before electrobun's own un-forced,
		// un-retried rmSync of it, which throws EBUSY on Windows. No-op elsewhere.
		preBuild: "./scripts/free-build-folder.ts",
		// postBuild assembles the versioned native host image into the bundle on
		// every platform, so it ships inside the update archive; postPackage
		// re-verifies the Windows image from the FINAL archive (no-op elsewhere).
		postBuild: "./scripts/package-native-host.ts",
		postPackage: "./scripts/verify-windows-conpty-update-archive.ts",
	},
} satisfies ElectrobunConfig;
