import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { GlobalSettings } from "../shared/types";
import { ENV_UNSET } from "../shared/agent-accounts";
import { setWindowsGitPath } from "./git-binary";
import { spawn } from "./spawn";

interface WindowsGit {
	source: "system" | "builtin";
	path: string;
	bash: string;
}

type Choice = GlobalSettings["windowsGit"];
let active: WindowsGit | null = null;
let prepended: string | undefined;

export function windowsGit() {
	return active && existsSync(active.path) && existsSync(active.bash) ? active : null;
}

function resourcesDir(): string {
	const bin = dirname(process.execPath);
	// Desktop: bin/bun.exe. Remote: Resources/app/cli/dev3.exe or its managed copy using the same packaged views.
	if (basename(process.execPath).toLowerCase() === "dev3.exe") {
		const views = process.env.DEV3_VIEWS_DIR;
		return resolve(views && /[\\/]Resources[\\/]app[\\/]views$/i.test(views) ? views : bin, "../..");
	}
	return resolve(bin, "../Resources");
}

async function output(cmd: string[]): Promise<string> {
	try {
		const proc = spawn(cmd, {
			cwd: dirname(cmd[0]), stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, timeout: 3000,
			env: { BASH_ENV: ENV_UNSET, ENV: ENV_UNSET },
		});
		const [code, text] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
		if (code === 0) return text.trim();
	} catch { /* Missing, blocked by policy, or a damaged installation. */ }
	return "";
}

async function probe(path: string, source: WindowsGit["source"]): Promise<WindowsGit | null> {
	if (!isAbsolute(path) || basename(path).toLowerCase() !== "git.exe" || !existsSync(path)) return null;
	if (!(await output([path, "--version"])).startsWith("git version ")) return null;
	let bash = resolve(dirname(path), "../bin/bash.exe");
	// Package-manager shims and Git's ucrt64/bin don't sit next to the launcher. Never accept System32's WSL stub.
	if (source === "system" && (!existsSync(bash) || !/[\\/](cmd|bin)[\\/]git\.exe$/i.test(path))) {
		const sh = await output([path, "var", "GIT_SHELL_PATH"]);
		if (!isAbsolute(sh) || !/[\\/]usr[\\/]bin[\\/]sh\.exe$/i.test(sh)) return null;
		bash = resolve(dirname(sh), "../../bin/bash.exe");
	}
	if (!existsSync(bash) || await output([bash, "--noprofile", "--norc", "-c", 'test -n "$BASH_VERSION" && echo dev3-bash']) !== "dev3-bash") return null;
	return { source, path, bash };
}

export function workingSystemGit(path: string) {
	return probe(path, "system");
}

export async function chooseWindowsGit(choice: Choice, candidates: Iterable<string>, builtin: string, check = probe): Promise<WindowsGit | null> {
	if (choice !== "builtin") {
		for (const path of candidates) {
			if (path.toLowerCase() === builtin.toLowerCase()) continue;
			const git = await check(path, "system");
			if (git) return git;
		}
	}
	return choice === "system" ? null : check(builtin, "builtin");
}

export async function configureWindowsGit(settings: Pick<GlobalSettings, "windowsGit" | "customBinaryPaths">): Promise<void> {
	if (process.platform !== "win32") return;
	const resources = resourcesDir();
	const builtin = join(resources, "git/cmd/git.exe");
	const rg = join(resources, "ripgrep");
	const dirs = (process.env.PATH ?? "").split(";");
	if (prepended && dirs[0] === prepended) dirs.shift();
	const candidates = new Set<string>();
	const custom = settings.customBinaryPaths?.git;
	if (typeof custom === "string") candidates.add(custom);
	for (const dir of dirs) candidates.add(join(dir.replace(/^"|"$/g, ""), "git.exe"));
	for (const root of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs")]) {
		if (root) candidates.add(join(root, "Git/cmd/git.exe"));
	}
	active = await chooseWindowsGit(settings.windowsGit, candidates, builtin);
	setWindowsGitPath(active?.path ?? null);
	// Only dev3 and its children. Never put usr/bin on PATH: it shadows Windows' find and sort.
	prepended = active ? dirname(active.path) : undefined;
	if (prepended) dirs.unshift(prepended);
	if (!dirs.includes(rg) && existsSync(join(rg, "rg.exe"))) dirs.push(rg);
	process.env.PATH = dirs.join(";");
}
