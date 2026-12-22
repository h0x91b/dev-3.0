import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { basename, join, sep } from "node:path";

/**
 * The throwaway world `dev3 extension dev` runs in: its own home, data root, logs and sockets. Trust for the
 * extension under work is recorded only here, so the user's `~/.dev3.0` and their consent are never touched.
 */
const ROOT_PREFIX = "dev3-ext-";
const MARKER = ".dev3-extension-dev";
/** A Unix socket path stops at 104 bytes on macOS; `<root>/s/<pid>.sock` must fit. */
const ROOT_LENGTH_LIMIT = 80;

/** Everything a Bun server needs from the caller's shell, and nothing that names an account or a dev3 instance. */
const INHERITED_ENV = ["PATH", "LANG", "LC_ALL", "TERM", "TZ", "TMPDIR", "TEMP", "TMP", "SystemRoot", "SYSTEMROOT", "windir", "ComSpec", "PATHEXT", "NUMBER_OF_PROCESSORS"] as const;

export function createExtensionDevRoot(temp = tmpdir(), platform: NodeJS.Platform = process.platform): string {
	const base = platform !== "win32" && temp.length + ROOT_PREFIX.length + 7 > ROOT_LENGTH_LIMIT ? "/tmp" : temp;
	const root = realpathSync(mkdtempSync(join(base, ROOT_PREFIX)));
	writeFileSync(join(root, MARKER), "");
	return root;
}

export function extensionDevEnv(root: string, parent: Record<string, string | undefined> = process.env): Record<string, string> {
	const env: Record<string, string> = {};
	for (const key of INHERITED_ENV) if (parent[key]) env[key] = parent[key]!;
	const home = join(root, "home");
	return {
		...env,
		HOME: home,
		USERPROFILE: home,
		APPDATA: join(home, "AppData", "Roaming"),
		LOCALAPPDATA: join(home, "AppData", "Local"),
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_CACHE_HOME: join(home, ".cache"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		DEV3_HOME: join(root, "data"),
		DEV3_LOG_DIR: join(root, "logs"),
		TMUX_TMPDIR: join(root, "t"),
		DEV3_HEADLESS: "1",
		DEV3_TELEMETRY: "off",
		DO_NOT_TRACK: "1",
		DEV3_REMOTE_HOST: "127.0.0.1",
		DEV3_REMOTE_PORT: "0",
		DEV3_REMOTE_NO_TUNNEL: "1",
		DEV3_REMOTE_STATIC_CODE: randomBytes(24).toString("hex"),
		...(parent.DEV3_VIEWS_DIR ? { DEV3_VIEWS_DIR: parent.DEV3_VIEWS_DIR } : {}),
	};
}

/**
 * A name of its own for every run. Cookies ignore ports, so on 127.0.0.1 the page would replace the session of the
 * user's own `dev3 remote` and extension code could read cookies of every other local server.
 */
export function extensionDevOrigin(port: number, label = randomBytes(6).toString("hex")): string {
	return `http://ext-${label}.localhost:${port}/`;
}

/**
 * Refuses to go on unless this process lives entirely in a root `createExtensionDevRoot` made. The host records
 * trust with no one asked, so a run that reached the user's real store would be a consent nobody gave.
 */
export function assertExtensionDevScope(root: string, env: Record<string, string | undefined> = process.env, home = homedir()): void {
	const real = existsSync(root) ? realpathSync(root) : "";
	if (!real || !basename(real).startsWith(ROOT_PREFIX) || !existsSync(join(real, MARKER))) throw new Error(`${root} is not an extension dev root`);
	const inside = (path: string | undefined) => !!path && path.startsWith(`${real}${sep}`);
	for (const [name, path] of [["DEV3_HOME", env.DEV3_HOME], ["HOME", home], ["DEV3_LOG_DIR", env.DEV3_LOG_DIR], ["TMUX_TMPDIR", env.TMUX_TMPDIR]] as const) {
		if (!inside(path)) throw new Error(`${name} (${path ?? "unset"}) is outside the extension dev root`);
	}
}

export function prepareExtensionDevRoot(root: string): void {
	for (const dir of ["home", "data", "logs", "t", "s", "board"]) mkdirSync(join(root, dir), { recursive: true });
}

/** Deletes a root this command made; anything without its marker is left alone. */
export function removeExtensionDevRoot(root: string): void {
	if (!basename(root).startsWith(ROOT_PREFIX) || !existsSync(join(root, MARKER))) return;
	rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
