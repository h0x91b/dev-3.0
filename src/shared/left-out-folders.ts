/**
 * One line for the agent of a worktree that lacks some folders (Project Settings → Worktree File Filter, git's sparse
 * checkout): without it a missing folder reads as one the repository does not have. Asked from git each time, because
 * the agent may bring a folder back at any moment.
 */

/** Runs git in the worktree and gives its output, or null when it failed. */
export type GitReader = (args: string[]) => Promise<string | null>;

/** Room for the names; the rest are counted. */
const NAMES_BUDGET = 400;

/** Rules for "everything except these folders", which folders added to the repository later pass too. The last match wins. */
export function exceptFoldersRules(excluded: string[], alwaysKept: string[]): { cone: false; patterns: string[] } {
	const pattern = (folder: string) => `/${folder.replace(/[\\*?[\]]/g, "\\$&")}`;
	return { cone: false, patterns: [...new Set(["/*", ...excluded.map((folder) => `!${pattern(folder)}`), ...alwaysKept.map(pattern)])] };
}

type GitLines = (args: string[]) => Promise<string[]>;

/** Reads {@link exceptFoldersRules} back. A folder brought back later is a pattern after its exclusion. */
async function excludedFolders(lines: GitLines): Promise<string[]> {
	const plain = (pattern: string) => pattern.replace(/^\/|\/$/g, "").replace(/\\(.)/g, "$1");
	const out = new Set<string>();
	for (const pattern of await lines(["sparse-checkout", "list"])) {
		if (pattern.startsWith("!")) out.add(plain(pattern.slice(1)));
		else for (const folder of out) if (`${folder}/`.startsWith(`${plain(pattern)}/`)) out.delete(folder);
	}
	// Only what this branch really has: the setting may name a folder that is gone.
	return out.size ? lines(["--literal-pathspecs", "ls-tree", "--full-tree", "--name-only", "HEAD", "--", ...out]) : [];
}

async function unlistedFolders(lines: GitLines): Promise<string[]> {
	const kept = new Set(await lines(["sparse-checkout", "list"]));
	const partial = new Set([...kept].flatMap((folder) => folder.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
	const folders = [
		...await lines(["ls-tree", "-d", "--full-tree", "--name-only", "HEAD"]),
		...(partial.size ? await lines(["ls-tree", "-d", "--full-tree", "--name-only", "HEAD", "--", ...[...partial].map((folder) => `${folder}/`)]) : []),
	];
	const whole = (folder: string) => folder.split("/").some((_, i, parts) => kept.has(parts.slice(0, i + 1).join("/")));
	return folders.filter((folder) => !partial.has(folder) && !whole(folder));
}

export async function leftOutFoldersNotice(git: GitReader): Promise<string | null> {
	const on = async (key: string) => (await git(["config", "--type=bool", "--get", key]))?.trim() === "true";
	if (!await on("core.sparseCheckout")) return null;
	const lines: GitLines = async (args) => (await git(args))?.split("\n").filter(Boolean) ?? [];
	const leftOut = await (await on("core.sparseCheckoutCone") ? unlistedFolders(lines) : excludedFolders(lines));
	if (leftOut.length === 0) return null;
	let names = "";
	let shown = 0;
	for (const folder of leftOut) {
		const next = names ? `${names}, ${folder}` : folder;
		if (next.length > NAMES_BUDGET) break;
		names = next;
		shown++;
	}
	const more = leftOut.length > shown ? `${names ? " and " : ""}${leftOut.length - shown} more (compare \`git ls-tree -d --name-only HEAD\` with the disk)` : "";
	return `Folders in git that are not on disk in this worktree, left out on purpose, not deleted: ${names}${more}. Get one with \`git sparse-checkout add <folder>\`; read one file with \`git show HEAD:<path>\`.`;
}
