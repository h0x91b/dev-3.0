import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { collectChecks, handleDoctor, type CheckResult, type DoctorDeps } from "../commands/doctor";
import { CLI_EXIT_CODE_DOCTOR_PROBLEMS, CLI_EXIT_CODE_SUCCESS } from "../../shared/cli-exit-codes";

const HOME = "/Users/tester";
const SHIM = `${HOME}/.dev3.0/bin/tmux`;
const SETTINGS = `${HOME}/.dev3.0/settings.json`;
const KEG = "/opt/homebrew/opt/tmux@3.6/bin/tmux";
const BUNDLE = "/Applications/dev-3.0.app";
const PLIST = `${BUNDLE}/Contents/Info.plist`;
const EXEC = `${HOME}/.dev3.0/bin/dev3`;

function plistWithVersion(version: string): string {
	return `<dict><key>CFBundleVersion</key>\n<string>${version}</string></dict>`;
}

/** A fully healthy darwin install; individual tests break specific pieces. */
function healthyDeps(overrides: Partial<DoctorDeps> = {}): DoctorDeps {
	const existing = new Set([
		`${HOME}/.dev3.0`,
		BUNDLE,
		PLIST,
		SHIM,
		KEG,
		"/opt/homebrew/Caskroom/dev3",
	]);
	return {
		platform: "darwin",
		home: HOME,
		cliVersion: "1.30.0",
		execPath: EXEC,
		existsSync: (p) => existing.has(p),
		isWritable: () => true,
		isSymlink: (p) => p === SHIM,
		readlink: () => KEG,
		realpath: (p) => (p === EXEC ? EXEC : KEG),
		isExecutableFile: (p) => existing.has(p) && p !== HOME,
		readFile: (p) => {
			if (p === PLIST) return plistWithVersion("1.30.0");
			if (p === SETTINGS) return JSON.stringify({});
			throw new Error(`ENOENT: ${p}`);
		},
		exec: (cmd, args) => {
			if (cmd === "brew" && args[0] === "--prefix") return { status: 0, stdout: "/opt/homebrew\n" };
			if (cmd === "brew" && args.includes("--cask")) return { status: 0, stdout: "dev3 1.30.0\n" };
			if (cmd === "brew" && args.includes("--formula")) return { status: 1, stdout: "" };
			if (args[0] === "-V") return { status: 0, stdout: "tmux 3.6a\n" };
			return { status: 1, stdout: "" };
		},
		socketPath: () => `${HOME}/.dev3.0/sockets/app.sock`,
		...overrides,
	};
}

function byLabel(results: CheckResult[], label: string): CheckResult {
	const found = results.find((r) => r.label === label);
	if (!found) throw new Error(`no check labelled "${label}"`);
	return found;
}

describe("dev3 doctor — collectChecks", () => {
	it("reports a fully healthy install with zero warnings and problems", () => {
		const results = collectChecks(healthyDeps());
		expect(results.every((r) => r.status === "ok")).toBe(true);
	});

	it("fails when the data dir is missing or not writable", () => {
		const missing = healthyDeps({ existsSync: (p) => p !== `${HOME}/.dev3.0` && healthyDeps().existsSync(p) });
		expect(byLabel(collectChecks(missing), "data dir").status).toBe("fail");
		expect(byLabel(collectChecks(healthyDeps({ isWritable: () => false })), "data dir").status).toBe("fail");
	});

	it("finds a poisoned saved tmux path even when the manually repaired shim is healthy", () => {
		const base = healthyDeps();
		const deps = healthyDeps({
			existsSync: (path) => path === SETTINGS || base.existsSync(path),
			readFile: (path) => path === SETTINGS
				? JSON.stringify({ customBinaryPaths: { tmux: HOME } })
				: base.readFile(path),
		});

		expect(byLabel(collectChecks(deps), "tmux shim").status).toBe("ok");
		const setting = byLabel(collectChecks(deps), "tmux setting");
		expect(setting.status).toBe("fail");
		expect(setting.detail).toContain(HOME);
		expect(setting.hints?.join("\n")).toContain(`plutil -remove customBinaryPaths.tmux ${SETTINGS}`);
	});

	it("fails when the tmux shim resolves to an executable that is not tmux", () => {
		const base = healthyDeps();
		const deps = healthyDeps({
			exec: (cmd, args) => cmd === KEG && args[0] === "-V"
				? { status: 0, stdout: "not tmux\n" }
				: base.exec(cmd, args),
		});

		const check = byLabel(collectChecks(deps), "tmux shim");

		expect(check.status).toBe("fail");
		expect(check.detail).toContain("target is not tmux");
	});

	it("fails when neither the bundled tmux, the keg, nor a PATH tmux exists", () => {
		const base = healthyDeps();
		const deps = healthyDeps({
			existsSync: (p) => p !== KEG && base.existsSync(p),
			exec: (cmd, args) => {
				if (cmd === "tmux") return { status: null, stdout: "" };
				return base.exec(cmd, args);
			},
		});
		const check = byLabel(collectChecks(deps), "tmux binary");
		expect(check.status).toBe("fail");
		expect(check.detail).toContain("no bundled tmux");
		expect(check.hints?.join("\n")).toContain("brew install h0x91b/dev3/tmux@3.6");
	});
});

describe("dev3 doctor — handleDoctor", () => {
	let exitSpy: ReturnType<typeof vi.spyOn>;
	let writeSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
			throw new Error("exit");
		}) as never);
		writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	});

	afterEach(() => {
		exitSpy.mockRestore();
		writeSpy.mockRestore();
	});

	it("exits 0 on a healthy install and the doctor-problems code when a check fails", async () => {
		await expect(handleDoctor({ flags: {}, positional: [] }, healthyDeps())).rejects.toThrow("exit");
		expect(exitSpy).toHaveBeenCalledWith(CLI_EXIT_CODE_SUCCESS);

		const deps = healthyDeps({
			realpath: () => {
				throw new Error("ELOOP");
			},
		});
		await expect(handleDoctor({ flags: {}, positional: [] }, deps)).rejects.toThrow("exit");
		expect(exitSpy).toHaveBeenCalledWith(CLI_EXIT_CODE_DOCTOR_PROBLEMS);
	});
});
