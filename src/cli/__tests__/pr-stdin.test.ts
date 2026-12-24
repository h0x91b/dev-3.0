import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireTestSandbox } from "../../../test-isolation";
import { buildTaskPrDeepLinkSection, deepLinkSchemeRegistered } from "../../shared/deep-link";
import { projectStorageKey } from "../../shared/project-storage-key";
import { CLI_EXIT_CODE_USAGE_ERROR } from "../../shared/cli-exit-codes";

/**
 * The real CLI under a real shell, with `git` and `gh` replaced by recorders:
 * only this layer shows what `--description -` hands to `gh pr create`.
 */

const CLI_ENTRY = fileURLToPath(new URL("../entry.ts", import.meta.url));
const PROJECT_ID = "aaaa1111-2222-3333-4444-555555555555";
const TASK_ID = "a130aaaa-1111-2222-3333-444444444444";
const BODY = "First line\nSecond line";
const HEREDOC = `<<'BODY'\n${BODY}\nBODY`;
/** The dev3:// link is only added where the scheme is registered, so Linux CI expects none. */
const FOOTER = deepLinkSchemeRegistered() ? buildTaskPrDeepLinkSection(TASK_ID) : "";

let root: string;
let dev3Home: string;
let worktree: string;
let binDir: string;
let callsDir: string;

/** Records its argv NUL-separated in `<callsDir>/<binary>-<first two args>`. */
function writeStub(name: string, body: string): void {
	const path = join(binDir, name);
	writeFileSync(path, `#!/bin/sh\nprintf '%s\\0' "$@" > "$STUB_CALLS/${name}-$1-$2"\n${body}\nexit 0\n`);
	chmodSync(path, 0o755);
}

/** Runs `dev3 pr create --title T <tail>` through bash, so heredocs and pipes are the real thing. */
function prCreate(tail: string, before = ""): { status: number | null; stderr: string } {
	const res = spawnSync("bash", ["-c", `${before}bun "$CLI_ENTRY" pr create --title "Test stdin" ${tail}`], {
		cwd: worktree,
		encoding: "utf-8",
		timeout: 15_000,
		env: {
			...process.env,
			GH_TOKEN: "",
			GITHUB_TOKEN: "",
			HOME: root,
			DEV3_HOME: dev3Home,
			CLI_ENTRY,
			STUB_CALLS: callsDir,
			PATH: `${binDir}${delimiter}${process.env.PATH}`,
		},
	});
	return { status: res.status, stderr: res.stderr };
}

function publishedBody(): string | undefined {
	const file = join(callsDir, "gh-pr-create");
	if (!existsSync(file)) return undefined;
	const argv = readFileSync(file, "utf-8").split("\0");
	return argv[argv.indexOf("--body") + 1];
}

beforeAll(() => {
	root = mkdtempSync(join(requireTestSandbox(), "cli-pr-stdin-"));
	dev3Home = join(root, ".dev3.0");
	binDir = join(root, "bin");
	const checkout = join(root, "checkout");
	const slug = projectStorageKey(checkout);
	worktree = join(dev3Home, "worktrees", slug, TASK_ID.slice(0, 8), "worktree");
	for (const dir of [binDir, checkout, worktree, join(dev3Home, "data", slug)]) mkdirSync(dir, { recursive: true });
	writeFileSync(join(dev3Home, "projects.json"), JSON.stringify([{ id: PROJECT_ID, name: "Alpha", path: checkout }]));
	writeFileSync(
		join(dev3Home, "data", slug, "tasks.json"),
		JSON.stringify([{ id: TASK_ID, projectId: PROJECT_ID, seq: 130, title: "Alpha 130", status: "in-progress" }]),
	);
	writeStub("git", '[ "$1" = rev-parse ] && echo feat/thing\n[ "$1" = config ] && exit 1');
	writeStub("gh", '[ "$1 $2" = "pr create" ] && echo https://github.com/acme/app/pull/42');
});

beforeEach(() => {
	callsDir = mkdtempSync(join(root, "calls-"));
	rmSync(join(dev3Home, "settings.json"), { force: true });
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("dev3 pr create --description - (real process)", () => {
	it("publishes every heredoc line, then the origin-task footer once", () => {
		const run = prCreate(`--description - ${HEREDOC}`);

		expect(run.stderr).toBe("");
		expect(publishedBody()).toBe(`${BODY}${FOOTER}`);
	});

	it("publishes a piped body alone when the footer is turned off", () => {
		writeFileSync(join(dev3Home, "settings.json"), JSON.stringify({ prOriginTaskLink: false }));

		prCreate("--description=-", "printf 'First line\\nSecond line\\n' | ");

		expect(publishedBody()).toBe(BODY);
	});

	it("leaves an inline description alone and does not read stdin for it", () => {
		prCreate(`--description "Inline - text" ${HEREDOC}`);

		expect(publishedBody()).toBe(`Inline - text${FOOTER}`);
	});

	it("refuses an empty stdin before anything is pushed or opened", () => {
		const run = prCreate("--description - </dev/null");

		expect(run.status).toBe(CLI_EXIT_CODE_USAGE_ERROR);
		expect(run.stderr).toContain("stdin was empty");
		expect(existsSync(join(callsDir, "git-push---set-upstream"))).toBe(false);
		expect(publishedBody()).toBeUndefined();
	});
});
