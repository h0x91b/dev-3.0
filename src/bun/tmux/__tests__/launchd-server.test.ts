import { describe, expect, it } from "vitest";
import {
	type LaunchdServerDeps,
	buildLaunchdPlist,
	ensureLaunchdServer,
	launchdLabel,
	usesLaunchdServer,
} from "../launchd-server";

const BUNDLED = "/Applications/dev-3.0.app/Contents/Resources/app/tmux/tmux";
const SHIM = "/Users/u/.dev3.0/bin/tmux";
const MIRRORS = "/Users/u/.dev3.0/tmux-host";
const MIRRORED = (key: number) => `${MIRRORS}/${key}/dev-3.0.app/Contents/Resources/app/tmux/tmux`;
const OPTS = { binary: BUNDLED, socket: "dev3", configFile: "/tmp/dev3-tmux.conf", cwd: "/Users/u/.dev3.0", env: { PATH: "/bin" } };

type Probe = "alive" | "absent" | "timeout" | "weird";

const LABEL = launchdLabel("/tmp/tmux-502/dev3");

function fakeDeps(over: {
	probes?: Probe[];
	bootstrapExit?: number;
	bootstrapTimesOut?: boolean;
	runningJobPid?: number;
	writeThrows?: boolean;
	platform?: NodeJS.Platform;
	fileLimits?: { soft: number; hard: number | null } | null;
	/** Inodes by path; a path not listed has none. */
	inodes?: Record<string, number>;
	linkThrows?: boolean;
	/** Entries of the mirror root; `inUse` puts the name, as an inode, in a running tmux's program text. */
	mirrors?: Record<string, { ageMs: number; inUse: boolean }>;
	/** Mirror keys whose build finished (their completion marker exists). */
	completeMirrors?: number[];
	tmuxScan?: "timeout" | "error";
	removeThrows?: string;
} = {}) {
	const probes = [...(over.probes ?? ["absent", "alive"])];
	const calls: string[][] = [];
	const timeouts: unknown[] = [];
	const files = new Map<string, string>();
	const removed: string[] = [];
	const signals: [number, string][] = [];
	const links: [string, string][] = [];
	const deferred: (() => Promise<void>)[] = [];
	const lsofCalls: [string[], number][] = [];
	const inodes = new Map(Object.entries(over.inodes ?? {}));
	let clock = 1_000_000_000;
	const deps: LaunchdServerDeps = {
		platform: over.platform ?? "darwin",
		uid: 502,
		spawnSync: (cmd, opts) => {
			calls.push(cmd);
			if (cmd[0] === "launchctl") {
				timeouts.push(opts?.timeout);
				if (cmd[1] === "print") {
					return over.runningJobPid
						? { exitCode: 0, stdout: new TextEncoder().encode(`state = running\n\tpid = ${over.runningJobPid}\n`) }
						: { exitCode: 113 };
				}
				if (cmd[1] === "bootstrap" && over.bootstrapTimesOut) return { exitCode: null, exitedDueToTimeout: true };
				return { exitCode: cmd[1] === "bootstrap" ? over.bootstrapExit ?? 0 : 0 };
			}
			const probe = probes.length > 1 ? probes.shift()! : probes[0];
			if (probe === "alive") return { exitCode: 0 };
			if (probe === "timeout") return { exitCode: null, exitedDueToTimeout: true };
			const msg = probe === "absent" ? "no server running on /private/tmp/tmux-502/dev3" : "something else";
			return { exitCode: 1, stderr: new TextEncoder().encode(msg) };
		},
		makePrivateDir: () => "/tmp/dev3-launchd-abc123",
		writeFile: (path, contents) => {
			if (over.writeThrows) throw new Error("EEXIST");
			files.set(path, contents);
		},
		removeDir: (path) => {
			if (path === over.removeThrows) throw new Error("EACCES");
			removed.push(path);
		},
		sleep: (ms) => { clock += ms; },
		now: () => clock,
		signal: (pid, signal) => signals.push([pid, signal]),
		fileLimits: () => over.fileLimits === undefined ? { soft: 1050880, hard: null } : over.fileLimits,
		realpath: (path) => (path === SHIM ? BUNDLED : path.startsWith("/") ? path : null),
		pathExists: (path) =>
			path.endsWith("/complete")
				? files.has(path) || (over.completeMirrors ?? []).some((key) => path === `${MIRRORS}/${key}/complete`)
				: true,
		inode: (path) => inodes.get(path) ?? null,
		mirrorRoot: () => MIRRORS,
		linkTree: (src, dst) => {
			if (over.linkThrows) throw new Error("EXDEV: cross-device link not permitted");
			links.push([src, dst]);
			inodes.set(dst + "/Contents/Resources/app/tmux/tmux", inodes.get(BUNDLED)!);
		},
		listDir: (path) => (path === MIRRORS ? Object.keys(over.mirrors ?? {}) : []),
		mtimeMs: (path) => {
			const mirror = over.mirrors?.[path.slice(MIRRORS.length + 1)];
			return mirror ? clock - mirror.ageMs : null;
		},
		defer: (task) => deferred.push(task),
		lsof: async (args, timeoutMs) => {
			lsofCalls.push([args, timeoutMs]);
			if (over.tmuxScan === "timeout") return null;
			if (over.tmuxScan === "error") return { exitCode: 1, stdout: "" };
			const inUse = Object.entries(over.mirrors ?? {}).filter(([, m]) => m.inUse).map(([name]) => `ftxt\ni${name}\n`);
			return { exitCode: 0, stdout: `p4242\n${inUse.join("")}ftxt\ni9\n` };
		},
	};
	const launchctl = () => calls.filter((c) => c[0] === "launchctl").map((c) => c.slice(0, 2).join(" "));
	const runDeferred = () => Promise.all(deferred.splice(0).map((task) => task()));
	return { deps, calls, timeouts, files, removed, signals, links, deferred, runDeferred, launchctl, lsofCalls };
}

