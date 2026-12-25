import { describe, expect, it, vi } from "vitest";

vi.mock("../electrobun-platform", () => ({ Updater: {}, Utils: {}, PATHS: {} }));
vi.mock("../quit-manager", () => ({ markQuitConfirmed: vi.fn() }));

import { installBundleCopy, type InstallDeps } from "../launch-location";

describe("installBundleCopy", () => {
	const SRC = "/Volumes/dev-3.0/dev-3.0.app";
	const DEST = "/Applications/dev-3.0.app";

	function deps(opts: { destExists: boolean; versions?: Record<string, string>; fail?: (cmd: string[]) => boolean }) {
		const calls: string[][] = [];
		const d: InstallDeps = {
			pid: 42,
			exists: (p) => p === DEST && opts.destExists,
			readVersion: (p) => opts.versions?.[p] ?? null,
			run: async (cmd) => {
				calls.push(cmd);
				return opts.fail?.(cmd) ? { exitCode: 1, stderr: "boom" } : { exitCode: 0, stderr: "" };
			},
		};
		return { d, calls };
	}

	it("replaces an older copy, moving it aside first and deleting it after", async () => {
		const { d, calls } = deps({ destExists: true, versions: { [SRC]: "1.62.2", [DEST]: "1.52.0" } });
		await installBundleCopy(SRC, DEST, d);
		const i = (cmd: string[]) => calls.findIndex((c) => c.join(" ") === cmd.join(" "));
		expect(i(["mv", DEST, `${DEST}.dev3-old-42`])).toBeLessThan(i(["mv", `${DEST}.dev3-move-42`, DEST]));
		expect(i(["rm", "-rf", `${DEST}.dev3-old-42`])).toBeGreaterThan(i(["mv", `${DEST}.dev3-move-42`, DEST]));
	});

	it("never downgrades: a newer copy already in Applications is launched untouched", async () => {
		const { d, calls } = deps({ destExists: true, versions: { [SRC]: "1.52.0", [DEST]: "1.62.2" } });
		expect(await installBundleCopy(SRC, DEST, d)).toEqual({ launch: DEST, replaced: false });
		expect(calls).toEqual([]);
	});

	it("restores the old copy when placing the new one fails", async () => {
		const { d, calls } = deps({
			destExists: true,
			versions: { [SRC]: "1.62.2", [DEST]: "1.52.0" },
			fail: (c) => c[0] === "mv" && c[1] === `${DEST}.dev3-move-42`,
		});
		await expect(installBundleCopy(SRC, DEST, d)).rejects.toThrow(/Placing the new copy failed: boom/);
		expect(calls).toContainEqual(["mv", `${DEST}.dev3-old-42`, DEST]);
		expect(calls[calls.length - 1]).toEqual(["rm", "-rf", `${DEST}.dev3-move-42`]);
	});
});

