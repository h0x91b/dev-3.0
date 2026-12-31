export type PathShell = "posix" | "powershell" | "cmd" | "unknown";

/** The connected pane's launch record, never the viewer's OS or the host's default shell. */
export function panePathShell(platform: string, executable?: string): PathShell {
	if (platform !== "win32") return "posix";
	const name = executable?.split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, "");
	switch (name) {
		case "powershell": case "pwsh": return "powershell";
		case "cmd": return "cmd";
		case "sh": case "bash": case "zsh": return "posix";
		default: return "unknown";
	}
}

export function quotePosix(path: string): string {
	return `'${path.replace(/'/g, "'\\''")}'`;
}

/** Literal arguments at a word boundary. A control byte could submit or edit the line before parsing. */
export function quoteTerminalPaths(paths: readonly string[], shell: PathShell): string[] | null {
	if (paths.some((path) => !path || /[\x00-\x1f\x7f-\x9f]/.test(path))) return null;
	switch (shell) {
		case "posix":
			// Preserve the familiar backslash-space spelling unless the name contains shell syntax.
			return paths.map((path) => /^[\p{L}\p{M}\p{N}_./ @%+=:,\-]+$/u.test(path) ? path.replace(/ /g, "\\ ") : quotePosix(path));
		case "powershell":
			// The PowerShell tokenizer treats curly single quotes as delimiters too.
			return paths.map((path) => `'${path.replace(/['\u2018-\u201b]/g, "$&$&")}'`);
		case "cmd":
			// Interactive cmd expands %VAR% even across quoted arguments. %% is a batch-file escape only.
			if (/%[^%]*%/.test(paths.join(" ")) || paths.some((path) => /["!]|\\$/.test(path))) return null;
			return paths.map((path) => `"${path}"`);
		default: return null;
	}
}
