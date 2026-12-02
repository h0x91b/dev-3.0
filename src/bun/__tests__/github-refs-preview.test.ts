import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GitHubAccount, Project } from "../../shared/types";

vi.mock("../data", () => ({
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../github", () => ({
	getGitHubCliStatus: vi.fn(),
	runGitHub: vi.fn(),
}));

import * as data from "../data";
import { getGitHubCliStatus, runGitHub } from "../github";
import { _resetGitHubRefCache, itemFromPayload, previewGitHubRef } from "../github-refs";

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

	it("asks the board's account first, then the one that last saw the owner", async () => {
		const third = account("third");
		vi.mocked(getGitHubCliStatus).mockResolvedValue({ authStatus: "authenticated", binaryPath: "/bin/gh", accounts: [WORK, HOME, third] } as never);
		vi.mocked(runGitHub).mockResolvedValueOnce(notFound).mockResolvedValueOnce(notFound).mockResolvedValueOnce(ok({ title: "x", state: "open" }));
		await previewGitHubRef("o/r#5", PLAIN.id);
		expect(askedAs()).toEqual(["work", "home", "third"]);
		vi.mocked(runGitHub).mockClear();
		vi.mocked(runGitHub).mockResolvedValueOnce(notFound).mockResolvedValue(ok({ title: "y", state: "open" }));
		const out = await previewGitHubRef("O/other#9", PLAIN.id);
		expect(askedAs()).toEqual(["work", "third"]);
		expect(out).toMatchObject({ via: "third" });
	});

	it("asks only the pinned account on a board that pins one", async () => {
		vi.mocked(runGitHub).mockResolvedValue(notFound);
		const out = await previewGitHubRef("o/r#5", PINNED.id);
		expect(out).toEqual({ status: "not-visible", accounts: ["home"] });
		expect(askedAs()).toEqual(["home"]);
	});

	it("never falls back to another identity when the pinned account is not signed in", async () => {
		expect(await previewGitHubRef("o/r#5", PINNED_GONE.id)).toEqual({ status: "pinned-unavailable", login: "left" });
		expect(await previewGitHubRef("o/r#5", PINNED_GHE.id)).toEqual({ status: "pinned-unavailable", login: "corp" });
		expect(runGitHub).not.toHaveBeenCalled();
	});

	it("stops on a 403 instead of walking accounts: rate limit and SAML are not visibility answers", async () => {
		vi.mocked(runGitHub).mockResolvedValue({ ok: false, code: 1, stdout: "", stderr: "gh: API rate limit exceeded for user ID 1. (HTTP 403)" });
		expect(await previewGitHubRef("o/r#5")).toEqual({ status: "error", message: "gh: API rate limit exceeded for user ID 1. (HTTP 403)" });
		_resetGitHubRefCache();
		vi.mocked(runGitHub).mockResolvedValue({ ok: false, code: 1, stdout: "", stderr: "gh: Resource protected by organization SAML enforcement. (HTTP 403)" });
		expect(await previewGitHubRef("o/r#6")).toMatchObject({ status: "error" });
		expect(askedAs()).toEqual(["work", "work"]);
	});

	it("skips an account whose token cannot be read, and reports an error when none could be asked", async () => {
		vi.mocked(runGitHub).mockRejectedValueOnce(new Error("GH_TOKEN is empty")).mockResolvedValueOnce(ok({ title: "x", state: "open" }));
		expect(await previewGitHubRef("o/r#5")).toMatchObject({ status: "ok", via: "home" });
		_resetGitHubRefCache();
		vi.mocked(runGitHub).mockReset();
		vi.mocked(runGitHub).mockRejectedValue(new Error("keyring locked\ndetail"));
		expect(await previewGitHubRef("o/r#5")).toEqual({ status: "error", message: "keyring locked" });
	});

	it("reports an unreadable answer as an error, not as not found", async () => {
		vi.mocked(runGitHub).mockResolvedValue({ ok: true, code: 0, stdout: "<html>", stderr: "" });
		expect(await previewGitHubRef("o/r#5")).toMatchObject({ status: "error" });
	});

	it("remembers a not-visible mention, so a re-hover runs no gh", async () => {
		vi.mocked(runGitHub).mockResolvedValue(notFound);
		await previewGitHubRef("o/r#5");
		vi.mocked(runGitHub).mockClear();
		expect(await previewGitHubRef("o/r#5")).toEqual({ status: "not-visible", accounts: ["work", "home"] });
		expect(runGitHub).not.toHaveBeenCalled();
	});

	it("reports every account it tried when none can see the repo", async () => {
		vi.mocked(runGitHub).mockResolvedValue(notFound);
		expect(await previewGitHubRef("o/r#5")).toEqual({ status: "not-visible", accounts: ["work", "home"] });
	});

	it("stops on a network error", async () => {
		vi.mocked(runGitHub).mockResolvedValue({ ok: false, code: 1, stdout: "", stderr: "error connecting to api.github.com\nmore" });
		expect(await previewGitHubRef("o/r#5")).toEqual({ status: "error", message: "error connecting to api.github.com" });
		expect(askedAs()).toEqual(["work"]);
	});

	it("never runs gh when it is missing or signed out of github.com", async () => {
		vi.mocked(getGitHubCliStatus).mockResolvedValue({ authStatus: "not_installed", binaryPath: null, accounts: [] } as never);
		expect(await previewGitHubRef("o/r#5")).toEqual({ status: "no-gh" });
		vi.mocked(getGitHubCliStatus).mockResolvedValue({ authStatus: "authenticated", binaryPath: "/bin/gh", accounts: [ENTERPRISE] } as never);
		expect(await previewGitHubRef("o/r#5")).toEqual({ status: "no-gh" });
		expect(runGitHub).not.toHaveBeenCalled();
	});

	it("refuses anything that is not a whole mention, so no text reaches gh's argv", async () => {
		expect(await previewGitHubRef("o/r#5 --method DELETE")).toBeNull();
		expect(await previewGitHubRef("-X/r#1")).toBeNull();
		expect(runGitHub).not.toHaveBeenCalled();
	});
});

describe("itemFromPayload", () => {
	it("reads PR states from the issues payload", () => {
		expect(itemFromPayload({ state: "closed", pull_request: { merged_at: "2026-01-01" } })).toMatchObject({ kind: "pr", state: "merged" });
		expect(itemFromPayload({ state: "open", draft: true, pull_request: {} })).toMatchObject({ kind: "pr", state: "draft" });
		expect(itemFromPayload({ state: "closed", pull_request: { merged_at: null } })).toMatchObject({ kind: "pr", state: "closed" });
	});

	it("tells a not-planned issue from a completed one", () => {
		expect(itemFromPayload({ state: "closed", state_reason: "not_planned" })).toMatchObject({ kind: "issue", state: "closed", notPlanned: true });
		expect(itemFromPayload({ state: "closed", state_reason: "completed" })).toMatchObject({ notPlanned: false });
		expect(itemFromPayload({ state: "open", labels: ["raw", { name: "obj" }, {}] }).labels).toEqual(["raw", "obj"]);
	});
});
