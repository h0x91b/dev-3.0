/**
 * One line for the agent of a worktree that lacks some folders (Project Settings → Worktree File Filter, git's sparse
 * checkout): without it a missing folder reads as one the repository does not have. Asked from git each time, because
 * the agent may bring a folder back at any moment.
 */

/** Runs git in the worktree and gives its output, or null when it failed. */
export type GitReader = (args: string[]) => Promise<string | null>;

/** Room for the names; the rest are counted. */
const NAMES_BUDGET = 400;

export async function leftOutFoldersNotice(git: GitReader): Promise<string | null> {
	// Outside cone mode git lists patterns, not folders.
	for (const key of ["core.sparseCheckout", "core.sparseCheckoutCone"]) {
		if ((await git(["config", "--type=bool", "--get", key]))?.trim() !== "true") return null;
	}
	const lines = async (args: string[]) => (await git(args))?.split("\n").filter(Boolean) ?? [];
	const kept = new Set(await lines(["sparse-checkout", "list"]));
	const partial = new Set([...kept].flatMap((folder) => folder.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
	const folders = [
		...await lines(["ls-tree", "-d", "--full-tree", "--name-only", "HEAD"]),
		...(partial.size ? await lines(["ls-tree", "-d", "--full-tree", "--name-only", "HEAD", "--", ...[...partial].map((folder) => `${folder}/`)]) : []),
	];
	const whole = (folder: string) => folder.split("/").some((_, i, parts) => kept.has(parts.slice(0, i + 1).join("/")));
	const leftOut = folders.filter((folder) => !partial.has(folder) && !whole(folder));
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
