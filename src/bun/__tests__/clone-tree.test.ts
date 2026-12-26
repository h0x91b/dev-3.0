import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { cloneFolder } from "../clone-tree";

it("copies a tree whole while no single clone holds more entries than the limit", () => {
	const root = mkdtempSync(join(tmpdir(), "clone-tree-"));
	try {
		const src = join(root, "src");
		mkdirSync(join(src, "big", "deep"), { recursive: true });
		for (let i = 0; i < 9; i++) writeFileSync(join(src, "big", "deep", `${i}.js`), String(i));
		mkdirSync(join(src, ".bin"));
		symlinkSync("../big/deep/1.js", join(src, ".bin", "tool"));
		symlinkSync("missing", join(src, "broken"));
		mkdirSync(join(src, "shut"), { mode: 0o750 });

		const cloned: string[] = [];
		const dst = join(root, "dst");
		cloneFolder(src, dst, join(root, "drafts"), (from, to) => {
			cloned.push(from.slice(src.length + 1));
			if (lstatSync(from).isSymbolicLink()) symlinkSync(readlinkSync(from), to);
			else cpSync(from, to, { recursive: true, verbatimSymlinks: true });
		}, 5);

		expect(cloned.sort()).toEqual([".bin", ...Array.from({ length: 9 }, (_, i) => `big/deep/${i}.js`), "broken", "shut"]);
		expect(readFileSync(join(dst, "big/deep/8.js"), "utf8")).toBe("8");
		expect(readlinkSync(join(dst, ".bin/tool"))).toBe("../big/deep/1.js");
		expect(lstatSync(join(dst, "broken")).isSymbolicLink()).toBe(true);
		expect(readdirSync(join(root, "drafts"))).toEqual([".gitignore"]);
		expect(statSync(join(dst, "big")).mode).toBe(statSync(join(src, "big")).mode);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it("leaves nothing that looks complete when it fails halfway", () => {
	const root = mkdtempSync(join(tmpdir(), "clone-tree-"));
	try {
		for (const name of ["a", "b"]) mkdirSync(join(root, "src", name), { recursive: true });
		let calls = 0;
		expect(() => cloneFolder(join(root, "src"), join(root, "dst"), join(root, "drafts"), (_from, to) => {
			if (++calls === 2) throw new Error("no space");
			mkdirSync(to);
			expect(existsSync(join(root, "dst"))).toBe(false);
		})).toThrow("no space");
		expect(readdirSync(root).sort()).toEqual(["drafts", "src"]);
		expect(readdirSync(join(root, "drafts"))).toEqual([".gitignore"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
