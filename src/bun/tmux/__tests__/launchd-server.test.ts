import { describe, expect, it } from "vitest";
import { type LaunchdServerDeps, ensureLaunchdServer, launchdLabel } from "../launchd-server";

const BUNDLED = "/Applications/dev-3.0.app/Contents/Resources/app/tmux/tmux";
const SHIM = "/Users/u/.dev3.0/bin/tmux";
const MIRRORS = "/Users/u/.dev3.0/tmux-host";
const KEY = "cd-6487b4885297af1a6ee61ad987d82962bc89b209";
const HOST = (key: string, app = "dev-3.0.app") => `${MIRRORS}/${key}/${app}`;
const HOSTED = (key: string, app = "dev-3.0.app") => `${HOST(key, app)}/Contents/Resources/app/tmux/tmux`;
/** The tmux build cannot be read, so no host is cloned and the server runs from the bundle. */
const NO_HOST = { buildKeys: { [BUNDLED]: null } };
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
	/** The tmux build key of each binary; defaults to KEY for any path. */
	buildKeys?: Record<string, string | null>;
	cloneThrows?: boolean;
	/** The bundle's volume; the data root is on volume 1. */
	bundleDevice?: number | null;
	/** Paths outside the host root that do not exist. */
	missing?: string[];
	/** Host bundles (`HOST(...)`) already on disk; nothing else under the host root exists. */
	hosts?: string[];
	/** Another instance renames its clone onto the same host while this one is cloning. */
	raceWinner?: boolean;
	/**
	 * Entries of the host root. A legacy numeric mirror is in use when a running tmux maps its name as an
	 * inode; a host dir lists `apps`, each tmux with inode `inode`, in use when `inUse`.
	 */
	mirrors?: Record<string, { ageMs: number; inUse: boolean; apps?: string[]; inode?: number | null; temps?: string[] }>;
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
	const renames: [string, string][] = [];
	const hosts = new Set(over.hosts ?? []);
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
		pathExists: (path) => {
			if (path.startsWith(`${MIRRORS}/`)) return [...hosts].some((host) => path === host || path === `${host}/Contents/Resources/app/tmux/tmux`);
			return !(over.missing ?? []).includes(path);
		},
		inode: (path) => {
			const [, name, app] = /^\/Users\/u\/\.dev3\.0\/tmux-host\/([^/]+)\/([^/]+)\/Contents/.exec(path) ?? [];
			const host = name ? over.mirrors?.[name] : undefined;
			if (host?.apps?.includes(app)) return host.inode === undefined ? 1000 + Object.keys(over.mirrors!).indexOf(name) : host.inode;
			return inodes.get(path) ?? null;
		},
		mirrorRoot: () => MIRRORS,
		buildKey: (path) => (over.buildKeys && path in over.buildKeys ? over.buildKeys[path] : KEY),
		device: (path) => (path === "/Users/u/.dev3.0" ? 1 : over.bundleDevice === undefined ? 1 : over.bundleDevice),
		cloneTree: (src, dst) => {
			if (over.cloneThrows) throw new Error("ENOSPC: no space left on device");
			links.push([src, dst]);
		},
		rename: (src, dst) => {
			if (over.raceWinner) {
				hosts.add(dst);
				throw Object.assign(new Error("ENOTEMPTY: directory not empty, rename"), { code: "ENOTEMPTY" });
			}
			renames.push([src, dst]);
			hosts.add(dst);
		},
		pid: 777,
		listDir: (path) => {
			if (path === MIRRORS) return Object.keys(over.mirrors ?? {});
			const host = over.mirrors?.[path.slice(MIRRORS.length + 1)];
			return [...(host?.apps ?? []), ...(host?.temps ?? [])];
		},
		mtimeMs: (path) => {
			const [name, entry] = path.slice(MIRRORS.length + 1).split("/");
			const mirror = over.mirrors?.[name];
			if (!mirror) return null;
			// A clone temp's name ends in its age in minutes, so one host dir can hold young and stale ones.
			if (entry) return clock - Number(/\.(\d+)\.tmp$/.exec(entry)?.[1] ?? 0) * 60_000;
			return clock - mirror.ageMs;
		},
		defer: (task) => deferred.push(task),
		lsof: async (args, timeoutMs) => {
			lsofCalls.push([args, timeoutMs]);
			if (over.tmuxScan === "timeout") return null;
			if (over.tmuxScan === "error") return { exitCode: 1, stdout: "" };
			const inUse = Object.entries(over.mirrors ?? {}).filter(([, m]) => m.inUse)
				.map(([name, m]) => `ftxt\ni${m.apps ? (m.inode ?? 1000 + Object.keys(over.mirrors!).indexOf(name)) : name}\n`);
			return { exitCode: 0, stdout: `p4242\n${inUse.join("")}ftxt\ni9\n` };
		},
	};
	const launchctl = () => calls.filter((c) => c[0] === "launchctl").map((c) => c.slice(0, 2).join(" "));
	const runDeferred = () => Promise.all(deferred.splice(0).map((task) => task()));
	return { deps, calls, timeouts, files, removed, signals, links, renames, deferred, runDeferred, launchctl, lsofCalls };
}

