import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GitHubAccount, Project } from "../../shared/types";

// Independent QA for previewGitHubRef: account order, memory, error classification.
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
const askedAs = () => vi.mocked(runGitHub).mock.calls.map(([selection]) => selection.githubAuthLogin);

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
	// The board's own account always goes first; the remembered one comes next, before the rest.
	const learnThird = async (raw: string) => {
		vi.mocked(runGitHub).mockResolvedValueOnce(NOT_FOUND).mockResolvedValueOnce(NOT_FOUND).mockResolvedValue(ok({ title: "x", state: "open" }));
		expect(await previewGitHubRef(raw, PLAIN.id)).toMatchObject({ status: "ok", via: "third" });
		vi.mocked(runGitHub).mockReset().mockResolvedValue(NOT_FOUND);
	};

	it("remembers the answering account per owner case-insensitively", async () => {
		await learnThird("Acme/r#1");
		await previewGitHubRef("acme/other#2", PLAIN.id);
		expect(askedAs()).toEqual(["work", "third", "home"]);
	});

	it("does not leak one owner's memory to another owner", async () => {
		await learnThird("acme/r#1");
		await previewGitHubRef("other/r#1", PLAIN.id);
		expect(askedAs()).toEqual(["work", "home", "third"]);
	});

	it("falls back to the normal order when the remembered login is no longer signed in", async () => {
		vi.mocked(runGitHub).mockResolvedValueOnce(NOT_FOUND).mockResolvedValue(ok({ title: "x", state: "open" }));
		await previewGitHubRef("acme/r#1", PLAIN.id);
		accounts(WORK, THIRD);
		vi.mocked(runGitHub).mockReset().mockResolvedValueOnce(NOT_FOUND).mockResolvedValue(ok({ title: "x", state: "open" }));
		const out = await previewGitHubRef("acme/r#2", PLAIN.id);
		expect(askedAs()).toEqual(["work", "third"]);
		expect(out).toMatchObject({ status: "ok", via: "third" });
	});

	it("keeps the memory after a later not-visible answer", async () => {
		await learnThird("acme/r#1");
		expect(await previewGitHubRef("acme/r#9", PLAIN.id)).toEqual({ status: "not-visible", accounts: ["work", "third", "home"] });
		vi.mocked(runGitHub).mockClear();
		await previewGitHubRef("acme/r#10", PLAIN.id);
		expect(askedAs()).toEqual(["work", "third", "home"]);
	});

	it("caches a not-visible answer so a re-hover does not run gh again", async () => {
		vi.mocked(runGitHub).mockResolvedValue(NOT_FOUND);
		await previewGitHubRef("o/r#1", PLAIN.id);
		vi.mocked(runGitHub).mockClear();
		expect(await previewGitHubRef("o/r#1", PLAIN.id)).toEqual({ status: "not-visible", accounts: ["work", "home", "third"] });
		expect(runGitHub).not.toHaveBeenCalled();
	});

	it("never caches an ok answer as not-visible, and never caches errors", async () => {
		vi.mocked(runGitHub).mockResolvedValue(fail("error connecting to api.github.com"));
		await previewGitHubRef("o/r#1", PLAIN.id);
		vi.mocked(runGitHub).mockReset().mockResolvedValue(ok({ title: "x", state: "open" }));
		expect(await previewGitHubRef("o/r#1", PLAIN.id)).toMatchObject({ status: "ok" });
	});

	it("does not serve a pinned board's not-visible answer to an unpinned board", async () => {
		vi.mocked(data.loadProjects).mockResolvedValue([PLAIN, { ...PLAIN, id: "p-work", githubAuthLogin: "work", githubAuthHost: "github.com" } as Project]);
		vi.mocked(runGitHub).mockResolvedValue(NOT_FOUND);
		expect(await previewGitHubRef("o/r#1", "p-work")).toEqual({ status: "not-visible", accounts: ["work"] });
		vi.mocked(runGitHub).mockReset().mockResolvedValueOnce(NOT_FOUND).mockResolvedValue(ok({ title: "x", state: "open" }));
		expect(await previewGitHubRef("o/r#1", PLAIN.id)).toMatchObject({ status: "ok", via: "home" });
	});

	it("a board pinned to a login gh no longer has does not silently read as another account", async () => {
		// Decision: "A pinned board asks only its own account". With the pin gone, the
		// lookup must not run as a different identity without saying so.
		vi.mocked(runGitHub).mockResolvedValue(ok({ title: "x", state: "open" }));
		const out = await previewGitHubRef("o/r#1", PINNED_GONE.id);
		const asked = askedAs();
		const readAsOther = asked.length > 0 && asked.some((login) => login !== "former") && out?.status === "ok" && !("via" in out && out.via);
		expect(readAsOther).toBe(false);
	});

	it("documents: a board pinned to an enterprise account gets no github.com preview at all", async () => {
		// Design question for the Orchestrator: the pin names another host, so it says nothing about github.com.
		const out = await previewGitHubRef("o/r#1", PINNED_GHE.id);
		expect(out).toEqual({ status: "pinned-unavailable", login: "corp" });
		expect(runGitHub).not.toHaveBeenCalled();
	});

	it("runs a virtual project's lookup from the home dir, not its pseudo path", async () => {
		vi.mocked(runGitHub).mockResolvedValue(ok({ title: "x", state: "open" }));
		await previewGitHubRef("o/r#1", VIRTUAL.id);
		expect(vi.mocked(runGitHub).mock.calls[0][1]).not.toBe("/virtual/x");
	});

	it("handles an unknown context project like no project", async () => {
		vi.mocked(runGitHub).mockResolvedValue(ok({ title: "x", state: "open" }));
		expect(await previewGitHubRef("o/r#1", "missing")).toMatchObject({ status: "ok" });
		expect(askedAs()).toEqual(["work"]);
	});

	it("still answers when gh status is authenticated but resolveGitHubAccount throws", async () => {
		vi.mocked(resolveGitHubAccount).mockRejectedValue(new Error("boom"));
		vi.mocked(runGitHub).mockResolvedValue(ok({ title: "x", state: "open" }));
		expect(await previewGitHubRef("o/r#1", PLAIN.id)).toEqual({ status: "ok", item: expect.objectContaining({ title: "x" }) });
		expect(askedAs()).toEqual(["work"]);
	});
});

