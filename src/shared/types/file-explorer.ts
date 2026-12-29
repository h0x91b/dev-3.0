import type { ExtensionManifest } from "../extensions";

// ---- Folder picker ----

/**
 * What a folder that holds a `dev3-extension.json` is, read from its files without running them. `problem`: it cannot
 * be installed, and why.
 */
export type FolderExtension =
	| {
		manifest: ExtensionManifest;
		problem?: undefined;
		/** False: this app's extension API does not suit it, so it would stay off once installed. */
		compatible: boolean;
		/** The copy dev3 has of the same id. */
		installed?: { version: string; sameCode: boolean };
	}
	| { manifest?: undefined; problem: string };

export interface FolderEntry {
	name: string;
	path: string;
	isDir: boolean;
	/** Only with `markExtensions`, and only on a folder that holds an extension manifest: a zip is read once it is opened. */
	extension?: FolderExtension;
}

/** Children listed per directory before `ExplorerListing.truncated` is set. */
export const EXPLORER_MAX_ENTRIES = 2000;

/** One child of a directory in the file explorer (`listExplorerDirectory`). */
export interface ExplorerEntry {
	name: string;
	/** Absolute path, so the renderer never joins paths with a platform separator. */
	path: string;
	/** Root-relative, `/`-separated, used as the tree key and for "copy relative path". */
	relPath: string;
	kind: "file" | "directory";
	/** Matched by the repo's ignore rules; the tree shows it dimmed. */
	ignored: boolean;
	/** Set only for a symlink: the target as the link stores it. `kind` is the target's kind. */
	linkTarget?: string;
}

/**
 * One directory level of the file explorer. The root is the task worktree when a
 * task is given, otherwise the project's own checkout. `error` set ⇒ `entries` empty.
 */
export interface ExplorerListing {
	root: string;
	relPath: string;
	entries: ExplorerEntry[];
	/** More children than the cap; the listing holds the first ones after sorting. */
	truncated?: boolean;
	error?: "no-root" | "outside-root" | "not-found" | "unreadable";
}

/**
 * A folder shown beside the project (`getProjectFolders`): the project's own
 * `extraFolders` setting, Claude's `permissions.additionalDirectories`, or a
 * folder of a VS Code `*.code-workspace` file in the project root.
 */
export interface ProjectFolder {
	/** Absolute, `~` and relative paths already resolved. */
	path: string;
	/** `path` with the home directory written as `~`, for display. */
	displayPath: string;
	name: string;
	source: "dev3" | "claude" | "vscode";
	exists: boolean;
	/** Branch of the checkout the folder belongs to; only filled when requested. */
	branch?: string;
}

export interface FolderListing {
	path: string;
	parent: string | null;
	home: string;
	entries: FolderEntry[];
	/**
	 * Filesystem roots to offer as shortcuts. Windows-only: `parent` is null at
	 * `C:\`, so without these a repo on another drive is unreachable. POSIX has
	 * the single `/` root and omits the field.
	 */
	roots?: string[];
	/** Files in the folder that `entries` leaves out because only folders were asked for. */
	unlistedFiles?: number;
	/** Dotfiles and dot-folders that `entries` leaves out; the Finder's own `.DS_Store` is not counted. */
	unlistedHidden?: number;
	/** The listed folder or zip itself, with `markExtensions`. */
	extension?: FolderExtension;
	/** Present when the requested path could not be read. `entries` is empty then. */
	error?: string;
	/** The causes the picker words itself; absent for any other `error`. */
	errorKind?: "not-found" | "not-a-folder";
}
