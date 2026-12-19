import { spawnSync } from "node:child_process";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

// Bun.spawn is stubbed under vitest, so the probes run the real tmux file on disk through node.
vi.mock("../../spawn", () => ({
	spawn: vi.fn((cmd: string[]) => {
		const out = spawnSync(cmd[0], cmd.slice(1), { encoding: "utf8" });
		if (out.error) throw out.error;
		return { pid: 1, kill: vi.fn(), exited: Promise.resolve(out.status ?? 1), stdout: out.stdout, stderr: out.stderr };
	}),
	spawnSync: vi.fn(),
}));

// stopServer unlinks the socket file; the default name is the live `dev3` server's, so nothing may reach the disk.
const removeTmuxSocketFile = vi.hoisted(() => vi.fn(() => true));
vi.mock("../socket-files", async (importOriginal) => ({
	...(await importOriginal<typeof import("../socket-files")>()),
	removeTmuxSocketFile,
}));

const recorded = vi.hoisted(() => ({ mismatch: null as { clientVersion: string; serverVersion: string } | null }));
vi.mock("../binary", async (importOriginal) => ({
	...(await importOriginal<typeof import("../binary")>()),
	getTmuxServerVersionMismatch: () => recorded.mismatch,
	clearTmuxServerVersionMismatch: () => {
		recorded.mismatch = null;
	},
}));

import { setTmuxBinary } from "../binary";
import { TmuxClient } from "../client";

let root: string;
let bundleTmux: string;
/** The version the running server holds in memory, whatever happens to files on disk. */
let serverVersionFile: string;

/** A stand-in tmux: `-V` answers its own version, `display-message` answers the running server's. */
function writeTmux(path: string, version: string): void {
	writeFileSync(
		path,
		`#!/bin/sh\nif [ "$1" = "-V" ]; then echo "tmux ${version}"; exit 0; fi\n` +
			`[ -f "${serverVersionFile}" ] || { echo "no server running on /tmp/x" >&2; exit 1; }\ncat "${serverVersionFile}"\n`,
	);
	chmodSync(path, 0o755);
}

/**
 * What an update, reinstall or fresh build does: a new file renamed over the bundle's tmux. Written beside
 * it first, so it cannot reuse the old inode (ext4 hands a freed one straight back to the next file).
 */
function replaceBundleTmux(version: string): void {
	const before = statSync(bundleTmux).ino;
	writeTmux(`${bundleTmux}.new`, version);
	renameSync(`${bundleTmux}.new`, bundleTmux);
	expect(statSync(bundleTmux).ino).not.toBe(before);
}

const client = new TmuxClient({ cwdExists: () => true, spawn: vi.fn() as never });

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-tmux-skew-"));
	const bundle = join(root, "dev-3.0.app/Contents/Resources/app/tmux");
	mkdirSync(bundle, { recursive: true });
	bundleTmux = join(bundle, "tmux");
	serverVersionFile = join(root, "server-version");
	writeFileSync(serverVersionFile, "3.6a\n");
	writeTmux(bundleTmux, "3.6a");
	setTmuxBinary(bundleTmux);
	recorded.mismatch = null;
	removeTmuxSocketFile.mockClear();
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

// The invariant <pr:2290> set and <pr:2440>/<pr:2562> broke: only a tmux VERSION change asks for a restart.
// See decisions/2026/12/18/restart-terminals-only-on-tmux-version-change.md.
describe("TmuxClient.serverVersionSkew", () => {
	it("stays quiet while the server runs the same tmux version", async () => {
		expect(await client.serverVersionSkew()).toBeNull();
	});

	it("stays quiet when an update replaced the tmux file with the same version (new inode)", async () => {
		replaceBundleTmux("3.6a");
		expect(await client.serverVersionSkew()).toBeNull();
	});

	it("stays quiet when the server's hardlink mirror outlived its bundle (k1) and the version is the same", async () => {
		const mirror = join(root, "tmux-host", String(statSync(bundleTmux).ino));
		mkdirSync(mirror, { recursive: true });
		linkSync(bundleTmux, join(mirror, "tmux"));
		replaceBundleTmux("3.6a");
		expect(statSync(join(mirror, "tmux")).nlink).toBe(1);
		expect(await client.serverVersionSkew()).toBeNull();
	});

	it("stays quiet when the tmux file is deleted: an unreadable version is no alarm", async () => {
		rmSync(bundleTmux);
		expect(await client.serverVersionSkew()).toBeNull();
	});

	it("stays quiet when the running server's version cannot be read", async () => {
		replaceBundleTmux("3.7");
		rmSync(serverVersionFile);
		expect(await client.serverVersionSkew()).toBeNull();
	});

	it("reports an update that brings another tmux version than the running server's", async () => {
		replaceBundleTmux("3.7");
		expect(await client.serverVersionSkew()).toEqual({ serverVersion: "3.6a", clientVersion: "3.7" });
	});
});

describe("TmuxClient.serverVersionMismatch", () => {
	// A launch diagnostic recorded at startup must not outlive the server it describes.
	it("forgets the recorded mismatch once the default server is stopped, but not for another socket", async () => {
		const spawn = vi.fn(() => ({ pid: 1, kill: vi.fn(), stdout: "", stderr: "", exited: Promise.resolve(0) }));
		const killer = new TmuxClient({ cwdExists: () => true, spawn: spawn as never });
		recorded.mismatch = { clientVersion: "3.7", serverVersion: "3.6a" };
		await killer.stopServer({ socket: "dev3-other-test" });
		expect(killer.serverVersionMismatch()).not.toBeNull();
		await killer.stopServer();
		expect(killer.serverVersionMismatch()).toBeNull();
		expect(removeTmuxSocketFile.mock.calls).toEqual([["dev3-other-test"], ["dev3"]]);
	});

	it("keeps the mismatch when the kill is refused", async () => {
		const spawn = vi.fn(() => ({ pid: 1, kill: vi.fn(), stdout: "", stderr: "permission denied", exited: Promise.resolve(1) }));
		const killer = new TmuxClient({ cwdExists: () => true, spawn: spawn as never });
		recorded.mismatch = { clientVersion: "3.7", serverVersion: "3.6a" };
		await expect(killer.stopServer()).rejects.toThrow();
		expect(killer.serverVersionMismatch()).not.toBeNull();
	});
});
