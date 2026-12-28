import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import type { FirstVersionPlan, FirstVersionPlanResult, LeftOutReason } from "../shared/types";
import { WELL_KNOWN_CLONE_PATHS } from "./cow-clone";
import * as git from "./git";
import { IGNORED_FOLDER_JUNK } from "./folder-junk";

const MAX_FILES = 10_000;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_SCANNED_BYTES = 1024 * 1024;
const LISTING_TIMEOUT_MS = 20_000;

const DEPENDENCY_FOLDERS = new Set(["node_modules", ".venv", "venv"]);
const SECRET_FOLDERS = new Set([".ssh", ".aws", ".gnupg", ".kube"]);
const SECRET_FILES = new Set([
	".netrc", "_netrc", ".npmrc", ".pypirc", ".pgpass", ".git-credentials", ".htpasswd", ".envrc", "credentials", "credentials.json",
]);
const SECRET_EXTENSIONS = new Set([".pem", ".p12", ".pfx", ".jks", ".keystore", ".kdbx", ".ppk", ".asc", ".gpg", ".ovpn"]);
const ENV_FILE = /^\.env(\.|$)/i;
const ENV_EXAMPLE = /\.(example|sample|template|dist)$/i;
const PRIVATE_KEY_FILE = /^id_(rsa|dsa|ecdsa|ed25519)/i;
/** Source files often carry these words; only a document or a data file named so is held back. */
const SECRET_WORD = /passw(or)?d|passphrase|secret|credential|service[-_ ]?account|api[-_ ]?key|пароль|пароли|contraseña|senha/i;
const DOCUMENT_EXTENSIONS = new Set([
	"", ".txt", ".md", ".rtf", ".json", ".yml", ".yaml", ".toml", ".ini", ".cfg", ".conf", ".properties", ".csv", ".tsv",
	".xls", ".xlsx", ".doc", ".docx", ".pdf", ".odt", ".ods", ".pages", ".numbers",
]);
const SECRET_CONTENT = new RegExp([
	"-----BEGIN [A-Z ]*PRIVATE KEY",
	"\\b(AKIA|ASIA)[0-9A-Z]{16}\\b",
	"\\bgh[pousr]_[A-Za-z0-9]{36,}",
	"\\bgithub_pat_[A-Za-z0-9_]{40,}",
	"\\bglpat-[A-Za-z0-9_-]{20,}",
	"\\bsk-[A-Za-z0-9_-]{32,}",
	"\\b[sr]k_live_[A-Za-z0-9]{20,}",
	"\\bxox[abprs]-[A-Za-z0-9-]{20,}",
	"\\bAIza[0-9A-Za-z_-]{35}",
	"\\bnpm_[A-Za-z0-9]{36}",
].join("|"));

function namedLikeSecret(path: string): boolean {
	const parts = path.split("/");
	const name = parts.pop() ?? "";
	if (parts.some((part) => SECRET_FOLDERS.has(part.toLowerCase()))) return true;
	if (ENV_FILE.test(name)) return !ENV_EXAMPLE.test(name);
	const ext = extname(name).toLowerCase();
	return SECRET_FILES.has(name.toLowerCase())
		|| SECRET_EXTENSIONS.has(ext)
		|| (PRIVATE_KEY_FILE.test(name) && ext !== ".pub")
		|| (SECRET_WORD.test(name.normalize("NFC")) && DOCUMENT_EXTENSIONS.has(ext));
}

async function examine(root: string, path: string): Promise<{ size: number } | { reason: LeftOutReason }> {
	if (path.endsWith("/")) return { reason: "repository" };
	if (namedLikeSecret(path)) return { reason: "secret" };
	try {
		const absolute = join(root, path);
		const stat = await lstat(absolute);
		if (stat.isSymbolicLink()) return { size: stat.size };
		if (stat.size > MAX_FILE_BYTES) return { reason: "large" };
		const content = stat.size <= MAX_SCANNED_BYTES ? await readFile(absolute, "latin1") : "";
		return SECRET_CONTENT.test(content) ? { reason: "secret" } : { size: stat.size };
	} catch {
		return { reason: "unreadable" };
	}
}

function ignoredReason(path: string): LeftOutReason {
	return DEPENDENCY_FOLDERS.has(basename(path)) ? "dependencies" : "ignored";
}

/**
 * What a first commit of a plain folder would hold, and what stays out of it and why.
 * Read-only: git lists the folder through a throwaway repository in the temp dir, so
 * the folder's own .gitignore and the user's global ignores apply before any `git init`.
 */
export async function planFirstVersion(path: string): Promise<FirstVersionPlanResult> {
	const scratch = mkdtempSync(join(tmpdir(), "dev3-first-version-"));
	try {
		const init = await git.run(["git", "init", "--quiet"], scratch);
		if (!init.ok) return { ok: false, reason: "failed", error: init.stderr };
		const list = (...flags: string[]) => git.run(
			["git", "ls-files", "-z", "--others", "--exclude-standard", ...[...IGNORED_FOLDER_JUNK, ...DEPENDENCY_FOLDERS].flatMap((name) => ["-x", name]), ...flags],
			path,
			{ timeoutMs: LISTING_TIMEOUT_MS, env: { GIT_DIR: join(scratch, ".git"), GIT_WORK_TREE: path } },
		);
		const [candidates, ignored] = await Promise.all([list(), list("--ignored", "--directory")]);
		if (candidates.timedOut || ignored.timedOut) return { ok: false, reason: "too-big" };
		if (!candidates.ok || !ignored.ok) return { ok: false, reason: "failed", error: candidates.stderr || ignored.stderr };

		const paths = candidates.stdout.split("\0").filter(Boolean);
		if (paths.length > MAX_FILES) return { ok: false, reason: "too-big" };
		const files: FirstVersionPlan["files"] = [];
		const leftOut: FirstVersionPlan["leftOut"] = [];
		let totalBytes = 0;
		for (const file of paths) {
			const found = await examine(path, file);
			if ("reason" in found) {
				leftOut.push({ path: file, reason: found.reason });
				continue;
			}
			files.push({ path: file, size: found.size });
			totalBytes += found.size;
			if (totalBytes > MAX_TOTAL_BYTES) return { ok: false, reason: "too-big" };
		}
		for (const file of ignored.stdout.split("\0").filter(Boolean)) {
			if (!IGNORED_FOLDER_JUNK.has(basename(file))) leftOut.push({ path: file, reason: ignoredReason(file) });
		}
		// Adding the project copies these into every task as long as Git holds nothing under them.
		const copied = WELL_KNOWN_CLONE_PATHS.filter((clone) => !files.some((file) => `${file.path}/`.startsWith(`${clone}/`)));
		for (const file of leftOut) {
			if (copied.some((clone) => `${file.path}/`.startsWith(`${clone}/`))) file.copied = true;
		}
		const id = createHash("sha256").update(JSON.stringify([path, files, leftOut])).digest("hex");
		return { ok: true, plan: { id, path, files, leftOut, totalBytes } };
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