describe("previewGitHubRef: error classification", () => {
	it("does not report a primary rate limit as 'cannot see this'", async () => {
		vi.mocked(runGitHub).mockResolvedValue(fail("gh: API rate limit exceeded for user ID 1. (HTTP 403)"));
		const out = await previewGitHubRef("o/r#1", PLAIN.id);
		expect(out?.status).toBe("error");
	});

	it("does not report a secondary rate limit as 'cannot see this'", async () => {
		vi.mocked(runGitHub).mockResolvedValue(fail("gh: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (HTTP 403)"));
		const out = await previewGitHubRef("o/r#1", PLAIN.id);
		expect(out?.status).toBe("error");
	});

	it("documents: a SAML-protected 403 is an error and stops the fallback", async () => {
		vi.mocked(runGitHub).mockResolvedValue(fail("gh: Resource protected by organization SAML enforcement. (HTTP 403)"));
		expect(await previewGitHubRef("o/r#1", PLAIN.id)).toMatchObject({ status: "error" });
		expect(askedAs()).toEqual(["work"]);
	});

	it("does not read an unrelated 'not found' in stderr as a 404", async () => {
		vi.mocked(runGitHub).mockResolvedValue(fail("error: git executable file not found in $PATH"));
		expect(await previewGitHubRef("o/r#1", PLAIN.id)).toMatchObject({ status: "error" });
	});

	it("reports a timeout as an error and does not try other accounts", async () => {
		vi.mocked(runGitHub).mockResolvedValue(fail("Command timed out after 10000ms"));
		expect(await previewGitHubRef("o/r#1", PLAIN.id)).toMatchObject({ status: "error" });
		expect(askedAs()).toEqual(["work"]);
	});

	it("gives a non-empty message when gh fails with empty stderr", async () => {
		vi.mocked(runGitHub).mockResolvedValue(fail(""));
		expect(await previewGitHubRef("o/r#1", PLAIN.id)).toEqual({ status: "error", message: "gh api failed" });
	});

	it("returns an error result, not a rejection, when gh prints malformed JSON", async () => {
		vi.mocked(runGitHub).mockResolvedValue({ ok: true, code: 0, stdout: "<html>proxy login</html>", stderr: "" });
		await expect(previewGitHubRef("o/r#1", PLAIN.id)).resolves.toMatchObject({ status: "error" });
	});

	it("returns an error result, not a rejection, when gh prints JSON null", async () => {
		vi.mocked(runGitHub).mockResolvedValue({ ok: true, code: 0, stdout: "null", stderr: "" });
		await expect(previewGitHubRef("o/r#1", PLAIN.id)).resolves.toMatchObject({ status: "error" });
	});

	it("does not remember an owner's account when its answer could not be parsed", async () => {
		vi.mocked(runGitHub).mockResolvedValueOnce(NOT_FOUND).mockResolvedValueOnce(NOT_FOUND).mockResolvedValueOnce({ ok: true, code: 0, stdout: "not json", stderr: "" });
		await previewGitHubRef("acme/r#1", PLAIN.id).catch(() => null);
		vi.mocked(runGitHub).mockReset().mockResolvedValue(NOT_FOUND);
		await previewGitHubRef("acme/r#2", PLAIN.id);
		expect(askedAs()).toEqual(["work", "home", "third"]);
	});

	it("reports an error, not not-visible, when no account's token can be read", async () => {
		vi.mocked(runGitHub).mockRejectedValue(new Error("token variable is empty"));
		expect(await previewGitHubRef("o/r#1", PLAIN.id)).toEqual({ status: "error", message: "token variable is empty" });
	});

	it("keeps trying other accounts when one account's token cannot be resolved", async () => {
		vi.mocked(runGitHub)
			.mockRejectedValueOnce(new Error("GitHub account work@github.com is authenticated via GH_TOKEN, but that variable is empty"))
			.mockResolvedValue(ok({ title: "x", state: "open" }));
		await expect(previewGitHubRef("o/r#1", PLAIN.id)).resolves.toMatchObject({ status: "ok" });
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

	it("normalises a leading-zero number in the API path", async () => {
		vi.mocked(runGitHub).mockResolvedValue(ok({ title: "x", state: "open" }));
		await previewGitHubRef("o/r#007", PLAIN.id);
		expect(vi.mocked(runGitHub).mock.calls[0][2][3]).toBe("repos/o/r/issues/7");
	});
});
