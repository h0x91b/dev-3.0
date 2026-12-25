import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { withResolvedCodexBinary } from "../rpc-handlers/shared-pure";

// ---------------------------------------------------------------------------
// Codex's filesystem-sandbox helper re-execs Codex's own binary and allows the
// canonicalized path as the helper's read root, while `sandbox-exec` is handed
// the path Codex was started with. A Homebrew install starts through a symlink,
// so the helper exec is denied (exit 71) under any profile without full-disk
// read — dev3's own profile included. Launching the resolved path is what makes
// the two agree; these cases pin who gets rewritten and who does not.
// ---------------------------------------------------------------------------

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function asPlatform(value: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { value, configurable: true });
}

let dir: string;
let target: string;
let link: string;
let plain: string;

beforeAll(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "codex-bin-")));
	target = join(dir, "codex-real");
	link = join(dir, "codex");
	plain = join(dir, "codex-plain");
	writeFileSync(target, "");
	writeFileSync(plain, "");
	symlinkSync(target, link);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

afterEach(() => {
	if (realPlatform) Object.defineProperty(process, "platform", realPlatform);
});

describe("withResolvedCodexBinary", () => {
	it("starts a symlinked Codex by the path the sandbox helper will allow, bare or quoted", () => {
		asPlatform("darwin");
		expect(withResolvedCodexBinary("codex --model x", "codex", link)).toBe(`${target} --model x`);
		expect(withResolvedCodexBinary("codex", "codex", link)).toBe(target);
		const spaced = join(dir, "with space");
		const spacedLink = join(dir, "codex-spaced-link");
		writeFileSync(spaced, "");
		symlinkSync(spaced, spacedLink);
		expect(withResolvedCodexBinary("codex -x", "codex", spacedLink)).toBe(`'${spaced}' -x`);
	});
});
