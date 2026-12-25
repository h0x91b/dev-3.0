/**
 * The Windows boot path up to the first window: home resolution, the CLI
 * transport carrier, the shell default, and the shell-free dev/start command chain.
 *
 * Everything asserted here runs BEFORE a window exists, so a regression is not a
 * degraded feature — it is an app that never draws.
 */

import { describe, expect, it } from "vitest";

import { resolveUserHome } from "../../shared/user-home";
import { descendantPids, parseProcessTable, treeKillCommand } from "../../../scripts/dev";
import { emitsUpdateArchive } from "../../shared/electrobun-build-env";
import { getSystemRequirements } from "../../shared/system-requirements";

const fakeOs = (home: string, tmp = "/fallback-tmp") => ({ homedir: () => home, tmpdir: () => tmp });

describe("resolveUserHome", () => {
	it("prefers $HOME, falls back to %USERPROFILE% normalised, never the old /tmp guess", () => {
		expect(resolveUserHome({ HOME: "/Users/arseny" }, fakeOs("/ignored"))).toBe("/Users/arseny");
		expect(resolveUserHome({ USERPROFILE: "C:\\Users\\arseny" }, fakeOs("C:\\ignored")))
			.toBe("C:/Users/arseny");
		const home = resolveUserHome({ USERPROFILE: "C:\\Users\\a" }, fakeOs("C:\\x"));
		expect(home).not.toContain("/tmp");
		expect(`${home}/.dev3.0/logs`).toBe("C:/Users/a/.dev3.0/logs");
	});
});

// Electrobun runs postPackage for `dev` too, where it emits no artifacts at all.
// Before this gate, `bun run dev` on Windows died inside the archive proof —
// after `electrobun build` had already succeeded — so the window never opened.
describe("update-archive proof gate", () => {
	it("skips the archive proof for the dev build only; release and unknown environments stay strict", () => {
		expect(emitsUpdateArchive("dev")).toBe(false);
		expect(emitsUpdateArchive("canary")).toBe(true);
		expect(emitsUpdateArchive("stable")).toBe(true);
		// Unset or unknown is never a silent no-op.
		expect(emitsUpdateArchive(undefined)).toBe(true);
		expect(emitsUpdateArchive("prod")).toBe(true);
		expect(emitsUpdateArchive("")).toBe(true);
	});
});

// tmux cannot be installed on Windows, so a REQUIRED tmux made the requirements
// gate permanently unpassable — the app was reachable only up to that screen.
// App.tsx passes when every requirement is `installed || optional`.
describe("system requirements per platform", () => {
	it("marks tmux optional on Windows so the gate can pass, without hiding it or offering macOS commands", () => {
		const requirements = getSystemRequirements("win32");
		const tmux = requirements.find((r) => r.id === "tmux");
		expect(tmux).toBeDefined();
		expect(tmux?.optional).toBe(true);
		expect(tmux?.installCommand).toBeUndefined();
		expect(tmux?.brewInstallable).toBe(false);
		// The gate App.tsx applies, with only git present.
		const withGitFound = requirements.map((r) => ({ ...r, installed: r.id === "git" }));
		expect(withGitFound.every((r) => r.installed || r.optional)).toBe(true);
		for (const req of requirements) {
			expect(req.installCommand ?? "", req.id).not.toMatch(/brew|xcode-select/);
			expect(req.brewInstallable, req.id).toBe(false);
		}
		expect(requirements.find((r) => r.id === "git")?.installCommand).toBe("winget install --id Git.Git -e");
	});
});

// Inserting scripts/dev.ts as a parent process broke Ctrl+C on Windows: the
// parent died, the electrobun child and the app grandchild were orphaned, and the
// app kept writing into a console that had already printed a new prompt.
describe("dev-loop shutdown", () => {
	it("tree-kills on Windows through %SystemRoot% taskkill, and needs no tree kill on POSIX", () => {
		// The app is a grandchild on Windows, so the whole tree goes.
		expect(treeKillCommand(4242, "win32", { SystemRoot: "C:\\Windows" })).toEqual([
			"C:\\Windows\\System32\\taskkill.exe", "/PID", "4242", "/T", "/F",
		]);
		expect(treeKillCommand(1, "win32", { WINDIR: "D:\\Win" })?.[0]).toBe("D:\\Win\\System32\\taskkill.exe");
		// Last resort only when Windows tells us nothing about its own root.
		expect(treeKillCommand(1, "win32", {})?.[0]).toBe("taskkill");
		// Ctrl+C reaches the process group on POSIX.
		expect(treeKillCommand(1, "darwin")).toBeNull();
		expect(treeKillCommand(1, "linux")).toBeNull();
	});
});

// Signalling the direct child does NOT cascade — verified on macOS, where after
// SIGINT the electrobun CLI processes died while the app launcher and the app
// itself survived and kept logging into the console. So POSIX needs a real walk.
describe("POSIX process-tree walk", () => {
	const table = [
		"    1     0",
		"  100     1",
		"  200   100",
		"  300   200",
		"  301   200",
		"  400     1",
	].join("\n");

	it("collects the subtree deepest first with the root last, and cannot loop on a cycle", () => {
		const pids = descendantPids(parseProcessTable(table), 100);
		expect(pids[pids.length - 1]).toBe(100);
		expect(pids).toEqual(expect.arrayContaining([200, 300, 301]));
		expect(pids).not.toContain(400);
		expect(pids).not.toContain(1);
		expect(descendantPids(parseProcessTable(table), 400)).toEqual([400]);
		expect(descendantPids([{ pid: 7, ppid: 7 }], 7)).toEqual([7]);
		expect(descendantPids([{ pid: 8, ppid: 9 }, { pid: 9, ppid: 8 }], 8).sort()).toEqual([8, 9]);
	});
});
