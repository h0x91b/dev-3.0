import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("node:fs", () => ({
	existsSync: vi.fn(() => true),
	mkdirSync: vi.fn(),
	writeFileSync: vi.fn(),
	readFileSync: vi.fn(() => { throw new Error("ENOENT"); }),
	unlinkSync: vi.fn(),
	realpathSync: vi.fn((p: string) => p),
}));
vi.mock("node:child_process", () => ({
	spawnSync: vi.fn(() => ({ status: 0, stdout: "/usr/bin/systemctl\n" })),
}));

import { buildExecStartArgs, collectServiceEnv, renderUnitFile, SERVICE_ENV_KEYS, installRemoteService } from "../commands/remote-service";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import type { ParsedArgs } from "../args";
import { MIN_REMOTE_STATIC_CODE_LENGTH } from "../../shared/remote-static-code";

function args(flags: Record<string, string> = {}, positional: string[] = []): ParsedArgs {
	return { positional, flags };
}

const origPlatform = process.platform;
const origExecPath = process.execPath;
const origHome = process.env.HOME;
const origUser = process.env.USER;
const origXdg = process.env.XDG_CONFIG_HOME;
const origServiceEnv = Object.fromEntries(SERVICE_ENV_KEYS.map((k) => [k, process.env[k]]));

function setPlatform(p: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { value: p, configurable: true });
}

let exitSpy: ReturnType<typeof vi.spyOn>;
let stdoutSpy: ReturnType<typeof vi.spyOn>;
let stderrSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	exitSpy = vi.spyOn(process, "exit").mockImplementation(((_c?: number) => { throw new Error("__exit__"); }) as never);
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	process.execPath = "/usr/local/bin/dev3";
	process.env.HOME = "/home/tester";
	process.env.USER = "tester";
	delete process.env.XDG_CONFIG_HOME;
	for (const k of SERVICE_ENV_KEYS) delete process.env[k];
	vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: "/usr/bin/systemctl\n" } as never);
});

afterEach(() => {
	exitSpy.mockRestore();
	stdoutSpy.mockRestore();
	stderrSpy.mockRestore();
	setPlatform(origPlatform);
	process.execPath = origExecPath;
	process.env.HOME = origHome;
	process.env.USER = origUser;
	if (origXdg === undefined) delete process.env.XDG_CONFIG_HOME;
	else process.env.XDG_CONFIG_HOME = origXdg;
	for (const [k, v] of Object.entries(origServiceEnv)) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	vi.clearAllMocks();
});

const stdoutText = () => stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("");
const stderrText = () => stderrSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("");

describe("buildExecStartArgs", () => {
	// --no-detach is forced so systemd keeps the foreground process (never bare --detach).
	it("defaults to `remote start --no-detach` and maps --port / --no-tunnel / --expose-ports / --static-code / --host", () => {
		expect(buildExecStartArgs(args())).toEqual(["remote", "start", "--no-detach"]);
		const out = buildExecStartArgs(args({ port: "3017", "no-tunnel": "true", "expose-ports": "3000,5173", "static-code": "letmein1" }));
		expect(out).toEqual(["remote", "start", "--no-detach", "--port", "3017", "--no-tunnel", "--expose-ports=3000,5173", "--static-code=letmein1"]);
		expect(buildExecStartArgs(args({ host: "127.0.0.1", "no-tunnel": "true" }))).toEqual(["remote", "start", "--no-detach", "--host", "127.0.0.1", "--no-tunnel"]);
		expect(stderrText(), "quiet about the tunnel with --no-tunnel").not.toContain("public tunnel is on");
	});

	// F1: install-service must enforce the same minimum that `remote start`
	// does — otherwise systemd Restart=on-failure loops forever on a too-short code.
	it("rejects a static-code shorter than the minimum (no silent systemd restart loop)", () => {
		expect(() => buildExecStartArgs(args({ "static-code": "ab" }))).toThrow("__exit__");
		expect(stderrText()).toContain(`--static-code must be at least ${MIN_REMOTE_STATIC_CODE_LENGTH} characters`);
	});
});

describe("collectServiceEnv", () => {
	it("keeps only allowlisted, non-empty variables, making a relative DEV3_HOME absolute (systemd runs from ~)", () => {
		const env = collectServiceEnv({
			DEV3_TELEMETRY: "off",
			DO_NOT_TRACK: "1",
			DEV3_LOG_LEVEL: "  ",
			DEV3_TASK_ID: "995eea36",
			DEV3_REMOTE_PORT: "8090",
			DEV3_REMOTE_STATIC_CODE: "letmein1",
		});
		expect(env).toEqual([["DEV3_TELEMETRY", "off"], ["DO_NOT_TRACK", "1"]]);
		expect(collectServiceEnv({ DEV3_HOME: "rel/home" })).toEqual([["DEV3_HOME", `${process.cwd()}/rel/home`]]);
	});

	it("rejects a value with a newline (would split the unit line)", () => {
		expect(() => collectServiceEnv({ DEV3_HOME: "/a\nExecStartPre=/bin/evil" })).toThrow("__exit__");
		expect(stderrText()).toContain("control character");
	});
});

describe("installRemoteService", () => {
	it("keeps DEV3_TELEMETRY=off from the previous unit when re-run from a shell without it", async () => {
		setPlatform("linux");
		vi.mocked(readFileSync).mockReturnValueOnce(renderUnitFile("/bin/dev3", [], [["DEV3_TELEMETRY", "off"]]));
		await installRemoteService(args({ port: "4000" }));
		expect(String(vi.mocked(writeFileSync).mock.calls[0][1])).toContain('Environment="DEV3_TELEMETRY=off"');
		expect(stdoutText()).toContain("Kept from the previous unit");
		expect(stdoutText()).not.toContain("No environment carried");
	});

	it("writes the unit and enables it via systemctl, warning when no --port is given", async () => {
		setPlatform("linux");
		await installRemoteService(args({ port: "3017" }));
		expect(mkdirSync).toHaveBeenCalledWith("/home/tester/.config/systemd/user", { recursive: true });
		const writeCall = vi.mocked(writeFileSync).mock.calls[0];
		expect(writeCall[0]).toBe("/home/tester/.config/systemd/user/dev3-remote.service");
		expect(String(writeCall[1])).toContain("ExecStart=/usr/local/bin/dev3 remote start --no-detach --port 3017");
		// daemon-reload + enable --now
		const cmds = vi.mocked(spawnSync).mock.calls.map((c) => [c[0], ...(c[1] as string[])].join(" "));
		expect(cmds.some((c) => c.includes("daemon-reload"))).toBe(true);
		expect(cmds.some((c) => c.includes("enable --now dev3-remote.service"))).toBe(true);
		expect(stdoutText()).toContain("enabled and started");
		expect(String(writeCall[1])).not.toContain("Environment=");
		expect(stdoutText()).toContain("No environment carried");
		setPlatform("linux");
		await installRemoteService(args());
		expect(stdoutText()).toContain("No --port given");
	});
});

