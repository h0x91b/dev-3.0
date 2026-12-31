/**
 * Packs an unpacked Windows build into the one file people download: `dev3-setup.exe`.
 *
 *   bun scripts/windows-installer/build.ts <bundle folder> <stable|canary> <output folder>
 *
 * The bundle folder is the tree the launch proof started, as for the zip. Inno Setup is part of GitHub's Windows image.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pngToIco from "png-to-ico";
import { formerWindowsDisplayName, windowsDisplayName, windowsInstallerName } from "../../src/shared/windows-names";

function compiler(): string {
	const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles].filter((root): root is string => !!root);
	const found = roots.map((root) => join(root, "Inno Setup 6", "ISCC.exe")).find((path) => existsSync(path));
	if (!found) throw new Error(`Inno Setup 6 is not installed (looked under ${roots.join(" and ")}). GitHub's windows-latest image carries it; elsewhere: winget install JRSoftware.InnoSetup`);
	return found;
}

/** The bundle's own `app.ico` is a PNG under another name, and Inno Setup refuses it. */
async function setupIcon(): Promise<string> {
	const path = join(mkdtempSync(join(tmpdir(), "dev3-setup-icon-")), "dev3.ico");
	writeFileSync(path, new Uint8Array(await pngToIco(resolve(import.meta.dirname, "../../icon.iconset/icon_256x256.png"))));
	return path;
}

export async function buildWindowsInstaller(bundleDir: string, channel: "stable" | "canary", outputDir: string, webview2Test = false): Promise<{ name: string; path: string; bytes: number }> {
	const source = resolve(bundleDir);
	const bundle = JSON.parse(readFileSync(join(source, "Resources", "version.json"), "utf8")) as { version: string; channel: string; identifier: string };
	if (bundle.channel !== channel) throw new Error(`${source} was built for channel ${bundle.channel}, not ${channel}`);
	const name = webview2Test ? windowsInstallerName(channel).replace(/\.exe$/, "-webview2-test.exe") : windowsInstallerName(channel);
	const defines = {
		SourceDir: source,
		Icon: await setupIcon(),
		Channel: channel,
		Identifier: bundle.identifier,
		Version: bundle.version,
		DisplayName: windowsDisplayName(channel),
		FormerName: formerWindowsDisplayName(channel),
		...(webview2Test ? { WebView2TestMissing: "1" } : {}),
	};
	const args = [...Object.entries(defines).map(([key, value]) => `/D${key}=${value}`), `/O${resolve(outputDir)}`, `/F${name.replace(/\.exe$/, "")}`, "/Qp", join(import.meta.dirname, "dev3.iss")];
	const result = spawnSync(compiler(), args, { stdio: "inherit" });
	if (result.status !== 0) throw new Error(`Inno Setup failed (exit ${result.status ?? result.error?.message})`);
	const path = join(resolve(outputDir), name);
	const bytes = statSync(path).size;
	console.log(`Built ${name} (${(bytes / 1024 / 1024).toFixed(1)} MB)`);
	return { name, path, bytes };
}

if (import.meta.main) {
	const [bundleDir, channel, outputDir] = process.argv.slice(2);
	if (!bundleDir || !outputDir || (channel !== "stable" && channel !== "canary")) {
		console.error("usage: build.ts <bundle folder> <stable|canary> <output folder>");
		process.exit(1);
	}
	await buildWindowsInstaller(bundleDir, channel, outputDir);
}
