import { executableDeleted, parseLsofExecutable, serverMirror } from "../../shared/tmux-server-executable";
import type { CheckResult } from "./doctor";
import { DOCS_URL, classifyAccessError, findTerminalHost, macPrivacyFolder, type RepoAccessDeps } from "./doctor-repo-access";

// Names the dev3 tmux server hosting this pane, whether the file it runs survived updates, and
// probes a protected project folder from this terminal's own process (it shares the server's access).
// See decisions/2026/12/18/tmux-server-runs-from-a-cdhash-keyed-clone.md.

export interface TmuxServerDeps extends Pick<RepoAccessDeps, "platform" | "home" | "pid" | "processInfo" | "probeDir"> {
	/** `lsof -a -p <pid> -d txt -Fikn` output; null when it fails. */
	lsofExecutable: (pid: number) => string | null;
	/** The inode now at `path`; null when it cannot be read. */
	inode: (path: string) => number | null;
	/** Paths of the projects on the boards; empty when unreadable. */
	projectPaths: () => string[];
	/** Root of the bundle copies the launchd server runs from (build-keyed clones, legacy inode-named mirrors). */
	mirrorRoot: string;
}

const LABEL = "tmux server";
const RESTART_HINTS = [
	"An update, reinstall or uninstall replaced the dev-3.0 copy this server runs, so macOS can cut every pane's folder access at its next check.",
	"Click the yellow ! (Restart terminals) in dev-3.0's header once no agent is mid-turn; running agents are hibernated and woken again on their own.",
];
// This check cannot tell a launchd server from one an older dev3 daemonized, and a restart is the fix for the latter.
const DENIED_HINTS = [
	"This server's executable is intact; the `repository access` line lists the likely causes.",
	"If an earlier dev-3.0 run started this server, it restarts under the fixed setup once every task terminal is closed (or after a logout).",
	`Details: ${DOCS_URL}`,
];

/** Null unless this runs in a pane of dev3's bundled tmux on macOS: no other server is dev3's to restart. */
export function checkTmuxServer(deps: TmuxServerDeps): CheckResult | null {
	if (deps.platform !== "darwin") return null;
	const host = findTerminalHost(deps);
	if (host?.kind !== "tmux" || !host.path.includes(".app/Contents/")) return null;
	const lsof = deps.lsofExecutable(host.pid);
	const executable = lsof === null ? null : parseLsofExecutable(lsof);
	const gone = executable !== null && executableDeleted(executable, deps.inode);
	const mirror = executable && serverMirror(executable, deps.mirrorRoot, (path) => deps.inode(path) !== null);
	const deleted = gone || mirror?.orphaned === true;
	const runs = !executable
		? ", executable unreadable"
		: gone
			? ` runs ${executable.path} (inode ${executable.inode ?? "?"}), which is no longer on disk`
			: mirror
				? ` runs its copy in ${mirror.dir}${mirror.orphaned ? ", whose dev-3.0 bundle was since replaced" : ""}`
				: ` runs ${executable.path}`;
	const probe = probeProtectedProject(deps);
	const detail = `pid ${host.pid}${runs}; ${probe.text}`;
	if (probe.denied) return { label: LABEL, status: "fail", detail, hints: deleted ? RESTART_HINTS : DENIED_HINTS };
	if (deleted) return { label: LABEL, status: "warn", detail, hints: RESTART_HINTS };
	return { label: LABEL, status: "ok", detail };
}

/** Lists the first present project inside a macOS privacy folder from this process. */
function probeProtectedProject(deps: TmuxServerDeps): { text: string; denied: boolean } {
	for (const project of deps.projectPaths()) {
		const folder = macPrivacyFolder(project, deps.home);
		if (!folder) continue;
		const code = deps.probeDir(project);
		const cause = classifyAccessError(code);
		if (cause === "missing") continue;
		if (cause === "ok") return { text: `${folder} readable (${project})`, denied: false };
		if (cause === "denied") return { text: `${folder} denied (EPERM reading ${project})`, denied: true };
		return { text: `${folder} probe inconclusive (${code} reading ${project})`, denied: false };
	}
	return { text: "no project in a protected folder to probe", denied: false };
}
