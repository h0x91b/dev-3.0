/** The three steps of a first start: whether they are needed, what AI is there, and what the picked folder is. */
import { mkdir, readdir, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { DEV3_AGENT_ID, launchDefault } from "../shared/dev3-agent";
import { type FirstStart, type FirstStartAi, type PickedFolder, SAMPLE_OFFERS } from "../shared/first-start";
import { dev3FallbackAccount } from "../shared/harness-accounts";
import type { GlobalSettings, HarnessReadinessReport } from "../shared/types";
import * as data from "./data";
import * as git from "./git";
import { gitInstalled } from "./git-binary";
import { probeGitInit, untrackingParentRepo } from "./git-init-in-place";
import { isOwnHarnessEnabled } from "./harness-visibility";
import { canBorrowCodex, listHarnessAccounts } from "./harness/accounts";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";

const log = createLogger("first-start");

const SHOWN_FILES = 5;
const CODEX_AGENT_ID = "builtin-codex";

/** A project of one's own, even a removed one, or any task on any board. A file that cannot be read counts as work: it may hold some. */
async function hasWorked(): Promise<boolean> {
	try {
		if (await data.everAddedProject()) return true;
		const boards = await data.loadVirtualProjects();
		if (boards.some((board) => !board.builtin)) return true;
		return (await Promise.all(boards.map((board) => data.loadTasksUnfiltered(board)))).some((tasks) => tasks.length > 0);
	} catch (error) {
		log.warn("Could not tell whether anybody has worked here", { error: String(error) });
		return true;
	}
}

function aiFor(settings: GlobalSettings, report: HarnessReadinessReport): FirstStartAi | null {
	if (report.usable.includes(DEV3_AGENT_ID)) {
		const { accounts, defaultId } = listHarnessAccounts();
		const account = dev3FallbackAccount(accounts, defaultId, (entry) => entry.signIns.length > 0);
		if (account?.signIns[0]) return { kind: "dev3", provider: account.signIns[0].provider, type: account.signIns[0].type, accountId: account.id, ...(account.borrowed ? { borrowed: account.borrowed } : {}) };
	}
	const { agentId } = launchDefault(settings, false);
	const agent = report.harnesses.find((entry) => entry.agentId === agentId);
	return agent?.installed && agent.signIn === "signed-in" ? { kind: "cli", name: agent.name, ...(agentId === CODEX_AGENT_ID ? { codex: true as const } : {}) } : null;
}

export async function readFirstStart(settings: GlobalSettings, readiness: () => Promise<HarnessReadinessReport>): Promise<FirstStart> {
	if (!isOwnHarnessEnabled() || await hasWorked()) return { needed: false, skipped: false, ai: null };
	const skipped = settings.firstStartSkipped === true;
	return { needed: !skipped, skipped, ai: aiFor(settings, await readiness()), ...(canBorrowCodex() ? { codexSignIn: true as const } : {}) };
}

const within = (path: string, parent: string) => path === parent || path.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);

export async function inspectPickedFolder(picked: string): Promise<PickedFolder> {
	const path = await realpath(picked).catch(() => null);
	if (!path) return { ok: false, reason: "unreadable" };
	const [home, own] = await Promise.all([homedir(), DEV3_HOME].map((dir) => realpath(dir).catch(() => dir)));
	if (within(path, own)) return { ok: false, reason: "dev3-data" };
	// The home folder or anything above it: "these very files" would be everything they have.
	if (within(home, path) || dirname(path) === path) return { ok: false, reason: "too-wide" };
	const name = basename(path);
	if (gitInstalled() && await git.isGitRepo(path) && !await probeGitInit(path) && !await untrackingParentRepo(path)) {
		return { ok: true, path: picked, name, kind: "repo", branch: await git.getCurrentBranch(path).catch(() => null) };
	}
	try {
		const files = (await readdir(path, { withFileTypes: true })).filter((entry) => entry.isFile() && !entry.name.startsWith(".")).map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
		return { ok: true, path: picked, name, kind: "folder", files: files.slice(0, SHOWN_FILES), fileCount: files.length };
	} catch {
		return { ok: false, reason: "unreadable" };
	}
}

const MOST_SAMPLE_FOLDERS = 20;

/**
 * Three files to try a first job on, in a folder of their own in the home folder, where they are easy to find and to
 * delete. One made before is used as it is; a folder of that name with anything else in it is never written to.
 */
export async function makeSampleFolder({ name, texts }: { name: string; texts: string[] }): Promise<PickedFolder> {
	const base = basename(name.trim());
	if (!base || base.startsWith(".") || texts.length !== SAMPLE_OFFERS.length) throw new Error("A sample folder needs a name and its texts");
	for (let n = 1; n <= MOST_SAMPLE_FOLDERS; n++) {
		const path = join(homedir(), n === 1 ? base : `${base} ${n}`);
		try {
			await mkdir(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			const there = await readdir(path).catch(() => [] as string[]);
			if (SAMPLE_OFFERS.every((file) => there.includes(file))) return inspectPickedFolder(path);
			continue;
		}
		await Promise.all(SAMPLE_OFFERS.map((file, index) => writeFile(join(path, file), texts[index], { flag: "wx" })));
		return inspectPickedFolder(path);
	}
	throw new Error(`Folders named "${base}" are in the way`);
}
