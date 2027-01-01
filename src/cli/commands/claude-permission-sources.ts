import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "../../bun/spawn";
import { buildClaudeHooks, CLAUDE_PERMISSION_WAIT_HOOK_SUBCOMMAND } from "../../shared/agent-hooks";
import { claudeConfigLocation } from "../../shared/claude-config-dir";
import { claudePolicyFiles } from "../../shared/claude-policy-files";

function optional<T>(read: () => T): T | undefined {
	try {
		return read();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

function read(path: string): string {
	const file = statSync(path);
	if (!file.isFile() || file.size > 4 * 1024 * 1024) throw new Error("Unknown hook source");
	return readFileSync(path, "utf8");
}

function json(path: string) {
	return JSON.parse(read(path).replace(/^\uFEFF/, ""));
}

// The payload omits --settings and sideloads. Never log the command: it can contain the user's prompt.
function launchCommand(pid: string | undefined): string {
	if (!pid || !/^[1-9]\d*$/.test(pid)) throw new Error("Missing Claude pid");
	const argv = process.platform === "win32"
		? ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `
			$ErrorActionPreference = 'Stop'
			foreach ($key in 'HKLM:', 'HKCU:') {
				$path = "$key\\SOFTWARE\\Policies\\ClaudeCode"
				if ((Test-Path $path) -and (Get-ItemProperty $path).Settings) { exit 1 }
			}
			(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`]
		: ["/bin/ps", "-ww", "-p", pid, "-o", "command="];
	const result = spawnSync(argv, { cwd: process.cwd(), stdout: "pipe", stderr: "ignore", timeout: 1500 });
	if (result.exitCode !== 0 || !String(result.stdout).trim()) throw new Error("Unknown Claude launch");
	return String(result.stdout).split(/\s--\s/)[0];
}

function localSettings(cwd: string): string[] {
	const files = [join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json")];
	for (let root = cwd; root !== dirname(root); root = dirname(root)) {
		const git = join(root, ".git");
		const entry = optional(() => statSync(git));
		if (!entry) continue;
		files.push(join(root, ".claude", "settings.local.json"));
		if (entry.isFile()) {
			const gitDir = resolve(root, read(git).replace(/^gitdir:\s*/, "").trim());
			const common = optional(() => read(join(gitDir, "commondir")));
			if (common) files.push(resolve(gitDir, common.trim(), "..", ".claude", "settings.local.json"));
		}
		break;
	}
	return files;
}

function pluginMayHandle(dir: string): boolean {
	const manifest = optional(() => json(join(dir, ".claude-plugin", "plugin.json")));
	const hooks = optional(() => json(join(dir, "hooks", "hooks.json")));
	// Never execute a module to find out what it registers.
	const sources = [hooks, ...[manifest?.hooks].flat()].filter(Boolean);
	return sources.some((source) => {
		const declaration = typeof source === "string" ? json(resolve(dir, source)) : source;
		return Boolean(declaration.modules || (declaration.hooks ?? declaration).PermissionRequest?.length);
	});
}

function pluginsMayHandle(config: string, choices: Map<string, boolean>): boolean {
	// Plugins can be on by default, with no enabledPlugins entry. An unresolved install is not proof of absence.
	const inventory = optional(() => json(join(config, "plugins", "installed_plugins.json")));
	const installed = inventory ? inventory.plugins : {};
	for (const id of new Set([...Object.keys(installed), ...choices.keys()])) {
		if (choices.get(id) === false || id.endsWith("@builtin")) continue;
		const entries = installed[id];
		if (!entries?.length) return true;
		for (const { installPath } of entries) {
			if (!statSync(installPath).isDirectory() || pluginMayHandle(installPath)) return true;
		}
	}
	const skills = join(config, "skills");
	return (optional(() => readdirSync(skills, { withFileTypes: true })) ?? []).some((child) =>
		(child.isDirectory() || child.isSymbolicLink()) && pluginMayHandle(join(skills, child.name)));
}

/** Claude applies a decision only after every handler exits. Unknown sources belong to the terminal. */
export function claudeHasOtherPermissionHooks(env: NodeJS.ProcessEnv, cwd: unknown): boolean {
	try {
		const project = env.CLAUDE_PROJECT_DIR || (typeof cwd === "string" && cwd);
		if (!project || env.WSL_DISTRO_NAME) return true;
		const { dir } = claudeConfigLocation(env, env.HOME || homedir(), project);
		const files = new Set([join(dir, "settings.json"), ...localSettings(project), ...claudePolicyFiles(dir, { strict: true })]);
		if (typeof cwd === "string" && cwd !== project) for (const file of localSettings(cwd)) files.add(file);
		const command = launchCommand(env.CLAUDE_PID);
		if (/\s--plugin-url\b/.test(command)) return true;
		for (const [, flag, arg] of command.matchAll(/\s--(settings|plugin-dir)(?:=|\s+)("[^"]+"|\S+)/g)) {
			const path = resolve(project, arg.replace(/^"|"$/g, ""));
			if (flag === "plugin-dir") {
				if (/[\\/]agent-hooks[\\/]claude-mod-[a-f0-9]{12}$/.test(path)) continue;
				// A flag can also load a directory of several plugins, or a zip. Only a single manifest is unambiguous.
				if (!statSync(join(path, ".claude-plugin", "plugin.json")).isFile() || pluginMayHandle(path)) return true;
			} else {
				if (!statSync(path).isFile()) return true;
				files.add(path);
			}
		}
		const own = new Set([true, false].flatMap((requireTaskEnv) =>
			buildClaudeHooks({ requireTaskEnv }).PermissionRequest.flatMap((group) => group.hooks.map((hook) => hook.command))));
		let foundWait = false;
		const choices = new Map<string, boolean>();
		for (const path of files) {
			const settings = optional(() => json(path));
			if (!settings) continue;
			for (const group of settings.hooks?.PermissionRequest ?? []) {
				for (const hook of group.hooks) {
					if (hook.type !== "command" || !own.has(hook.command)) return true;
					if (hook.command.includes(CLAUDE_PERMISSION_WAIT_HOOK_SUBCOMMAND)) foundWait = true;
				}
			}
			for (const [id, on] of Object.entries(settings.enabledPlugins ?? {})) choices.set(id, on !== false || choices.get(id) === true);
		}
		// If we cannot even find this hook, Claude read a source we did not see.
		return !foundWait || pluginsMayHandle(dir, choices);
	} catch {
		return true;
	}
}
