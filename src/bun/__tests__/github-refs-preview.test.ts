import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GitHubAccount, Project } from "../../shared/types";

// One file on purpose: two files mocking ../github differently leak into each other in a shared vm worker.
vi.mock("../data", () => ({
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../github", () => ({
	getGitHubCliStatus: vi.fn(),
	resolveGitHubAccount: vi.fn(),
	runGitHub: vi.fn(),
}));

import * as data from "../data";
import { getGitHubCliStatus, resolveGitHubAccount, runGitHub } from "../github";
import { _resetGitHubRefCache, previewGitHubRef } from "../github-refs";

describe("previewGitHubRef: core", () => {
	const account = (login: string, active = false, host = "github.com") => ({ login, host, active }) as GitHubAccount;
	const WORK = account("work", true);
	const HOME = account("home");
	const ENTERPRISE = account("corp", false, "ghe.example.com");
	const PLAIN = { id: "p-plain", name: "plain", path: "/repo/plain" } as Project;
	const PINNED = { id: "p-pin", name: "pin", path: "/repo/pin", githubAuthLogin: "home", githubAuthHost: "github.com" } as Project;
	const PINNED_GONE = { id: "p-gone", name: "gone", path: "/repo/gone", githubAuthLogin: "left" } as Project;
	const PINNED_GHE = { id: "p-ghe", name: "ghe", path: "/repo/ghe", githubAuthLogin: "corp", githubAuthHost: "ghe.example.com" } as Project;

	const ok = (payload: object) => ({ ok: true, code: 0, stdout: JSON.stringify(payload), stderr: "" });
	const notFound = { ok: false, code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
	const askedAs = () => vi.mocked(runGitHub).mock.calls.map(([selection]) => selection.githubAuthLogin);

	beforeEach(() => {
		_resetGitHubRefCache();
		vi.mocked(runGitHub).mockReset();
		vi.mocked(data.loadProjects).mockResolvedValue([PLAIN, PINNED, PINNED_GONE, PINNED_GHE]);
		vi.mocked(getGitHubCliStatus).mockResolvedValue({ authStatus: "authenticated", binaryPath: "/bin/gh", accounts: [ENTERPRISE, WORK, HOME] } as never);
	});

	describe("previewGitHubRef", () => {
		it("reads the issue as the board's account, on github.com, through the issues endpoint", async () => {
			vi.mocked(runGitHub).mockResolvedValue(ok({ title: "Bug", html_url: "https://github.com/o/r/issues/5", state: "open", user: { login: "ann" }, labels: [{ name: "bug" }], comments: 2 }));
			const out = await previewGitHubRef("o/r#5", PLAIN.id);
			expect(out).toEqual({ status: "ok", item: { kind: "issue", state: "open", notPlanned: false, title: "Bug", url: "https://github.com/o/r/issues/5", author: "ann", labels: ["bug"], comments: 2 } });
			const [selection, cwd, args] = vi.mocked(runGitHub).mock.calls[0];
			expect(selection).toEqual({ githubAuthHost: "github.com", githubAuthLogin: "work" });
			// The fixture path does not exist on disk, so gh runs from the home directory.
			expect(cwd).not.toBe("/repo/plain");
			expect(args).toEqual(["api", "--hostname", "github.com", "repos/o/r/issues/5"]);
		});

		it("falls back to another github.com account on a 404 and names it; never the enterprise one", async () => {
			vi.mocked(runGitHub).mockResolvedValueOnce(notFound).mockResolvedValueOnce(ok({ title: "Private", state: "open" }));
			const out = await previewGitHubRef("o/r#5", PLAIN.id);
			expect(out).toMatchObject({ status: "ok", via: "home" });
			expect(askedAs()).toEqual(["work", "home"]);
		});

		it("never falls back to another identity when the pinned account is not signed in", async () => {
			expect(await previewGitHubRef("o/r#5", PINNED_GONE.id)).toEqual({ status: "pinned-unavailable", login: "left" });
			expect(await previewGitHubRef("o/r#5", PINNED_GHE.id)).toEqual({ status: "pinned-unavailable", login: "corp" });
			expect(runGitHub).not.toHaveBeenCalled();
		});

		it("refuses anything that is not a whole mention, so no text reaches gh's argv", async () => {
			expect(await previewGitHubRef("o/r#5 --method DELETE")).toBeNull();
			expect(await previewGitHubRef("-X/r#1")).toBeNull();
			expect(runGitHub).not.toHaveBeenCalled();
		});
	});
});

// Independent QA: account order, memory, error classification.
describe("previewGitHubRef: edge cases", () => {
	const account = (login: string, active = false, host = "github.com") => ({ login, host, active }) as GitHubAccount;
	const WORK = account("work", true);
	const HOME = account("home");
	const THIRD = account("third");
	const PLAIN = { id: "p-plain", name: "plain", path: "/repo/plain" } as Project;
	const PINNED_GONE = { id: "p-gone", name: "gone", path: "/repo/gone", githubAuthLogin: "former", githubAuthHost: "github.com" } as Project;
	const PINNED_GHE = { id: "p-ghe", name: "ghe", path: "/repo/ghe", githubAuthLogin: "corp", githubAuthHost: "ghe.example.com" } as Project;
	const VIRTUAL = { id: "p-virt", name: "virt", path: "/virtual/x", kind: "virtual" } as unknown as Project;

	const ok = (payload: object) => ({ ok: true, code: 0, stdout: JSON.stringify(payload), stderr: "" });
	const fail = (stderr: string) => ({ ok: false, code: 1, stdout: "", stderr });
	const NOT_FOUND = fail("gh: Not Found (HTTP 404)");

	function accounts(...list: GitHubAccount[]) {
		vi.mocked(getGitHubCliStatus).mockResolvedValue({ authStatus: "authenticated", binaryPath: "/bin/gh", accounts: list } as never);
	}

	beforeEach(() => {
		_resetGitHubRefCache();
		vi.mocked(runGitHub).mockReset();
		vi.mocked(data.loadProjects).mockResolvedValue([PLAIN, PINNED_GONE, PINNED_GHE]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([VIRTUAL]);
		accounts(WORK, HOME, THIRD);
		// Mirrors the real resolveGitHubAccount: an explicit pin that gh does not know throws.
		vi.mocked(resolveGitHubAccount).mockImplementation(async (p) => {
			if (!p.githubAuthLogin) return WORK;
			const hit = [WORK, HOME, THIRD, account("corp", false, "ghe.example.com")].find((a) => a.login === p.githubAuthLogin);
			if (!hit) throw new Error(`Configured GitHub account ${p.githubAuthLogin} is not authenticated in gh`);
			return hit;
		});
	});

	describe("previewGitHubRef: account order and memory", () => {
		it("does not serve a pinned board's not-visible answer to an unpinned board", async () => {
			vi.mocked(data.loadProjects).mockResolvedValue([PLAIN, { ...PLAIN, id: "p-work", githubAuthLogin: "work", githubAuthHost: "github.com" } as Project]);
			vi.mocked(runGitHub).mockResolvedValue(NOT_FOUND);
			expect(await previewGitHubRef("o/r#1", "p-work")).toEqual({ status: "not-visible", accounts: ["work"] });
			vi.mocked(runGitHub).mockReset().mockResolvedValueOnce(NOT_FOUND).mockResolvedValue(ok({ title: "x", state: "open" }));
			expect(await previewGitHubRef("o/r#1", PLAIN.id)).toMatchObject({ status: "ok", via: "home" });
		});
	});

	describe("previewGitHubRef: argv shape", () => {
		it("passes the API path as one argv element for odd but valid names", async () => {
			vi.mocked(runGitHub).mockResolvedValue(ok({ title: "x", state: "open" }));
			for (const ref of ["o/-x#1", "o/.github#2", "o/...#3"]) await previewGitHubRef(ref, PLAIN.id);
			const args = vi.mocked(runGitHub).mock.calls.map(([, , argv]) => argv);
			for (const argv of args) {
				expect(argv.slice(0, 4)).toHaveLength(4);
				expect(argv[3].startsWith("repos/")).toBe(true);
				expect(argv).toHaveLength(4);
			}
			expect(args.map((a) => a[3])).toEqual(["repos/o/-x/issues/1", "repos/o/.github/issues/2", "repos/o/.../issues/3"]);
		});
	});
});