describe("usesLaunchdServer", () => {
	it("only applies to a tmux inside an app bundle on macOS", () => {
		expect(usesLaunchdServer("darwin", BUNDLED)).toBe(true);
		expect(usesLaunchdServer("darwin", "/opt/homebrew/bin/tmux")).toBe(false);
		expect(usesLaunchdServer("darwin", "tmux")).toBe(false);
		expect(usesLaunchdServer("linux", BUNDLED)).toBe(false);
	});
});

describe("buildLaunchdPlist", () => {
	it("runs the server in the foreground on the given socket and config", () => {
		const plist = buildLaunchdPlist({ ...OPTS, label: LABEL });
		expect(plist).toContain(`<key>Label</key><string>${LABEL}</string>`);
		expect(plist).toMatch(/<string>-D<\/string>\s*<string>-L<\/string>\s*<string>dev3<\/string>\s*<string>-f<\/string>\s*<string>\/tmp\/dev3-tmux.conf<\/string>/);
		expect(plist).toContain(`<key>WorkingDirectory</key><string>/Users/u/.dev3.0</string>`);
		expect(plist).toContain(`<key>ProcessType</key><string>Interactive</string>`);
		expect(plist).toContain(`<key>RunAtLoad</key><true/>`);
	});

	it("escapes XML and drops variables XML cannot carry", () => {
		const plist = buildLaunchdPlist({
			...OPTS,
			label: "x",
			env: { A: `a<b>&"c"`, BAD: "bell\u0007", UNSET: undefined },
		});
		expect(plist).toContain(`<key>A</key><string>a&lt;b&gt;&amp;&quot;c&quot;</string>`);
		expect(plist).not.toContain("BAD");
		expect(plist).not.toContain("UNSET");
	});

	it("carries the app's open-file limits, which panes would otherwise get from launchd (256)", () => {
		const plist = buildLaunchdPlist({ ...OPTS, label: "x", fileLimits: { soft: 1050880, hard: 2000000 } });
		expect(plist).toContain(`<key>SoftResourceLimits</key><dict><key>NumberOfFiles</key><integer>1050880</integer></dict>`);
		expect(plist).toContain(`<key>HardResourceLimits</key><dict><key>NumberOfFiles</key><integer>2000000</integer></dict>`);
		const unlimitedHard = buildLaunchdPlist({ ...OPTS, label: "x", fileLimits: { soft: 4096, hard: null } });
		expect(unlimitedHard).toContain("<integer>4096</integer>");
		expect(unlimitedHard).not.toContain("HardResourceLimits");
		expect(buildLaunchdPlist({ ...OPTS, label: "x", fileLimits: null })).not.toContain("ResourceLimits");
	});

	it("keys the label by the socket path, so same-named sockets in two TMUX_TMPDIRs never share a job", () => {
		expect(LABEL).toMatch(/^dev3\.tmux\.dev3\.[0-9a-f]{8}$/);
		expect(launchdLabel("/other/tmux-502/dev3")).not.toBe(LABEL);
		expect(launchdLabel("/tmp/tmux-502/dev3 x")).toMatch(/^dev3\.tmux\.dev3_x\.[0-9a-f]{8}$/);
	});
});