describe("buildLaunchdPlist", () => {
	it("keys the label by the socket path, so same-named sockets in two TMUX_TMPDIRs never share a job", () => {
		expect(LABEL).toMatch(/^dev3\.tmux\.dev3\.[0-9a-f]{8}$/);
		expect(launchdLabel("/other/tmux-502/dev3")).not.toBe(LABEL);
		expect(launchdLabel("/tmp/tmux-502/dev3 x")).toMatch(/^dev3\.tmux\.dev3_x\.[0-9a-f]{8}$/);
	});
});

describe("ensureLaunchdServer", () => {
	it("never touches launchd when a server is alive or the probe is inconclusive", () => {
		for (const probe of ["alive", "timeout", "weird"] as const) {
			const f = fakeDeps({ probes: [probe] });
			expect(ensureLaunchdServer(OPTS, f.deps)).toBe("skipped");
			expect(f.launchctl()).toEqual([]);
		}
	});

	it("clears a stale job, bootstraps from a private dir, waits for the server and removes the dir", () => {
		const f = fakeDeps({ probes: ["absent", "absent", "alive"], ...NO_HOST });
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
});

describe("ensureLaunchdServer bundle host", () => {
	const plistOf = (f: ReturnType<typeof fakeDeps>) => [...f.files.entries()].find(([path]) => path.endsWith(".plist"))![1];

	it("never deletes or rebuilds an existing host that holds another build; runs from the bundle instead", () => {
		const f = fakeDeps({ hosts: [HOST(KEY)], buildKeys: { [HOSTED(KEY)]: "cd-0bad" } });
		expect(ensureLaunchdServer(OPTS, f.deps)).toBe("started");
		expect(f.links).toEqual([]);
		expect(f.removed.filter((p) => p.startsWith(MIRRORS))).toEqual([]);
		expect(plistOf(f)).toContain(`<string>${BUNDLED}</string>`);
	});

	const DAY = 86_400_000;
	const OLD_HOSTS = {
		[KEY]: { ageMs: DAY, inUse: false, apps: ["dev-3.0.app"], temps: [".dev-3.0.app.4242.30.tmp", ".dev-3.0.app.4243.1.tmp"] },
		"cd-0001": { ageMs: DAY, inUse: true, apps: ["dev-3.0.app"] },
		"cd-0002": { ageMs: DAY, inUse: false, apps: ["dev-3.0.app"] },
		"cd-0003": { ageMs: DAY, inUse: false, apps: ["dev-3.0.app", "dev-3.0-dev.app"], inode: null },
		"cd-0004": { ageMs: 60_000, inUse: false, apps: ["dev-3.0.app"] },
		"sha-0005": { ageMs: DAY, inUse: false, apps: ["dev-3.0.app"] },
		"7": { ageMs: DAY, inUse: false },
		"8": { ageMs: DAY, inUse: true },
		stray: { ageMs: DAY, inUse: false },
	};
	const pruned = (f: ReturnType<typeof fakeDeps>) =>
		f.removed.filter((p) => p.startsWith(MIRRORS) && !p.startsWith(`${MIRRORS}/${KEY}`));

	it("prunes after the start, with one async tmux scan: old hosts and mirrors no tmux runs go; current, in-use, unreadable, young and foreign entries stay", async () => {
		const f = fakeDeps({ mirrors: OLD_HOSTS, hosts: [HOST(KEY)] });
		expect(ensureLaunchdServer(OPTS, f.deps)).toBe("started");
		expect(pruned(f)).toEqual([]);
		expect(f.lsofCalls).toEqual([]);
		await f.runDeferred();
		expect(pruned(f).sort()).toEqual([`${MIRRORS}/7`, `${MIRRORS}/cd-0002`, `${MIRRORS}/sha-0005`]);
		expect(f.removed).not.toContain(`${MIRRORS}/${KEY}`);
		// An interrupted clone goes even from the current host dir; a young one may still be cloning.
		expect(f.removed.filter((p) => p.startsWith(`${MIRRORS}/${KEY}/`))).toEqual([`${MIRRORS}/${KEY}/.dev-3.0.app.4242.30.tmp`]);
		expect(f.lsofCalls).toEqual([[["-c", "tmux", "-a", "-d", "txt", "-Fi"], 10_000]]);
		// The scan never goes through spawnSync, which would stall the main process event loop.
		expect(f.calls.some((c) => c.some((arg) => arg.includes("lsof")))).toBe(false);
	});

	it("keeps every host when the tmux scan times out or fails, and never rejects out of the deferred prune", async () => {
		for (const tmuxScan of ["timeout", "error"] as const) {
			const failed = fakeDeps({ mirrors: OLD_HOSTS, hosts: [HOST(KEY)], tmuxScan });
			ensureLaunchdServer(OPTS, failed.deps);
			await failed.runDeferred();
			expect(failed.lsofCalls).toHaveLength(1);
			expect(pruned(failed)).toEqual([]);
		}

		const throwing = fakeDeps({ mirrors: OLD_HOSTS, hosts: [HOST(KEY)], removeThrows: `${MIRRORS}/cd-0002` });
		ensureLaunchdServer(OPTS, throwing.deps);
		await expect(throwing.runDeferred()).resolves.toBeDefined();

		const rejecting = fakeDeps({ mirrors: OLD_HOSTS, hosts: [HOST(KEY)] });
		rejecting.deps.lsof = () => Promise.reject(new Error("spawn failed"));
		ensureLaunchdServer(OPTS, rejecting.deps);
		await expect(rejecting.runDeferred()).resolves.toBeDefined();
		expect(pruned(rejecting)).toEqual([]);
	});
});
