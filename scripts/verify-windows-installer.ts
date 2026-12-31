/**
 * Proves the one-file Windows installer the way a person uses it, on a throwaway CI machine:
 *
 *   bun scripts/verify-windows-installer.ts <dev3-setup.exe> <bundle folder it was packed from> <stable|canary>
 *
 * Install over an old dev3's shortcuts, wait for the page in the window, lose nothing to a failed and a cancelled
 * Setup, install over the running app, refuse to replace a newer version, uninstall while it runs. Pictures of every window go to artifacts/windows-installer/.
 *
 * It installs for real, into the real user profile, and stops dev3 processes. So it runs in GitHub Actions only.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildWindowsInstaller } from "./windows-installer/build";
import { formerWindowsDisplayName, windowsDisplayName } from "../src/shared/windows-names";

const READY_TIMEOUT_MS = 4 * 60_000;
const NO_WEBVIEW_CONTAINER = "Failed to create container";

if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true") {
	console.error("This proof installs and removes dev3 in the real user profile, so it runs only on a Windows runner of GitHub Actions.");
	process.exit(1);
}

const [setupArg, sourceArg, channel] = process.argv.slice(2);
assert.ok(setupArg && sourceArg && (channel === "stable" || channel === "canary"), "usage: verify-windows-installer.ts <setup.exe> <bundle folder> <stable|canary>");
const setup = resolve(setupArg);
const source = resolve(sourceArg);
const { identifier } = JSON.parse(readFileSync(join(source, "Resources", "version.json"), "utf8")) as { identifier: string };

// Both Setup and the shortcuts it installs can launch the packaged app.
process.env.DEV3_TELEMETRY = "off";
const env = process.env as Record<string, string>;
const base = join(env.LOCALAPPDATA, identifier, channel);
const app = join(base, "app");
const launcher = join(app, "bin", "launcher.exe");
const dev3Home = join(env.USERPROFILE, ".dev3.0");
const shots = resolve("artifacts", "windows-installer");
const work = join(tmpdir(), `dev3-installer-proof-${process.pid}`);
mkdirSync(shots, { recursive: true });
mkdirSync(work, { recursive: true });

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function powershell(script: string): string {
	const result = spawnSync(join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'; ${script}`], { encoding: "utf8", timeout: 60_000 });
	assert.equal(result.status, 0, `PowerShell failed: ${script}\n${result.stderr}`);
	return result.stdout.trim();
}
const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;

async function until<T>(what: string, probe: () => T | null | undefined | false, ms = 60_000): Promise<T> {
	const from = Date.now();
	for (;;) {
		const value = probe();
		if (value) return value;
		if (Date.now() - from > ms) throw new Error(`never within ${ms / 1000}s: ${what}`);
		await sleep(500);
	}
}

/** A picture is for people to look at; a runner that cannot take one does not fail the proof. */
function picture(name: string): void {
	try {
		powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [System.Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height; $g = [System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $i.Save(${quoted(join(shots, `${name}.png`))})`);
	} catch (error) {
		console.log(`::warning::no picture of ${name}: ${error}`);
	}
}

/** Explorer can go on drawing an icon whose file is gone, which only a picture shows. */
function desktopPicture(name: string): void {
	powershell("$s = New-Object -ComObject Shell.Application; $s.MinimizeAll(); Start-Sleep 2");
	picture(name);
	powershell("(New-Object -ComObject Shell.Application).UndoMinimizeALL(); Start-Sleep 2");
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const endTree = (pid: number) => void spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"]);
const appProcesses = () => powershell(`Get-Process | Where-Object { $_.Path -like ${quoted(`${app}\\*`)} } | ForEach-Object { "$($_.Name) $($_.Id)" }`).split(/\r?\n/).filter(Boolean);

/** Starts a window of Setup or the uninstaller, takes its picture and ends it, as if the person walked away. */
async function look(name: string, exe: string, args: string[]): Promise<void> {
	const child = spawn(exe, args, { stdio: "ignore" });
	await sleep(8000);
	picture(name);
	// The visible part is a child process, and it can outlive the one we started.
	if (child.pid) endTree(child.pid);
	powershell("Get-Process | Where-Object { $_.Path -like \"$env:TEMP\\is-*\" -or $_.Name -like '_unins*' } | Stop-Process -Force");
	await sleep(1000);
}

/** Runs Setup without questions; `/SILENT` still shows the progress window. The app it opens inherits the marker path. */
async function runSetup(run: string, shot?: string): Promise<{ code: number | null; marker: string }> {
	const marker = join(work, `${run}.json`);
	const log = join(shots, `${run}.log`);
	const child = spawn(setup, ["/SILENT", "/SUPPRESSMSGBOXES", `/LOG=${log}`], { stdio: "ignore", env: { ...env, DEV3_READY_MARKER_FILE: marker } });
	const ended = new Promise<number | null>((done, fail) => child.on("exit", done).on("error", fail));
	if (shot) {
		await sleep(4000);
		picture(shot);
	}
	const code = await ended;
	console.log(`${run}: Setup ended with ${code}`);
	return { code, marker };
}

/** The marker is written after the page in the window has loaded, so a window without a webview never gets here. */
async function ready(marker: string): Promise<number> {
	const nativeLog = join(app, "bin", "app.log");
	const found = await until(
		`the app wrote ${marker}`,
		() => {
			assert.ok(!existsSync(nativeLog) || !readFileSync(nativeLog, "utf8").includes(NO_WEBVIEW_CONTAINER), "the app opened a window without a webview container");
			return existsSync(marker) && (JSON.parse(readFileSync(marker, "utf8")) as { ready?: boolean; pid: number });
		},
		READY_TIMEOUT_MS,
	);
	assert.equal(found.ready, true);
	const path = powershell(`(Get-Process -Id ${found.pid}).Path`);
	assert.ok(path.toLowerCase().startsWith(`${app.toLowerCase()}\\`), `the window belongs to ${path}, not to the installed app`);
	return found.pid;
}

/** Counted, not looked up by an old pid: Windows gives a free pid to the next process within seconds. */
function onlyOneRuns(): void {
	const running = appProcesses();
	assert.equal(running.filter((line) => line.startsWith("launcher ")).length, 1, `expected one dev3, found: ${running.join(", ")}`);
}

const folders = powershell("[Environment]::GetFolderPath('DesktopDirectory'); [Environment]::GetFolderPath('Programs')").split(/\r?\n/);
const links = (name: string) => folders.map((folder) => join(folder, `${name}.lnk`));
const target = (link: string) => powershell(`(New-Object -ComObject WScript.Shell).CreateShortcut(${quoted(link)}).TargetPath`);
const current = links(windowsDisplayName(channel));
const former = links(formerWindowsDisplayName(channel));
const uninstallKey = () => powershell(`$k = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${identifier}.${channel}_is1'; if (Test-Path $k) { Get-ItemProperty $k | Select-Object DisplayName, DisplayVersion, Publisher, InstallLocation, UninstallString, DisplayIcon | ConvertTo-Json -Compress }`);

async function oneShortcutEach(): Promise<void> {
	await until("dev3 replaced the shortcuts of its former name", () => former.every((link) => !existsSync(link)) && current.every((link) => existsSync(link)));
	for (const link of current) assert.equal(target(link).toLowerCase(), launcher.toLowerCase(), link);
}

function tree(root: string): string[] {
	return readdirSync(root, { recursive: true }).map(String).filter((path) => statSync(join(root, path)).isFile()).sort();
}
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

function sameBytesAsTheBuild(): void {
	for (const path of tree(source)) {
		// The running app writes this one.
		if (path === join("bin", "app.log")) continue;
		assert.equal(hash(join(app, path)), hash(join(source, path)), `${path} differs from the build that was proven to start`);
	}
}

// ── What a person who unpacked an older zip has: data, and shortcuts under the former name ──
assert.ok(!existsSync(app), `${app} exists already`);
// The launch proof ran dev3 with another data folder, so to this one the shortcut it left would be a stranger's.
for (const link of [...current, ...former]) rmSync(link, { force: true });
const keep = join(dev3Home, "worktrees", "installer-proof", "keep.txt");
mkdirSync(join(keep, ".."), { recursive: true });
writeFileSync(keep, "work of the user");
const oldLauncher = join(work, "dev-3.0", "bin", "launcher.exe");
for (const link of former) powershell(`$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${quoted(link)}); $s.TargetPath = ${quoted(oldLauncher)}; $s.Save()`);
writeFileSync(join(dev3Home, "windows-shortcuts.json"), JSON.stringify({ desktop: { path: former[0], target: oldLauncher }, startMenu: { path: former[1], target: oldLauncher } }));

// ── First install ──
await look("1-setup-first-window", setup, []);
assert.ok(!existsSync(app), "looking at Setup installed something");
const first = await runSetup("2-install", "2-installing");
assert.equal(first.code, 0);
const firstPid = await ready(first.marker);
sameBytesAsTheBuild();
await oneShortcutEach();
await sleep(3000);
picture("3-dev3-opened-by-setup");
desktopPicture("3-one-icon");
const registered = uninstallKey();
console.log(`Installed apps entry: ${registered}`);
assert.ok(registered, "Windows does not list the app");

// ── Over the running app ──
const stale = join(app, "Resources", "only-in-the-old-version.txt");
writeFileSync(stale, "old");
await look("4-dev3-is-running", setup, ["/SILENT"]);
assert.ok(alive(firstPid) && existsSync(stale), "Setup changed something before it got an answer");

/** A Setup that did not finish leaves the installed copy as it was, and opens it again. */
async function nothingLost(run: string, setupRun: { code: number | null; marker: string }): Promise<number> {
	assert.notEqual(setupRun.code, 0, run);
	assert.ok(existsSync(stale) && !existsSync(join(base, "app-previous")), `${run}: the installed copy did not come back`);
	return ready(setupRun.marker);
}
const blocker = spawn("powershell.exe", ["-NoProfile", "-Command", "Start-Sleep 600"], { cwd: join(app, "Resources"), stdio: "ignore" });
await sleep(2000);
await nothingLost("folder in use", await runSetup("4-folder-in-use"));
if (blocker.pid) endTree(blocker.pid);

const cancelled = runSetup("4-cancelled");
await until("Setup is copying", () => existsSync(join(base, "app-previous")));
powershell(`$k = New-Object -ComObject WScript.Shell; Start-Sleep 1; if (-not $k.AppActivate(${quoted(`Setup - ${windowsDisplayName(channel)}`)})) { throw 'no Setup window' }; $k.SendKeys('{ESC}'); Start-Sleep 2`);
picture("4-cancel-question");
powershell("(New-Object -ComObject WScript.Shell).SendKeys('y')");
await nothingLost("cancelled", await cancelled);
onlyOneRuns();

const second = await runSetup("5-install-over-running");
assert.equal(second.code, 0);
const secondPid = await ready(second.marker);
onlyOneRuns();
assert.ok(!existsSync(stale), "a file of the old version survived");
assert.ok(!existsSync(join(base, "app-previous")), "the old version was left behind");
sameBytesAsTheBuild();
await oneShortcutEach();

// ── The app updated itself since this Setup was downloaded ──
const versionFile = join(app, "Resources", "version.json");
const newer = readFileSync(versionFile, "utf8").replace(/"version":"[^"]*"/, '"version":"99.0.0"');
writeFileSync(versionFile, newer);
const third = await runSetup("6-older-setup");
assert.notEqual(third.code, 0);
assert.equal(readFileSync(versionFile, "utf8"), newer, "an old Setup replaced a newer dev3");
assert.ok(alive(secondPid), "an old Setup closed a newer dev3");
await look("6-newer-is-installed", setup, []);

// ── Uninstall while it runs ──
const uninstaller = join(base, "uninstall", "unins000.exe");
await look("7-uninstall-question", uninstaller, []);
assert.ok(alive(secondPid), "the uninstaller closed dev3 before it got an answer");
const before = tree(dev3Home);
spawnSync(uninstaller, ["/SILENT", "/SUPPRESSMSGBOXES", `/LOG=${join(shots, "8-uninstall.log")}`], { stdio: "ignore" });
await until("the app folder is gone", () => !existsSync(app));
await until("Windows no longer lists the app", () => !uninstallKey());
await until("the shortcuts are gone", () => [...current, ...former].every((link) => !existsSync(link)));
assert.deepEqual(appProcesses(), []);
desktopPicture("8-uninstalled");
assert.equal(readFileSync(keep, "utf8"), "work of the user");
const missing = before.filter((path) => !existsSync(join(dev3Home, path)) && !/\.(tmp|lock|sock|port)$/.test(path));
assert.deepEqual(missing, [], "the uninstaller touched ~/.dev3.0");
console.log(`Left in ${base}: ${existsSync(base) ? readdirSync(base).join(", ") : "nothing"}`);

// Tiny throwaway Setup with no Evergreen. No permission to download, no launch of the placeholder.
const fixture = join(work, "no-webview2");
mkdirSync(join(fixture, "Resources"), { recursive: true });
mkdirSync(join(fixture, "bin"));
writeFileSync(join(fixture, "Resources", "version.json"), readFileSync(join(source, "Resources", "version.json")));
writeFileSync(join(fixture, "bin", "launcher.exe"), "not executable");
const testSetup = await buildWindowsInstaller(fixture, channel, work, true);
const testLog = join(shots, "9-no-webview2.log");
const silent = spawnSync(testSetup.path, ["/VERYSILENT", "/SUPPRESSMSGBOXES", `/LOG=${testLog}`], { timeout: 60_000 });
assert.equal(silent.status, 0, String(silent.error));
const output = readFileSync(testLog, "utf8");
assert.match(output, /WebView2: nothing offered, Setup is unattended/);
assert.doesNotMatch(output, /MicrosoftEdgeWebview2Setup\.exe|WebView2: the download|WebView2: the bootstrapper/i);
assert.equal(spawnSync(uninstaller, ["/VERYSILENT", "/SUPPRESSMSGBOXES"]).status, 0);
const unsigned = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
	resolve("scripts/windows-installer/verify-microsoft-signature.ps1"), "-Path", testSetup.path]);
assert.equal(unsigned.status, 1, "an unsigned installer must not pass the Microsoft signature check");
console.log("[windows-installer] no WebView2: unattended install, no download; unsigned file rejected");

rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
console.log("[windows-installer] installed, opened, replaced while running, kept a newer version, removed");
process.exit(0);
