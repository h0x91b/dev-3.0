/**
 * The file a running tmux server executes, as the kernel reports it, and whether that file is gone.
 * Read only by `dev3 doctor`: the app's "Restart terminals" pill never looks at the file
 * (decisions/2026/12/18/restart-terminals-only-on-tmux-version-change.md).
 * See decisions/2026/11/24/tmux-server-runs-from-a-hardlink-mirror.md.
 */

/** Under the data root: hardlink mirrors of the app bundle that the launchd tmux server runs from. */
export const TMUX_MIRROR_DIR = "tmux-host";

export type ServerExecutable = { path: string; inode: number | null; links: number | null };

/** The first txt record of `lsof -a -p <pid> -d txt -Fikn`: the program itself (dyld comes after it). */
export function parseLsofExecutable(stdout: string): ServerExecutable | null {
	let inode: number | null = null;
	let links: number | null = null;
	for (const line of stdout.split("\n")) {
		if (line.startsWith("f")) [inode, links] = [null, null];
		else if (line.startsWith("i")) inode = fieldNumber(line);
		else if (line.startsWith("k")) links = fieldNumber(line);
		else if (line.startsWith("n/")) return { path: line.slice(1), inode, links };
	}
	return null;
}

function fieldNumber(line: string): number | null {
	const value = Number(line.slice(1));
	return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * True when the server's file has no links left (`k0`): an update or uninstall deleted it. tccd then
 * cannot read the server's code, and on macOS 27 it does not fall back to whatever now sits at the
 * path. Without a link count, a different inode at the path means the same thing.
 */
export function executableDeleted(executable: ServerExecutable, inodeAt: (path: string) => number | null): boolean {
	if (executable.links !== null) return executable.links === 0;
	if (executable.inode === null) return false;
	const onDisk = inodeAt(executable.path);
	return onDisk !== null && onDisk !== executable.inode;
}

/**
 * The bundle mirror the server runs from (its dir is named by the inode, whatever path lsof names), or null.
 * `orphaned`: the mirror holds the file's only link, so an update or reinstall replaced its bundle, and
 * tccd stops crediting the server. See decisions/2026/12/11/stale-tmux-server-pill.md.
 */
export function serverMirror(executable: ServerExecutable, mirrorRoot: string, exists: (path: string) => boolean): { dir: string; orphaned: boolean } | null {
	if (executable.inode === null) return null;
	const dir = `${mirrorRoot}/${executable.inode}`;
	return exists(dir) ? { dir, orphaned: executable.links === 1 } : null;
}