describe("ensureLaunchdServer", () => {
	it("skips non-bundled binaries without running anything", () => {
		const f = fakeDeps();
		expect(ensureLaunchdServer({ ...OPTS, binary: "/opt/homebrew/bin/tmux" }, f.deps)).toBe("skipped");
		expect(ensureLaunchdServer(OPTS, fakeDeps({ platform: "linux" }).deps)).toBe("skipped");
		expect(f.calls).toEqual([]);
	});

	it("follows the ~/.dev3.0/bin shim into the bundle and launches the real binary", () => {
		const f = fakeDeps({ probes: ["absent", "alive"] });
		expect(ensureLaunchdServer({ ...OPTS, binary: SHIM }, f.deps)).toBe("started");
		const plist = [...f.files.values()][0];
		expect(plist).toContain(`<string>${BUNDLED}</string>`);
		expect(plist).not.toContain(SHIM);
	});

	it("never touches launchd when a server is alive or the probe is inconclusive", () => {
		for (const probe of ["alive", "timeout", "weird"] as const) {
			const f = fakeDeps({ probes: [probe] });
			expect(ensureLaunchdServer(OPTS, f.deps)).toBe("skipped");
			expect(f.launchctl()).toEqual([]);
		}
	});

	it("clears a stale job, bootstraps from a private dir, waits for the server and removes the dir", () => {
		const f = fakeDeps({ probes: ["absent", "absent", "alive"] });
		expect(ensureLaunchdServer(OPTS, f.deps)).toBe("started");
		expect(f.launchctl()).toEqual(["launchctl print", "launchctl bootout", "launchctl bootstrap"]);
		const bootstrap = f.calls.find((c) => c[1] === "bootstrap")!;
		expect(bootstrap[2]).toBe("gui/502");
		expect(bootstrap[3]).toBe(`/tmp/dev3-launchd-abc123/${LABEL}.plist`);
		expect(f.files.get(bootstrap[3])).toContain("<key>PATH</key><string>/bin</string>");
		expect(f.files.get(bootstrap[3])).toContain("<integer>1050880</integer>");
		expect(f.removed).toEqual(["/tmp/dev3-launchd-abc123"]);
		// Every launchctl call is bounded by a timeout.
		expect(f.timeouts.length).toBeGreaterThan(0);
		expect(f.timeouts.every((t) => typeof t === "number" && t > 0)).toBe(true);

		// The label follows TMUX_TMPDIR from the server env.
		const other = fakeDeps();
		ensureLaunchdServer({ ...OPTS, env: { PATH: "/bin", TMUX_TMPDIR: "/other" } }, other.deps);
		const bootout = other.calls.find((c) => c[1] === "bootout")!;
		expect(bootout[2]).toBe(`gui/502/${launchdLabel("/other/tmux-502/dev3")}`);
	});

	it("falls back, unloads the job and removes the plist when bootstrap times out or fails", () => {
		const f = fakeDeps({ bootstrapTimesOut: true });
		expect(ensureLaunchdServer(OPTS, f.deps)).toBe("fallback");
		expect(f.launchctl()).toEqual(["launchctl print", "launchctl bootout", "launchctl bootstrap", "launchctl bootout"]);
		expect(f.removed).toHaveLength(1);

		const failed = fakeDeps({ bootstrapExit: 5 });
		expect(ensureLaunchdServer(OPTS, failed.deps)).toBe("fallback");
		expect(failed.removed).toHaveLength(1);
	});

	it("never boots out a running job whose socket file went missing; asks it to recreate the socket", () => {
		const f = fakeDeps({ probes: ["absent", "alive"], runningJobPid: 4242 });
		expect(ensureLaunchdServer(OPTS, f.deps)).toBe("skipped");
		expect(f.signals).toEqual([[4242, "SIGUSR1"]]);
		expect(f.launchctl()).toEqual(["launchctl print"]);

		// ...and leaves it alone even when it does not answer after SIGUSR1.
		const silent = fakeDeps({ probes: ["absent"], runningJobPid: 4242 });
		expect(ensureLaunchdServer(OPTS, silent.deps)).toBe("fallback");
		expect(silent.launchctl()).toEqual(["launchctl print"]);
	});

	it("falls back instead of throwing when the plist cannot be written", () => {
		const f = fakeDeps({ writeThrows: true });
		expect(ensureLaunchdServer(OPTS, f.deps)).toBe("fallback");
		expect(f.launchctl()).toEqual(["launchctl print", "launchctl bootout"]);
	});

	it("unloads a job whose server never came up, so it cannot race the caller", () => {
		const f = fakeDeps({ probes: ["absent"] });
		expect(ensureLaunchdServer(OPTS, f.deps)).toBe("fallback");
		expect(f.launchctl()).toEqual(["launchctl print", "launchctl bootout", "launchctl bootstrap", "launchctl bootout"]);
	});
});

