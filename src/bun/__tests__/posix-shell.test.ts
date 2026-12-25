import { describe, expect, it } from "vitest";
import { resolvePosixShell } from "../../shared/posix-shell";

/** Only the named paths "exist" on this imaginary machine. */
function machine(...installed: string[]) {
	const set = new Set(installed);
	return (path: string) => set.has(path);
}

const MAC = machine("/bin/zsh", "/bin/bash", "/bin/sh");
const MINIMAL_LINUX = machine("/bin/sh");

describe("resolvePosixShell — auto", () => {
	it("keeps the account shell, even one dev3 does not configure, rather than switching the user's terminal", () => {
		expect(resolvePosixShell({ accountShell: "/bin/bash", exists: MAC })).toEqual({
			path: "/bin/bash",
			flavor: "bash",
			requested: "auto",
			fellBack: false,
		});
		const fishMachine = machine("/usr/local/bin/fish", "/bin/zsh");
		expect(resolvePosixShell({ accountShell: "/usr/local/bin/fish", exists: fishMachine })).toMatchObject({
			path: "/usr/local/bin/fish",
			flavor: null,
		});
	});
});

describe("resolvePosixShell — explicit preference", () => {
	it("falls back (bash before sh) and says so, never returning a shell-less answer", () => {
		expect(resolvePosixShell({ preference: "zsh", exists: MINIMAL_LINUX })).toEqual({
			path: "/bin/sh",
			flavor: "sh",
			requested: "zsh",
			fellBack: true,
		});
		expect(resolvePosixShell({ preference: "zsh", exists: machine("/bin/bash", "/bin/sh") })).toMatchObject({
			path: "/bin/bash",
			fellBack: true,
		});
		expect(resolvePosixShell({ preference: "bash", exists: machine() })).toEqual({
			path: "/bin/sh",
			flavor: "sh",
			requested: "bash",
			fellBack: true,
		});
	});
});
