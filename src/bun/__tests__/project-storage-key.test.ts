import { describe, expect, it } from "vitest";
import { posixProjectSlug, projectStorageKey } from "../../shared/project-storage-key";

/**
 * The POSIX half of this file guards a frozen on-disk contract (AGENTS.md): a
 * changed key renames every user's data directory out from under older installs.
 */
describe("projectStorageKey on POSIX", () => {
	it("keeps the frozen /a/b/c → a-b-c mapping", () => {
		expect(projectStorageKey("/Users/arsenyp/Desktop/my-repo", "darwin")).toBe("Users-arsenyp-Desktop-my-repo");
		expect(projectStorageKey("/home/ci/work/repo", "linux")).toBe("home-ci-work-repo");
	});

	it("matches the standalone frozen implementation for every shape", () => {
		for (const path of ["/a", "/a/b/c", "/a/b.c/d-e", "relative/no/lead", "/"]) {
			expect(projectStorageKey(path, "darwin")).toBe(posixProjectSlug(path));
		}
	});
});

describe("projectStorageKey on Windows", () => {
	it("turns a drive-qualified path into a legal directory name, with no character Win32 rejects", () => {
		expect(projectStorageKey("D:\\src\\dev-3.0", "win32")).toBe("D-src-dev-3.0");
		expect(projectStorageKey("C:/Users/user/repo", "win32")).toBe("C-Users-user-repo");
		const key = projectStorageKey("D:\\src\\dev-3.0", "win32");
		for (const illegal of ["<", ">", ":", '"', "/", "\\", "|", "?", "*"]) {
			expect(key, illegal).not.toContain(illegal);
		}
	});

	it("flattens UNC paths, illegal component characters, trailing dots, reserved device names and an empty path", () => {
		const cases: Array<[name: string, input: string, expected: string]> = [
			["UNC path without leading separators", "\\\\build-server\\share\\repo", "build-server-share-repo"],
			["characters illegal inside a component", 'C:\\src\\we"ird?name', "C-src-we_ird_name"],
			// Win32 would silently strip them on write.
			["trailing dot or space", "C:\\src\\repo. ", "C-src-repo"],
			["bare drive", "C:\\", "C"],
			["reserved device name, escaped so the directory can be created", "\\\\?\\nul", "_-nul"],
			["never an empty key", "", "_"],
		];
		for (const [name, input, expected] of cases) {
			expect(projectStorageKey(input, "win32"), name).toBe(expected);
		}
	});
});

