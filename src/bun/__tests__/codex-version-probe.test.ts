import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectCodexVersion, resetCodexVersionProbe, detectCodexProfileLaunchFlag, detectCodexHookTrustBypass, resetCodexHelpProbe } from "../codex-config";

beforeEach(() => { resetCodexVersionProbe(); resetCodexHelpProbe(); });

afterEach(() => vi.restoreAllMocks());

it("keeps the event loop responsive and kills a version probe that never exits", async () => {
	const kill = vi.fn();
	vi.spyOn(Bun, "spawn").mockReturnValue({
		pid: 0,
		kill,
		exited: new Promise(() => {}),
		stdout: new ReadableStream(),
		stderr: new ReadableStream(),
	} as never);
	const pending = detectCodexVersion();
	expect(pending).toBeInstanceOf(Promise);
	await new Promise<void>((resolve) => setImmediate(resolve));
	expect(kill).not.toHaveBeenCalled();
	expect(await pending).toBeNull();
	expect(kill).toHaveBeenCalledWith(9);
});

it("drains both output streams and shares one pending probe across concurrent callers", async () => {
	const probe = vi.spyOn(Bun, "spawn").mockReturnValue({
		pid: 0, kill: vi.fn(), exited: Promise.resolve(0),
		stdout: new Response("codex-cli 0.154.0\n").body,
		stderr: new Response("diagnostic\n").body,
	} as never);
	const first = detectCodexVersion();
	expect(detectCodexVersion()).toBe(first);
	await first;
	expect(await detectCodexVersion()).toBe("codex-cli 0.154.0");
	expect(probe).toHaveBeenCalledTimes(1);
});

it("probes and caches each binary on its own", async () => {
	const probe = vi.spyOn(Bun, "spawn").mockImplementation(((cmd: string[]) => ({
		pid: 0, kill: vi.fn(), exited: Promise.resolve(0),
		stdout: new Response(cmd[0] === "/opt/old/codex" ? "codex-cli 0.152.0\n" : "codex-cli 0.169.0\n").body,
		stderr: new Response("").body,
	})) as never);
	expect(await detectCodexVersion()).toBe("codex-cli 0.169.0");
	expect(await detectCodexVersion("/opt/old/codex")).toBe("codex-cli 0.152.0");
	expect(await detectCodexVersion("/opt/old/codex")).toBe("codex-cli 0.152.0");
	expect(probe.mock.calls.map((call) => (call[0] as string[])[0])).toEqual(["codex", "/opt/old/codex"]);
});

function spawnReporting(versions: string[]) {
	let call = 0;
	return vi.spyOn(Bun, "spawn").mockImplementation((() => ({
		pid: 0, kill: vi.fn(), exited: Promise.resolve(0),
		stdout: new Response(`codex-cli ${versions[call++]}\n`).body,
		stderr: new Response("").body,
	})) as never);
}

it.skipIf(process.platform === "win32")("re-probes after an upgrade re-points the same path at a new versioned binary", async () => {
	// Homebrew keeps /opt/homebrew/bin/codex and re-points it into a new Caskroom dir.
	const root = mkdtempSync(join(tmpdir(), "codex-upgrade-"));
	try {
		for (const v of ["0.174.0", "0.179.0"]) {
			mkdirSync(join(root, v));
			writeFileSync(join(root, v, "codex"), `#!/bin/sh\necho ${v}\n`, { mode: 0o755 });
		}
		const link = join(root, "codex");
		symlinkSync(join(root, "0.174.0", "codex"), link);
		const probe = spawnReporting(["0.174.0", "0.179.0"]);

		expect(await detectCodexVersion(link)).toBe("codex-cli 0.174.0");
		expect(await detectCodexVersion(link)).toBe("codex-cli 0.174.0");
		unlinkSync(link);
		symlinkSync(join(root, "0.179.0", "codex"), link);
		expect(await detectCodexVersion(link)).toBe("codex-cli 0.179.0");
		expect(probe).toHaveBeenCalledTimes(2);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it.skipIf(process.platform === "win32")("re-probes after the binary is rewritten in place", async () => {
	const root = mkdtempSync(join(tmpdir(), "codex-upgrade-"));
	try {
		const bin = join(root, "codex");
		writeFileSync(bin, "#!/bin/sh\necho old\n", { mode: 0o755 });
		const probe = spawnReporting(["0.174.0", "0.179.0"]);

		expect(await detectCodexVersion(bin)).toBe("codex-cli 0.174.0");
		unlinkSync(bin);
		writeFileSync(bin, "#!/bin/sh\necho the new release\n", { mode: 0o755 });
		expect(await detectCodexVersion(bin)).toBe("codex-cli 0.179.0");
		expect(probe).toHaveBeenCalledTimes(2);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it("re-probes an unchanged binary when asked for a fresh answer", async () => {
	const probe = spawnReporting(["0.174.0", "0.179.0"]);
	expect(await detectCodexVersion("/opt/shim/codex")).toBe("codex-cli 0.174.0");
	expect(await detectCodexVersion("/opt/shim/codex", { fresh: true })).toBe("codex-cli 0.179.0");
	expect(await detectCodexVersion("/opt/shim/codex")).toBe("codex-cli 0.179.0");
	expect(probe).toHaveBeenCalledTimes(2);
});

it("returns unknown when the binary is missing or the process fails", async () => {
	vi.spyOn(Bun, "spawn").mockImplementation(() => { throw new Error("ENOENT"); });
	expect(await detectCodexVersion()).toBeNull();
	resetCodexVersionProbe();
	vi.spyOn(Bun, "spawn").mockReturnValue({
		pid: 0, kill: vi.fn(), exited: Promise.resolve(1),
		stdout: new Response("codex-cli 0.154.0").body,
		stderr: new Response("failed").body,
	} as never);
	expect(await detectCodexVersion()).toBeNull();
});


it("shares one bounded help probe for profile and hook capabilities", async () => {
	const kill = vi.fn();
	const probe = vi.spyOn(Bun, "spawn").mockReturnValue({
		pid: 0, kill, exited: new Promise(() => {}),
		stdout: new ReadableStream(), stderr: new ReadableStream(),
	} as never);
	const profile = detectCodexProfileLaunchFlag();
	const hooks = detectCodexHookTrustBypass();
	await new Promise<void>((resolve) => setImmediate(resolve));
	expect(kill).not.toHaveBeenCalled();
	expect(await profile).toBe("--profile");
	expect(await hooks).toBe(false);
	expect(probe).toHaveBeenCalledTimes(1);
	expect(kill).toHaveBeenCalledWith(9);
});

it("detects both capabilities from help", async () => {
	vi.spyOn(Bun, "spawn").mockReturnValue({
		pid: 0, kill: vi.fn(), exited: Promise.resolve(0),
		stdout: new Response("--profile-v2 --dangerously-bypass-hook-trust").body,
		stderr: new Response("").body,
	} as never);
	expect(await detectCodexProfileLaunchFlag()).toBe("--profile-v2");
	expect(await detectCodexHookTrustBypass()).toBe(true);
});

it("bounds pipe collection even after the child exits", async () => {
	const cancel = vi.fn();
	const kill = vi.fn();
	vi.spyOn(Bun, "spawn").mockReturnValue({
		pid: 0, kill, exited: Promise.resolve(0),
		stdout: new ReadableStream({ cancel }), stderr: new Response("").body,
	} as never);
	expect(await detectCodexVersion()).toBeNull();
	expect(cancel).toHaveBeenCalled();
});
