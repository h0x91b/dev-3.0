import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, realpathSync, lstatSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ensureDev3CliSymlink, writeDev3SelfShim } from "../cli-self-install";

describe("ensureDev3CliSymlink", () => {
	let root: string;
	let home: string;
	let binExec: string; // a stand-in for the running dev3 binary

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-cli-self-install-"));
		home = join(root, "dev3home");
		mkdirSync(home, { recursive: true });
		binExec = join(root, "cellar", "dev3");
		mkdirSync(join(root, "cellar"), { recursive: true });
		writeFileSync(binExec, "#!/bin/sh\necho dev3\n", { mode: 0o755 });
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	const dest = () => join(home, "bin", "dev3");

	it("creates the symlink (and its bin dir) when missing, and is idempotent", () => {
		expect(ensureDev3CliSymlink(home, binExec)).toBe("linked");
		expect(lstatSync(dest()).isSymbolicLink()).toBe(true);
		expect(realpathSync(dest())).toBe(realpathSync(binExec));
		expect(ensureDev3CliSymlink(home, binExec)).toBe("unchanged");

		unlinkSync(dest());
		rmSync(join(home, "bin"), { recursive: true, force: true });
		expect(ensureDev3CliSymlink(home, binExec)).toBe("linked");
		expect(realpathSync(dest())).toBe(realpathSync(binExec));
	});

	it("heals a DANGLING symlink (the reported bug: ls shows it, exec says not found)", () => {
		mkdirSync(join(home, "bin"), { recursive: true });
		symlinkSync(join(root, "gone", "dev3"), dest()); // target does not exist
		expect(() => realpathSync(dest())).toThrow(); // confirm it's dangling

		expect(ensureDev3CliSymlink(home, binExec)).toBe("linked");
		expect(realpathSync(dest())).toBe(realpathSync(binExec)); // now valid
	});
});

describe("writeDev3SelfShim", () => {
	let root: string;
	let home: string;
	let binExec: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-self-shim-"));
		home = join(root, "dev3home");
		mkdirSync(home, { recursive: true });
		binExec = join(root, "cellar", "dev3");
		mkdirSync(join(root, "cellar"), { recursive: true });
		writeFileSync(binExec, "#!/bin/sh\necho dev3\n", { mode: 0o755 });
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("refuses a target that really lives in <dev3Home>/bin — that dir is first on PATH (ELOOP, decision 105)", () => {
		// The Windows/copy layout: bin/dev3 is a concrete file, not a symlink out.
		mkdirSync(join(home, "bin"), { recursive: true });
		const copied = join(home, "bin", "dev3");
		writeFileSync(copied, "#!/bin/sh\necho dev3\n", { mode: 0o755 });
		expect(() => writeDev3SelfShim(home, copied, null)).toThrow(/would exec itself/);
	});
});
