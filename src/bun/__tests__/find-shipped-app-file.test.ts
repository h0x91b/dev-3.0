import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SCRIPT_PATH = join(repoRoot, "scripts/find-shipped-app-file.sh");
const CLI_SUFFIX = "Resources/app/cli/dev3";

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function fixture(): string {
	const dir = mkdtempSync(join(tmpdir(), "dev3-find-shipped-"));
	tempDirs.push(dir);
	return dir;
}

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
	return spawnSync("bash", [SCRIPT_PATH, ...args], { cwd, encoding: "utf8", env });
}

describe("find-shipped-app-file.sh", () => {
	it("fails with a message naming the searched roots when the file is genuinely missing", () => {
		const dir = fixture();
		mkdirSync(join(dir, "eb-payload/dev-3.0-canary.app/Contents/Resources/app/bun"), { recursive: true });
		mkdirSync(join(dir, "build/canary-macos-x64"), { recursive: true });

		const result = run(dir, [CLI_SUFFIX, join(dir, "eb-payload"), "./build"]);

		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain(`::error::no ${CLI_SUFFIX} found under: ${join(dir, "eb-payload")} ./build`);
	});
});