describe("ensureLaunchdServer bundle mirror", () => {
	const plistOf = (f: ReturnType<typeof fakeDeps>) => [...f.files.entries()].find(([path]) => path.endsWith(".plist"))![1];

	it("runs the server from a hardlink tree of the whole bundle, keyed by the tmux inode", () => {
		const f = fakeDeps({ inodes: { [BUNDLED]: 42 } });
		expect(ensureLaunchdServer({ ...OPTS, binary: SHIM }, f.deps)).toBe("started");
		expect(f.links).toEqual([["/Applications/dev-3.0.app", `${MIRRORS}/42/dev-3.0.app`]]);
		expect(f.files.has(`${MIRRORS}/42/complete`)).toBe(true);
		expect(plistOf(f)).toContain(`<string>${MIRRORED(42)}</string>`);
		expect(plistOf(f)).not.toContain(`<string>${BUNDLED}</string>`);
	});

	it("reuses a finished mirror of the same tmux instead of relinking it", () => {
		const f = fakeDeps({ inodes: { [BUNDLED]: 42, [MIRRORED(42)]: 42 }, completeMirrors: [42] });
		expect(ensureLaunchdServer(OPTS, f.deps)).toBe("started");
		expect(f.links).toEqual([]);
		expect(plistOf(f)).toContain(`<string>${MIRRORED(42)}</string>`);
	});

	// readdir order links tmux long before Info.plist, so tmux alone does not prove a finished build.
	it.each([
		["a wrong tmux", { [BUNDLED]: 42, [MIRRORED(42)]: 7 }],
		["the right tmux but no completion marker", { [BUNDLED]: 42, [MIRRORED(42)]: 42 }],
	])("rebuilds an interrupted mirror holding %s", (_name, inodes) => {
		const f = fakeDeps({ inodes });
		expect(ensureLaunchdServer(OPTS, f.deps)).toBe("started");
		expect(f.removed[0]).toBe(`${MIRRORS}/42`);
		expect(f.links).toHaveLength(1);
		expect(plistOf(f)).toContain(`<string>${MIRRORED(42)}</string>`);
	});

	it("runs from the bundle itself when no mirror can be built (another volume)", () => {
		const f = fakeDeps({ inodes: { [BUNDLED]: 42 }, linkThrows: true });
		expect(ensureLaunchdServer(OPTS, f.deps)).toBe("started");
		expect(plistOf(f)).toContain(`<string>${BUNDLED}</string>`);
		expect(f.removed).toContain(`${MIRRORS}/42`);
	});

	const OLD_MIRRORS = {
		"42": { ageMs: 86_400_000, inUse: true },
		"7": { ageMs: 86_400_000, inUse: false },
		"8": { ageMs: 86_400_000, inUse: true },
		"9": { ageMs: 60_000, inUse: false },
		stray: { ageMs: 86_400_000, inUse: false },
	};
	const pruned = (f: ReturnType<typeof fakeDeps>) => f.removed.filter((p) => p.startsWith(MIRRORS) && p !== `${MIRRORS}/42`);

	it("prunes after the start, with one async tmux scan: old mirrors no tmux runs go, in-use, young and foreign entries stay", async () => {
		const f = fakeDeps({ inodes: { [BUNDLED]: 42 }, mirrors: OLD_MIRRORS });
		expect(ensureLaunchdServer(OPTS, f.deps)).toBe("started");
		expect(pruned(f)).toEqual([]);
		expect(f.lsofCalls).toEqual([]);
		await f.runDeferred();
		expect(pruned(f)).toEqual([`${MIRRORS}/7`]);
		expect(f.lsofCalls).toEqual([[["-c", "tmux", "-a", "-d", "txt", "-Fi"], 10_000]]);
		// The scan never goes through spawnSync, which would stall the main process event loop.
		expect(f.calls.some((c) => c.some((arg) => arg.includes("lsof")))).toBe(false);
	});

	it("keeps every mirror when the tmux scan times out or fails, and never rejects out of the deferred prune", async () => {
		for (const tmuxScan of ["timeout", "error"] as const) {
			const failed = fakeDeps({ inodes: { [BUNDLED]: 42 }, mirrors: OLD_MIRRORS, tmuxScan });
			ensureLaunchdServer(OPTS, failed.deps);
			await failed.runDeferred();
			expect(failed.lsofCalls).toHaveLength(1);
			expect(pruned(failed)).toEqual([]);
		}

		const throwing = fakeDeps({ inodes: { [BUNDLED]: 42 }, mirrors: OLD_MIRRORS, removeThrows: `${MIRRORS}/7` });
		ensureLaunchdServer(OPTS, throwing.deps);
		await expect(throwing.runDeferred()).resolves.toBeDefined();

		const rejecting = fakeDeps({ inodes: { [BUNDLED]: 42 }, mirrors: OLD_MIRRORS });
		rejecting.deps.lsof = () => Promise.reject(new Error("spawn failed"));
		ensureLaunchdServer(OPTS, rejecting.deps);
		await expect(rejecting.runDeferred()).resolves.toBeDefined();
		expect(pruned(rejecting)).toEqual([]);
	});

	it("skips the scan without old mirrors, and leaves every mirror alone when the server runs from the bundle", async () => {
		const young = fakeDeps({ inodes: { [BUNDLED]: 42 }, mirrors: { "9": { ageMs: 60_000, inUse: false } } });
		ensureLaunchdServer(OPTS, young.deps);
		await young.runDeferred();
		expect(young.lsofCalls).toEqual([]);

		const unmirrored = fakeDeps({ inodes: { [BUNDLED]: 42 }, linkThrows: true, mirrors: { "7": { ageMs: 86_400_000, inUse: false } } });
		ensureLaunchdServer(OPTS, unmirrored.deps);
		expect(unmirrored.deferred).toHaveLength(0);
		expect(unmirrored.removed).not.toContain(`${MIRRORS}/7`);
	});
});
