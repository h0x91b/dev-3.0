/**
 * Print the per-machine dev web-access code (used by `bun run dev`).
 *
 * `dev3 remote` and the dev app's web UI authenticate browsers with a token. In
 * dev we want a STABLE token so the agent / `debug-ui` skill can reuse the URL
 * without scraping a rotating JWT — but baking a fixed UUID into source (as the
 * `dev` script used to) leaves one hardcoded secret in the repo forever.
 *
 * Instead we generate a random UUID ONCE per machine and persist it at
 * ~/.dev3.0/dev-web-access-code (0600), reusing it on every `bun run dev`. It is
 * dev-only (prod uses a rotating JWT) and an additive file in the data dir, so
 * it does not touch the frozen ~/.dev3.0 layout. Delete the file to rotate the
 * code. The `debug-ui` skill reads the same file.
 *
 * A run for a QA scope (`DEV3_QA_SCOPE`) reads that file too, but never creates it: without one,
 * the code is kept in the scope's own root.
 *
 * Output: the code on stdout with no trailing newline, so `$(...)` in the `dev`
 * script captures it cleanly as the DEV3_REMOTE_STATIC_CODE value.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { isQaScope } from "../src/shared/qa-scope";
import { qaAccessCodeFile } from "./qa-scope";

// Mirror src/bun/paths.ts: DEV3_HOME = $HOME/.dev3.0 (HOME falls back to homedir()).
const home = process.env.HOME || homedir();
const machineFile = `${home}/.dev3.0/dev-web-access-code`;
const file = isQaScope() ? qaAccessCodeFile(resolve(import.meta.dir, ".."), process.env.DEV3_QA_SCOPE!.trim()) : machineFile;

function readCode(path: string): string | null {
	try {
		return readFileSync(path, "utf-8").trim() || null;
	} catch {
		return null;
	}
}

function readOrCreate(): string {
	const existing = readCode(machineFile) ?? readCode(file);
	if (existing) return existing;
	const code = randomUUID();
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${code}\n`, { mode: 0o600 });
	return code;
}

process.stdout.write(readOrCreate());
