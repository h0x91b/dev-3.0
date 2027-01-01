/**
 * Whether anything besides dev3 answers this session's Codex `PermissionRequest`. Codex's own `hooks/list` reads the
 * user, project, plugin and managed sources; `--profile` and `-c` it cannot take, so those come from the running
 * Codex's command line. The rollout records no hook runs, and a `--profile` TUI serves no socket to ask.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { load } from "js-toml";
import { spawn, spawnSync } from "../../bun/spawn";
import { codexHookCommand, codexPermissionWaitCommand } from "../../shared/agent-hooks";

const LIST_TIMEOUT_MS = 2_000;
/** Profile tables that can change which hooks Codex loads. */
const DISCOVERY_TABLES = ["plugins", "marketplaces", "projects"];
/** Launch flags doing the same: too lossy in a process listing to replay, so they mean "cannot tell". */
const CHANGES_DISCOVERY = /(?:^|\s)(?:-c|--config)[\s=]*["']?(?:hooks|plugins|marketplaces|projects|features(?:=|\.(?:hooks|codex_hooks|plugins)))|(?:^|\s)--(?:enable|disable)[\s=]+(?:hooks|codex_hooks|plugins)\b/;

type ListedHook = { eventName?: string; command?: string; enabled?: boolean };
type HooksEntry = { errors: unknown[]; hooks: ListedHook[] };

const isDev3 = (command: unknown) => command === codexHookCommand() || command === codexPermissionWaitCommand();

function output(cmd: string[]): string {
	const result = spawnSync(cmd, { cwd: process.cwd(), timeout: 1500, stdout: "pipe", stderr: "ignore" });
	if (result.exitCode !== 0) throw new Error(`${cmd[0]} failed`);
	return result.stdout.toString();
}

/** The nearest Codex above this hook: the TUI itself, or the shared server it talks to. */
function codexProcess(): { bin: string; command: string } | null {
	if (process.platform === "win32") {
		const row = output(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `
			$idToRead = ${process.ppid}
			for ($i = 0; $i -lt 8; $i++) {
				$p = Get-CimInstance Win32_Process -Filter "ProcessId=$idToRead"
				if (!$p) { exit 1 }
				if ($p.Name -eq 'codex.exe') { $p.ExecutablePath; $p.CommandLine; break }
				$idToRead = $p.ParentProcessId
			}`]);
		const [bin, command] = row.split(/\r?\n/);
		return bin && isAbsolute(bin) && command ? { bin, command } : null;
	}
	let pid = process.ppid;
	for (let depth = 0; depth < 8 && pid > 1; depth++) {
		const row = output(["/bin/ps", "-ww", "-p", String(pid), "-o", "ppid=,comm="]).trim().match(/^(\d+)\s+(.+)$/);
		if (!row) return null;
		if (/(^|\/)codex$/.test(row[2])) {
			const bin = process.platform === "linux" ? realpathSync(`/proc/${pid}/exe`) : row[2];
			if (!isAbsolute(bin)) return null;
			return { bin, command: output(["/bin/ps", "-ww", "-p", String(pid), "-o", "command="]) };
		}
		pid = Number(row[1]);
	}
	return null;
}

/** A positive match needs no app-server. A profile can also change which plugins or projects supply hooks. */
function configured(path: string, profile = false): boolean {
	const file = statSync(path, { throwIfNoEntry: false });
	if (!file) return profile;
	if (!file.isFile() || file.size > 4 * 1024 * 1024) return true;
	const config = load(readFileSync(path, "utf8")) as Record<string, unknown> & { hooks?: { PermissionRequest?: Array<{ hooks: ListedHook[] }> } };
	if (config.hooks?.PermissionRequest?.some((group) => group.hooks.some((hook) => !isDev3(hook.command)))) return true;
	const features = Object.keys(config.features ?? {});
	return profile && (features.some((key) => ["hooks", "codex_hooks", "plugins"].includes(key)) || DISCOVERY_TABLES.some((key) => config[key] !== undefined));
}

async function listHooks(bin: string, cwd: string): Promise<HooksEntry[] | null> {
	const server = spawn([bin, "app-server"], { cwd, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
	let timer: ReturnType<typeof setTimeout> | undefined;
	const answer = async () => {
		const input = server.stdin as unknown as import("bun").FileSink;
		for (const message of [
			{ id: 1, method: "initialize", params: { clientInfo: { name: "dev3", version: "1" } } },
			{ method: "initialized" },
			{ id: 2, method: "hooks/list", params: { cwds: [cwd] } },
		]) input.write(`${JSON.stringify(message)}\n`);
		await input.flush();
		const decoder = new TextDecoder();
		let rest = "";
		for await (const chunk of server.stdout) {
			const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
			rest = lines.pop() ?? "";
			for (const line of lines) {
				const reply = JSON.parse(line) as { id?: unknown; result?: { data?: HooksEntry[] } };
				if (reply.id === 2) return reply.result?.data ?? null;
			}
		}
		return null;
	};
	try {
		return await Promise.race([answer(), new Promise<null>((resolve) => { timer = setTimeout(resolve, LIST_TIMEOUT_MS, null); })]);
	} finally {
		clearTimeout(timer);
		server.kill(9);
		await server.exited;
	}
}

/** Unknown sources take the same conservative default as a competing handler. */
export async function hasOtherPermissionHook(cwd: unknown, env: NodeJS.ProcessEnv): Promise<boolean> {
	try {
		if (typeof cwd !== "string" || !cwd) return true;
		const home = env.CODEX_HOME || join(env.HOME || homedir(), ".codex");
		if (configured(join(home, "config.toml"))) return true;
		const codex = codexProcess();
		if (!codex) return true;
		// What follows is dev3's protocol text and the task's prompt, not flags.
		const flags = codex.command.split(/developer_instructions=|\s--\s/)[0];
		if (CHANGES_DISCOVERY.test(flags)) return true;
		const name = flags.match(/(?:^|\s)(?:--profile(?:-v2)?[\s=]+|-p[\s=]*)(\S+)/)?.[1];
		if (name && (!/^[\w-]+$/.test(name) || configured(join(home, `${name}.config.toml`), true))) return true;
		const entries = await listHooks(codex.bin, cwd);
		if (entries?.length !== 1 || entries[0].errors.length) return true;
		const handlers = entries[0].hooks.filter((hook) => hook.eventName === "permissionRequest" && hook.enabled !== false);
		// If even this hook is missing, the listing does not describe our session.
		return !handlers.some((hook) => hook.command === codexPermissionWaitCommand()) || handlers.some((hook) => !isDev3(hook.command));
	} catch {
		return true;
	}
}
